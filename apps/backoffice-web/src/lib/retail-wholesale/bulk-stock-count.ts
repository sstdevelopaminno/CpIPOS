import {createHash, createHmac, timingSafeEqual} from "node:crypto";

export const BULK_STOCK_DELTA = 100;
export const BULK_STOCK_BATCH_SIZE = 8;
export const BULK_STOCK_MAX_PRODUCTS = 2000;
export const BULK_STOCK_PROOF_TTL = 15 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{64}$/;

export type BulkStockConfig = {tenantId:string; branchId:string; runId:string; catalogHash:string; expectedCount:number; secret:string};
export type BulkStockScope = {tenantId?:string|null; branchId?:string|null; userId?:string|null; branchRole?:string|null};

export function bulkStockConfig(env:Record<string,string|undefined>):BulkStockConfig|null {
  const tenantId=env.RW_BULK_STOCK_TENANT_ID, branchId=env.RW_BULK_STOCK_BRANCH_ID, runId=env.RW_BULK_STOCK_RUN_ID;
  const catalogHash=env.RW_BULK_STOCK_CATALOG_HASH, secret=env.RW_BULK_STOCK_PLAN_SECRET;
  const expectedCount=Number(env.RW_BULK_STOCK_EXPECTED_COUNT);
  if(env.RW_BULK_STOCK_ENABLED!=="true" || !tenantId || !uuid.test(tenantId) || !branchId || !uuid.test(branchId) ||
    !runId || !uuid.test(runId) || !catalogHash || !hex.test(catalogHash) || !secret || secret.length<32 ||
    !Number.isSafeInteger(expectedCount) || expectedCount<1 || expectedCount>BULK_STOCK_MAX_PRODUCTS) return null;
  return {tenantId,branchId,runId,catalogHash,expectedCount,secret};
}

export function bulkStockScopeAllowed(config:BulkStockConfig,scope:BulkStockScope):boolean {
  return scope.tenantId===config.tenantId && scope.branchId===config.branchId && !!scope.userId &&
    uuid.test(scope.userId) && (scope.branchRole==="owner" || scope.branchRole==="manager");
}
export function bulkStockCatalogHash(ids:string[]):string {
  return createHash("sha256").update([...ids].sort().join(",")).digest("hex");
}
export function bulkStockRequestId(config:BulkStockConfig,productId:string):string {
  const hash=createHash("sha256").update(JSON.stringify(["rw-bulk-stock-count-v1",config.tenantId,config.branchId,config.runId,productId])).digest("hex");
  // Fixed version/variant bits; invariant across deployments, refreshes and actors.
  return hash.slice(0,8)+"-"+hash.slice(8,12)+"-5"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
}
export function bulkStockReason(config:BulkStockConfig):string {
  return "SESSION_AUTHORIZED_BULK_STOCK_COUNT:"+config.runId;
}
export function bulkStockEvidence(config:BulkStockConfig, productId:string):string {
  return "bulk-job:"+config.runId+":"+productId;
}
export function bulkStockProof(config:BulkStockConfig,actor:string,id:string,expires:number):string {
  return createHmac("sha256",config.secret).update(JSON.stringify([
    "rw-bulk-stock-proof-v1",config.tenantId,config.branchId,config.runId,config.catalogHash,actor,id,BULK_STOCK_DELTA,expires
  ])).digest("hex");
}
export function bulkStockProofAllowed(config:BulkStockConfig,actor:string,id:string,expires:number,proof:string,now=Date.now()):boolean {
  return uuid.test(id) && Number.isSafeInteger(expires) && expires>now && expires<=now+BULK_STOCK_PROOF_TTL &&
    hex.test(proof) && timingSafeEqual(Buffer.from(proof,"hex"),Buffer.from(bulkStockProof(config,actor,id,expires),"hex"));
}
export type BulkStockCommit = {confirmed:true; expires:number; rows:{id:string;proof:string}[]};
export function parseBulkStockCommit(input:unknown):BulkStockCommit {
  if(!input || typeof input!=="object" || Array.isArray(input)) throw Error("RW_BULK_INVALID");
  const x=input as Record<string,unknown>;
  if(Object.keys(x).length!==3 || x.confirmed!==true || typeof x.expires!=="number" || !Number.isSafeInteger(x.expires) || !Array.isArray(x.rows) ||
    x.rows.length<1 || x.rows.length>BULK_STOCK_BATCH_SIZE) throw Error("RW_BULK_INVALID");
  const seen=new Set<string>();
  const rows=x.rows.map((raw:unknown)=>{
    if(!raw || typeof raw!=="object" || Array.isArray(raw)) throw Error("RW_BULK_INVALID");
    const row=raw as Record<string,unknown>;
    if(Object.keys(row).length!==2 || typeof row.id!=="string" || !uuid.test(row.id) ||
      typeof row.proof!=="string" || !hex.test(row.proof) || seen.has(row.id)) throw Error("RW_BULK_INVALID");
    seen.add(row.id); return {id:row.id,proof:row.proof};
  });
  return {confirmed:true,expires:x.expires as number,rows};
}
export type BulkProduct = {id:string;sku:string|null;name:string;stock_deduction_mode:string|null};
export type BulkRecipe = {product_id:string;ingredient_id:string;quantity_per_item:number;applies_when_takeaway_only:boolean};
export type BulkIngredient = {id:string;name:string;base_unit:string;quantity_on_hand:number;avg_unit_cost:number|null};
export function bulkStockAssess(product:BulkProduct,recipes:BulkRecipe[],ingredient:BulkIngredient|undefined,sharedCount:number) {
  const recipe=recipes[0];
  const mapped=product.stock_deduction_mode==="recipe_deduction" && recipes.length===1 && !!recipe && !!ingredient &&
    recipe.ingredient_id===ingredient.id && ingredient.base_unit==="piece" && ingredient.name.startsWith("STOCK:") &&
    recipe.quantity_per_item===1 && recipe.applies_when_takeaway_only===false && sharedCount===1;
  if(!mapped || !ingredient) return {quantity:null,cost:null,blocked:"mapping" as const};
  const quantity=ingredient.quantity_on_hand,cost=ingredient.avg_unit_cost;
  if(!Number.isSafeInteger(quantity) || quantity<0 || quantity+BULK_STOCK_DELTA>999999999) return {quantity,cost,blocked:"quantity" as const};
  if(cost===null || !Number.isFinite(cost) || cost<=0) return {quantity,cost,blocked:"cost" as const};
  return {quantity,cost,blocked:null};
}
