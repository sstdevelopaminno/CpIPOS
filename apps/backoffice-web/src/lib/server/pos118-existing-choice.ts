import "server-only";
import { createHash } from "node:crypto";
import { parsePosItemNotes } from "@/lib/pos-item-notes";
import { getProductSpecialPrice } from "@/lib/pos/product-metadata";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { validateNativeSaleLine, type NativeSelectionInput } from "@/lib/services/native-mobile-modifier-pricing";
import { FIRST_GROUP,EXTRA_GROUP,POS118_CHOICE_SCOPE,POS118_CHOICE_PRODUCTS,POS118_CHOICE_INGREDIENTS,isPos118ChoiceProduct,selectExistingPos118Choices,selectPlainPos118Choice, type ChoiceGroup,type ChoiceOption } from "@/lib/pos/pos118-existing-choice";
type Item={product_id:string;quantity:number;unit_price?:number|null;notes?:string|null;native_selection?:NativeSelectionInput};
export async function mapPos118ExistingChoices<T extends Item>(tenantId:string,branchId:string,items:T[],existingScopedChoiceBill=false):Promise<{ok:true;items:T[];mapped:boolean}|{ok:false;code:string}>{
 if(tenantId!==POS118_CHOICE_SCOPE.tenant_id||branchId!==POS118_CHOICE_SCOPE.branch_id)return {ok:false,code:"pos118_choice_scope_mismatch"};
 const noodleIds=[...new Set(items.map(i=>i.product_id).filter(isPos118ChoiceProduct))];
 if(!noodleIds.length&&!existingScopedChoiceBill)return {ok:true,items,mapped:false};
 const ids=[...new Set(items.map(i=>i.product_id))];
 const gateIds=noodleIds.length?noodleIds:[POS118_CHOICE_PRODUCTS[0]];
 const groupProductIds=[...new Set([...ids,...gateIds])];
 const db=getSupabaseServiceClient();
 const [products,recipes,groups,ingredients]=await Promise.all([
  db.from("products").select("id,price,is_active,metadata").eq("tenant_id",tenantId).eq("branch_id",branchId).in("id",ids).is("deleted_at",null),
  db.from("recipes").select("product_id,ingredient_id,quantity_per_item,applies_when_takeaway_only").eq("tenant_id",tenantId).eq("branch_id",branchId).in("product_id",gateIds),
  db.from("product_modifier_groups").select("id,product_id,name,selection_type,is_required,min_select,max_select").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("is_active",true).in("product_id",groupProductIds),
  db.from("ingredients").select("id,name,base_unit").eq("tenant_id",tenantId).eq("branch_id",branchId).in("id",[...POS118_CHOICE_INGREDIENTS])
 ]);
 if(products.error||recipes.error||groups.error||ingredients.error)return {ok:false,code:"pos118_choice_catalog_unavailable"};
 const gs=(groups.data??[]) as ChoiceGroup[];
 // Rollout is data-driven. Until both existing Choice groups are configured, preserve the legacy sale path.
 if(!gs.some(g=>gateIds.includes(g.product_id)&&(g.name===FIRST_GROUP||g.name===EXTRA_GROUP)))return existingScopedChoiceBill?{ok:false,code:"pos118_choice_configuration_missing"}:{ok:true,items,mapped:false};
 if(gateIds.some(id=>!gs.some(g=>g.product_id===id&&g.name===FIRST_GROUP)||!gs.some(g=>g.product_id===id&&g.name===EXTRA_GROUP)))return {ok:false,code:"pos118_choice_configuration_missing"};
 // Fetch only candidate options actually named in this cart, not every
 // possible extra portion for all seven noodle types (over 1,000 rows).
 const choiceNamesByProduct=new Map<string,Set<string>>();
 for(const item of items){
  if(!isPos118ChoiceProduct(item.product_id))continue;
  const names=choiceNamesByProduct.get(item.product_id)??new Set<string>();
  for(const [index,part] of parsePosItemNotes(item.notes).optionNotes.split(",").map(p=>p.trim()).filter(Boolean).entries()){
   const match=/^(.*?)\s*(?:[xX×]\s*(\d+))?$/u.exec(part);
   const ingredient=(ingredients.data??[]).find(i=>i.name.trim()===match?.[1]?.trim());
   const qty=Number(match?.[2]??1);
   if(!ingredient||!Number.isSafeInteger(qty)||qty<1||qty>24)continue;
   if(index===0)names.add("POS118_FIRST:"+ingredient.id);
   const extra=qty-(index===0?1:0);
   if(extra>0&&extra<=23)names.add("POS118_EXTRA:"+ingredient.id+":"+extra);
  }
  choiceNamesByProduct.set(item.product_id,names);
 }
 const optionResults=await Promise.all([...choiceNamesByProduct.entries()].flatMap(([productId,names])=>{
  const namesList=[...names];const groupIds=gs.filter(g=>g.product_id===productId).map(g=>g.id);
  return Array.from({length:Math.ceil(namesList.length/40)},(_,n)=>db.from("product_modifier_options").select("id,group_id,name,price_delta").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("is_active",true).in("group_id",groupIds).in("name",namesList.slice(n*40,n*40+40)));
 }));
 if(optionResults.some(r=>r.error))return {ok:false,code:"pos118_choice_catalog_unavailable"};
 const optionRows=optionResults.flatMap(r=>r.data??[]);
 const optionIds=optionRows.map(o=>o.id);
 // Plain-item replacement of an already scoped bill is allowed: no noodle
 // choice is needed when the proposed cart contains only ordinary items.
 const deltaResults=await Promise.all(Array.from({length:Math.ceil(optionIds.length/40)},(_,n)=>db.from("product_modifier_option_ingredients").select("option_id,ingredient_id,quantity_delta_per_item").eq("tenant_id",tenantId).eq("branch_id",branchId).in("option_id",optionIds.slice(n*40,n*40+40))));
 if(deltaResults.some(r=>r.error))return {ok:false,code:"pos118_choice_catalog_unavailable"};
 const deltas=deltaResults.flatMap(r=>r.data??[]);
 const options:ChoiceOption[]=optionRows.map(o=>({...o,price_delta:Number(o.price_delta),ingredients:deltas.filter(d=>d.option_id===o.id).map(d=>({ingredient_id:d.ingredient_id,quantity_delta_per_item:Number(d.quantity_delta_per_item)}))}));
 const result:T[]=[];const seen=new Set<string>();
 try{
  for(const item of items){
   const product=(products.data??[]).find(p=>p.id===item.product_id);
   if(!product||!product.is_active||!Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>999)throw Error("pos118_invalid_noodle_selection");
   const productGroups=gs.filter(g=>g.product_id===item.product_id);
   const productOptions=options.filter(o=>productGroups.some(g=>g.id===o.group_id));
   const linked=(recipes.data??[]).filter(r=>r.product_id===item.product_id).map(r=>{
    const ingredient=(ingredients.data??[]).find(i=>i.id===r.ingredient_id);
    if(!ingredient||ingredient.base_unit!=="gram"||r.applies_when_takeaway_only)throw Error("pos118_recipe_changed");
    return {id:ingredient.id,name:ingredient.name,quantity:Number(r.quantity_per_item)};
   });
   const parsed=parsePosItemNotes(item.notes);
   const isNoodle=isPos118ChoiceProduct(item.product_id);
   // Existing replace RPC requires every proposed line to carry a snapshot
   // once any prior line has one. Other items retain their exact catalog
   // price and normal recipe, with no ingredient modifier deltas.
   const special=getProductSpecialPrice(product.metadata);
   const selected=isNoodle?selectExistingPos118Choices({productId:item.product_id,regular:Number(product.price),special,claimed:item.unit_price,optionNotes:parsed.optionNotes,ingredients:linked,groups:productGroups,options:productOptions}):selectPlainPos118Choice({regular:Number(product.price),special,claimed:item.unit_price,groupCount:productGroups.length});
   const cartLineId="pos118-choice:"+createHash("sha256").update(JSON.stringify([item.product_id,selected.price_kind,selected.modifier_option_ids,item.notes??""])).digest("hex");
   if(seen.has(cartLineId))throw Error("pos118_duplicate_noodle_line");seen.add(cartLineId);
   const native_selection:NativeSelectionInput={cart_line_id:cartLineId,price_kind:selected.price_kind,modifier_option_ids:selected.modifier_option_ids,note:null};
   const checked=validateNativeSaleLine({...item,native_selection},{...product,price:Number(product.price)},productGroups,productOptions);
   if(!checked.ok)throw Error(checked.code);
   // Keep the existing cashier's human-readable notes, while the native selection is authoritative for price and stock.
   result.push({...item,unit_price:checked.items[0].unit_price,native_selection});
  }
  return {ok:true,items:result,mapped:true};
 }catch(e){return {ok:false,code:e instanceof Error?e.message:"pos118_choice_validation_failed"};}
}
