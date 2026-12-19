import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwBranchStockEnvironmentAllowed,rwBranchStockReleaseAllowed} from "@/lib/retail-wholesale/branch-stock-adjustment";
import {BULK_STOCK_DELTA,BULK_STOCK_PROOF_TTL,BULK_STOCK_MAX_PRODUCTS,bulkStockConfig,bulkStockScopeAllowed,
  bulkStockCatalogHash,bulkStockProof,bulkStockProofAllowed,bulkStockRequestId,bulkStockReason,bulkStockEvidence,
  bulkStockAssess,parseBulkStockCommit,type BulkProduct,type BulkRecipe,type BulkIngredient,type BulkStockKind} from "@/lib/retail-wholesale/bulk-stock-count";
import {ok,fail} from "@/lib/http";

export const dynamic="force-dynamic";
export const maxDuration=60;
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const unavailable=()=>nc(fail("RW_BULK_UNAVAILABLE","Bulk stock count unavailable.",503));
class BulkAccessError extends Error {
  constructor(readonly code:string, readonly status:number){super(code);}
}
async function auth() {
  const config=bulkStockConfig(process.env);
  if(!config || !rwBranchStockEnvironmentAllowed({...process.env,
    rateLimitConfigured:!!(process.env.UPSTASH_REDIS_REST_URL?.trim()&&process.env.UPSTASH_REDIS_REST_TOKEN?.trim())}))
    throw new BulkAccessError("RW_BULK_UNAVAILABLE",503);
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!bulkStockScopeAllowed(config,a) || !a.userId ||
    await getCustomPosStockUiMode(config.tenantId,{strictWrite:true})!=="retail_wholesale")
    throw new BulkAccessError("RW_FORBIDDEN",403);
  await requirePosApiFeature(a,"stock_management");
  const db=getPrimarySupabaseServiceClient();
  const common={p_tenant:config.tenantId,p_branch:config.branchId,p_actor:a.userId};
  const actor=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
  if(actor.error) throw new BulkAccessError("RW_FORBIDDEN",403);
  const gate=await db.from("rw_live_branch_release").select("stage,catalog_enabled,branch_stock_adjustment_enabled")
    .eq("tenant_id",config.tenantId).eq("branch_id",config.branchId).maybeSingle();
  if(gate.error||!rwBranchStockReleaseAllowed(gate.data)) throw new BulkAccessError("RW_BULK_UNAVAILABLE",503);
  return {config,actorId:a.userId,db,common};
}
function errorResponse(e:unknown) {
  if(e instanceof BulkAccessError || e instanceof PosGuardError) return nc(fail(e.code,"Bulk stock access denied or unavailable.",e.status));
  return nc(featureGateFail(e)??unavailable());
}
type QueryPage<T> = {data:T[]|null;error:unknown};
async function readPages<T>(query:(start:number,end:number)=>PromiseLike<QueryPage<T>>,cap:number):Promise<T[]> {
  const rows:T[]=[];
  for(let start=0;start<=cap;start+=250){
    const result=await query(start,start+249);
    if(result.error || !result.data) throw Error("RW_BULK_READ");
    rows.push(...result.data);
    if(rows.length>cap) throw Error("RW_BULK_LIMIT");
    if(result.data.length<250) return rows;
  }
  throw Error("RW_BULK_LIMIT");
}
type LedgerRow={request_id:string;payload:Record<string,unknown>;result:Record<string,unknown>};
export async function GET() {
  try{
    const {config,actorId,db}=await auth();
    const scope={tenant:config.tenantId,branch:config.branchId};
    const products=await readPages<BulkProduct>((start,end)=>db.from("products").select("id,sku,name,stock_deduction_mode")
      .eq("tenant_id",scope.tenant).eq("branch_id",scope.branch).eq("is_active",true).is("deleted_at",null).order("id").range(start,end),BULK_STOCK_MAX_PRODUCTS);
    const ids=products.map(p=>p.id);
    if(new Set(ids).size!==ids.length || ids.length!==config.expectedCount || bulkStockCatalogHash(ids)!==config.catalogHash)
      return nc(fail("RW_BULK_CATALOG_CHANGED","Approved catalog changed; reapproval required.",409));
    const [recipes,ingredients,ledger]=await Promise.all([
      readPages<BulkRecipe>((start,end)=>db.from("recipes").select("product_id,ingredient_id,quantity_per_item,applies_when_takeaway_only")
        .eq("tenant_id",scope.tenant).eq("branch_id",scope.branch).order("id").range(start,end),6000),
      readPages<BulkIngredient>((start,end)=>db.from("ingredients").select("id,name,base_unit,quantity_on_hand,avg_unit_cost")
        .eq("tenant_id",scope.tenant).eq("branch_id",scope.branch).order("id").range(start,end),6000),
      readPages<LedgerRow>((start,end)=>db.from("rw_warehouse_commands").select("request_id,payload,result")
        .eq("tenant_id",scope.tenant).eq("payload->>branch",scope.branch).in("payload->>reason",[bulkStockReason(config),bulkStockReason(config,"opening_balance")])
        .order("request_id").range(start,end),BULK_STOCK_MAX_PRODUCTS)
    ]);
    const byProduct=new Map<string,BulkRecipe[]>(), shared=new Map<string,number>(), ingredientMap=new Map(ingredients.map(i=>[i.id,i]));
    for(const recipe of recipes) {
      const group=byProduct.get(recipe.product_id)??[];group.push(recipe);byProduct.set(recipe.product_id,group);
      shared.set(recipe.ingredient_id,(shared.get(recipe.ingredient_id)??0)+1);
    }
    const idSet=new Set(ids),committed=new Set<string>(),committedOpening=new Set<string>();
    for(const cmd of ledger) {
      const id=cmd.payload?.product,kind=cmd.payload?.kind;
      if(typeof id!=="string" || !idSet.has(id) || committed.has(id) || cmd.request_id!==bulkStockRequestId(config,id) ||
        cmd.payload.operation!=="branch_stock_adjustment" || (kind!=="count_adjustment"&&kind!=="opening_balance") ||
        cmd.payload.reason!==bulkStockReason(config,kind) ||
        (kind==="opening_balance"&&(!config.opening||cmd.payload.opening_unit_cost!==config.opening.cost)) ||
        cmd.payload.delta!==BULK_STOCK_DELTA || cmd.payload.evidence!==bulkStockEvidence(config,id,kind) ||
        cmd.result?.product_id!==id || typeof cmd.result?.movement_id!=="string") throw Error("RW_BULK_LEDGER_REVIEW");
      committed.add(id);if(kind==="opening_balance")committedOpening.add(id);
    }
    const pending=products.filter(p=>!committed.has(p.id)).map(p=>{
      const rs=byProduct.get(p.id)??[],ingredientId=rs[0]?.ingredient_id;
      const ingredient=ingredientId?ingredientMap.get(ingredientId):undefined;
      return {id:p.id,sku:p.sku,name:p.name,ingredientId,...bulkStockAssess(p,rs,ingredient,ingredientId?(shared.get(ingredientId)??0):0)};
    });
    // The one-time operator-approved estimate is ONLY for the pinned zero/uncosted catalog.
    // A changed list, prior movement, or prior command stops the entire plan; the RPC rechecks under lock.
    const openingCandidates=config.opening?pending.filter(p=>p.blocked==="cost"&&p.quantity===0&&p.cost===0&&p.ingredientId):[];
    if(config.opening){
      const openingIds=[...committedOpening,...openingCandidates.map(p=>p.id)];
      if(openingIds.length!==config.opening.expectedCount||bulkStockCatalogHash(openingIds)!==config.opening.catalogHash)
        return nc(fail("RW_BULK_OPENING_CHANGED","Approved provisional opening catalog changed; reapproval required.",409));
      for(let start=0;start<openingCandidates.length;start+=50){
        const group=openingCandidates.slice(start,start+50);
        const [movement,command]=await Promise.all([
          db.from("stock_movements").select("ingredient_id").eq("tenant_id",scope.tenant).eq("branch_id",scope.branch)
            .in("ingredient_id",group.map(p=>p.ingredientId!)).limit(1),
          db.from("rw_warehouse_commands").select("request_id").eq("tenant_id",scope.tenant).eq("payload->>branch",scope.branch)
            .eq("payload->>operation","branch_stock_adjustment").in("payload->>product",group.map(p=>p.id)).limit(1)
        ]);
        if(movement.error||command.error||!movement.data||!command.data)throw Error("RW_BULK_OPENING_READ");
        if(movement.data.length||command.data.length)return nc(fail("RW_BULK_OPENING_CHANGED","Opening history exists; reapproval required.",409));
      }
    }
    const openingSet=new Set(openingCandidates.map(p=>p.id));
    const blocked=pending.filter(p=>p.blocked!==null&&!openingSet.has(p.id))
      .map(p=>({id:p.id,sku:p.sku,name:p.name,quantity:p.quantity,cost:p.cost,blocked:p.blocked}));
    const eligible=pending.filter(p=>p.blocked===null||openingSet.has(p.id));
    const expires=Date.now()+BULK_STOCK_PROOF_TTL;
    // The approved operation covers ALL active products. No partial start while a SKU is blocked.
    const rows=blocked.length===0?eligible.map(p=>{
      const kind:BulkStockKind=openingSet.has(p.id)?"opening_balance":"count_adjustment";
      return {id:p.id,kind,proof:bulkStockProof(config,actorId,p.id,expires,kind)};
    }):[];
    return nc(ok({total:products.length,committed:committed.size,eligible:eligible.length,blocked,delta:BULK_STOCK_DELTA,
      openingPending:openingCandidates.length,openingCommitted:committedOpening.size,openingCost:config.opening?.cost??null,
      pendingValue:Math.round(eligible.reduce((sum,p)=>sum+(openingSet.has(p.id)?config.opening!.cost:(p.cost??0))*BULK_STOCK_DELTA,0)*100)/100,expires,rows}));
  }catch(e){return errorResponse(e);}
}
export async function POST(req:Request) {
  try{
    if(req.headers.get("origin")!==new URL(req.url).origin || req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
      return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
    const {config,actorId,db,common}=await auth();
    let body;
    try{const raw=await req.text();if(raw.length>8192)throw Error();body=parseBulkStockCommit(JSON.parse(raw));}
    catch{return nc(fail("RW_BULK_INVALID","Invalid batch.",422));}
    if(!body.rows.every(row=>bulkStockProofAllowed(config,actorId,row.id,body.expires,row.proof,Date.now(),row.kind)))
      return nc(fail("RW_BULK_PLAN_EXPIRED","Refresh the approved plan.",409));
    const completed:string[]=[];
    // Each SKU commits atomically through the existing stock ledger, with a stable per-run request ID.
    // No parallel fan-out or direct stock writes. A failed/uncertain row stops the batch.
    for(const row of body.rows) {
      if(Date.now()>=body.expires) return nc(ok({completed,stopped:"RW_BULK_PLAN_EXPIRED"}));
      try {
        const result=await db.rpc("rw_live_branch_stock_adjust_v1",{
          ...common,p_product:row.id,p_request:bulkStockRequestId(config,row.id),p_approver:actorId,
          p_kind:row.kind,p_delta:BULK_STOCK_DELTA,p_opening_unit_cost:row.kind==="opening_balance"?config.opening!.cost:null,
          p_reason:bulkStockReason(config,row.kind),p_evidence:bulkStockEvidence(config,row.id,row.kind)
        });
        if(result.error || result.data?.product_id!==row.id || typeof result.data?.movement_id!=="string")
          return nc(ok({completed,stopped:"RW_BULK_RECONCILE"}));
        completed.push(row.id);
      }catch{return nc(ok({completed,stopped:"RW_BULK_RECONCILE"}));}
    }
    return nc(ok({completed,stopped:null}));
  }catch(e){return errorResponse(e);}
}
