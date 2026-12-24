import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118RestaurantBranch } from "@/lib/pos/pos118-restaurant-presentation";
import { FIRST_GROUP,EXTRA_GROUP,isPos118ChoiceProduct,isPos118ChoiceIngredient } from "@/lib/pos/pos118-existing-choice";
import type { Pos118PortionRates, Pos118Portion } from "@/lib/pos/pos118-qr-portions";
type Scope = {tenant_id:string;branch_id:string};

// Deliberately disabled until the reviewed transaction + database migration and
// physical UAT have passed. Do not advertise a quantity that cannot be sold.
export function pos118QrPortionsEnabled(scope:Scope) {
  return isPos118RestaurantBranch(scope) && process.env.POS118_QR_PORTIONS_RELEASE_ENABLED === "true";
}
// Inspect the actual open bill before advertising the native contract.
 // Old legacy bills must stay on the old path; mixed/unknown snapshots fail closed.
export async function pos118QrPortionBillMode(scope:Scope & {table_session_order_id?:string|null}):Promise<"legacy"|"native"|"blocked"> {
  if (!pos118QrPortionsEnabled(scope)) return "legacy";
  if (!scope.table_session_order_id) return "native";
  const {data,error}=await getSupabaseServiceClient().from("order_items").select("metadata")
    .eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id).eq("order_id",scope.table_session_order_id)
    .gt("quantity",0).limit(1000);
  if(error || (data?.length??0)>=1000) return "blocked";
  const lines=(data??[]).filter(row=>row.metadata?.bill_line_state!=="cancelled");
  const native=lines.filter(row=>Boolean(row.metadata?.native_selection)).length;
  return native===lines.length?"native":native===0?"legacy":"blocked";
}
export async function loadPos118QrPortionRates(scope:Scope, ids:string[]) {
  const result = new Map<string,Pos118PortionRates>();
  if (!pos118QrPortionsEnabled(scope)) return result;
  const productIds = ids.filter(isPos118ChoiceProduct);
  if (!productIds.length) return result;
  const db=getSupabaseServiceClient();
  const groups=await db.from("product_modifier_groups").select("id,product_id,name,selection_type,min_select,max_select,is_required")
    .eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id).eq("is_active",true).in("product_id",productIds);
  if(groups.error) throw new Error("POS118_PORTION_CATALOG_UNAVAILABLE");
  const all=groups.data??[];
  if (!all.length) return result;
  // POS-118 has 1,344 active options. A single PostgREST query can silently
  // truncate at 1,000. Four groups per batch (max 644 configured rows).
  if(all.length>16)throw new Error("POS118_PORTION_CATALOG_UNAVAILABLE");
  const batches=await Promise.all(Array.from({length:Math.ceil(all.length/4)},(_,index)=>
    db.from("product_modifier_options").select("group_id,name,price_delta")
      .eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id).eq("is_active",true)
      .in("group_id",all.slice(index*4,index*4+4).map(g=>g.id)).limit(1000)
  ));
  if(batches.some(r=>r.error||(r.data?.length??0)>=1000))throw new Error("POS118_PORTION_CATALOG_UNAVAILABLE");
  const options=batches.flatMap(r=>r.data??[]);
  for(const id of productIds){
    const gs=all.filter(g=>g.product_id===id), first=gs.find(g=>g.name===FIRST_GROUP), extra=gs.find(g=>g.name===EXTRA_GROUP);
    if(gs.length!==2||!first||!extra||first.selection_type!=="single"||first.min_select!==1||first.max_select!==1||!first.is_required||extra.selection_type!=="multiple"||extra.min_select!==0||extra.is_required||extra.max_select!==7) continue;
    const rates:Pos118PortionRates={};
    for(const o of options){
      if(o.group_id!==first.id||!o.name.startsWith("POS118_FIRST:")||Number(o.price_delta)!==0)continue;
      const ingredient=o.name.slice("POS118_FIRST:".length);
      if(isPos118ChoiceIngredient(ingredient)) rates[ingredient]={};
    }
    if(Object.keys(rates).length!==7)continue;
    for(const o of options){
      if(o.group_id!==extra.id)continue;
      const m=/^POS118_EXTRA:([^:]+):([1-9][0-9]?)$/.exec(o.name), price=Number(o.price_delta);
      if(m&&Object.hasOwn(rates,m[1])&&Number(m[2])<=24&&o.price_delta!=null&&Number.isFinite(price)&&price>=0) rates[m[1]][m[2]]=price;
    }
    result.set(id,rates);
  }
  return result;
}

export type Pos118QrPortionItem = {
  product_id:string; quantity:number; ingredient_portions?: Pos118Portion[];
  quoted_unit_price:number;
};
export function normalizePos118QrPortionItem(item: {product_id:string;quantity:number;ingredient_portions?:unknown;quoted_unit_price?:unknown}):Pos118QrPortionItem {
  if(typeof item.quoted_unit_price!=="number"||!Number.isFinite(item.quoted_unit_price)||item.quoted_unit_price<0||Math.abs(item.quoted_unit_price*100-Math.round(item.quoted_unit_price*100))>0.000001)throw new Error("POS118_PORTION_INVALID");
  if(!isPos118ChoiceProduct(item.product_id)){
    if(item.ingredient_portions!==undefined)throw new Error("POS118_PORTION_INVALID");
    return {product_id:item.product_id,quantity:item.quantity,quoted_unit_price:item.quoted_unit_price};
  }
  if(!Array.isArray(item.ingredient_portions)||item.ingredient_portions.length<1||item.ingredient_portions.length>7)throw new Error("POS118_PORTION_INVALID");
  const seen=new Set<string>();let total=0;
  const portions=item.ingredient_portions.map((p:unknown)=>{
    if(!p||typeof p!=="object")throw new Error("POS118_PORTION_INVALID");
    const {ingredient_id,quantity}=p as Partial<Pos118Portion>;
    if(typeof ingredient_id!=="string"||!isPos118ChoiceIngredient(ingredient_id)||seen.has(ingredient_id)||typeof quantity!=="number"||!Number.isSafeInteger(quantity)||quantity<1||quantity>24)throw new Error("POS118_PORTION_INVALID");
    seen.add(ingredient_id);total+=quantity;return {ingredient_id,quantity};
  });
  if(total>24)throw new Error("POS118_PORTION_INVALID");
  return {product_id:item.product_id,quantity:item.quantity,ingredient_portions:portions,quoted_unit_price:item.quoted_unit_price};
}

export async function quotePos118QrPortionBasket(scope:Scope, items:Pos118QrPortionItem[]) {
  if(!isPos118RestaurantBranch(scope))throw new Error("POS118_PORTION_SCOPE_MISMATCH");
  const {data,error}=await getSupabaseServiceClient().rpc("pos118_quote_qr_portions",{p_tenant_id:scope.tenant_id,p_branch_id:scope.branch_id,p_items:items});
  if(error)throw new Error(error.message);
  if(!Array.isArray(data)||data.length!==items.length)throw new Error("POS118_PORTION_CATALOG_UNAVAILABLE");
  const result=data as Array<{unit_price:number;label:string|null}>;
  if(result.some((q,index)=>Number(q.unit_price)!==items[index].quoted_unit_price))throw new Error("POS118_PORTION_PRICE_CHANGED");
  return result;
}
