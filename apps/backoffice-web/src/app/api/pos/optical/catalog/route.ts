import { NextResponse } from "next/server";
import type { BranchRole } from "@pos/shared-types";
import { appendAuditLog } from "@/lib/audit-log";
import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { requireOpticalRetailEntitlement } from "@/lib/server/optical-entitlement";
import { getTenantPosCurrencyCode } from "@/lib/server/custom-pos-currency";
import { collectPagedShiftRows } from "@/lib/pos-shift-query-pagination";
import {getOpticalBranchScope,getOpticalManageBranchScope,verifyOpticalBranch} from "@/lib/server/optical-stock-branch-scope";

/**
 * Optical-specific catalog writes only. Stock quantities / inventory movements
 * belong to the dedicated audited stock-cutover workflow, never to this route.
 * The shared restaurant and general CUSTOM product flows are untouched.
 */
type Kind = "frame" | "lens" | "accessory";
type ProductInput = {name?:unknown;sku?:unknown;kind?:unknown;price?:unknown;unit?:unknown;note?:unknown;
  brand?:unknown;model?:unknown;color?:unknown;frame_size?:unknown;
  lens_name?:unknown;lens_index?:unknown;lens_sph?:unknown;lens_cyl?:unknown;lens_axis?:unknown;lens_add?:unknown};
const categories:Record<Kind,string> = {frame:"กรอบแว่น",lens:"เลนส์",accessory:"อุปกรณ์เสริม"};
const safe=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
function response(code:string,message:string,status:number) {
  return NextResponse.json({data:null,error:{code,message}},{status});
}
function parseItem(input:ProductInput,currency:string) {
  const name=safe(input.name,180),sku=safe(input.sku,90),unit=safe(input.unit,30)||"ชิ้น";
  const note=safe(input.note,500);
  const brand=safe(input.brand,120),model=safe(input.model,120),
    color=safe(input.color,80),frame_size=safe(input.frame_size,60),
    lens_name=safe(input.lens_name,120),lens_index=safe(input.lens_index,40);
  const numeric=(raw:unknown,min:number,max:number)=>{
    if(raw===null||raw===undefined||raw==="")return null;
    const value=Number(raw);
    if(!Number.isFinite(value)||value<min||value>max)throw new PosGuardError(
      "optical_catalog_prescription_invalid","ค่าสายตาต้องเป็นตัวเลขในช่วงที่กำหนด",422);
    return value;
  };
  const lens_sph=numeric(input.lens_sph,-30,30),
    lens_cyl=numeric(input.lens_cyl,-15,15),lens_axis=numeric(input.lens_axis,0,180);
  const kind=input.kind as Kind;
  const addRaw=input.lens_add;
  if(process.env.OPTICAL_LENS_ADD_V2_ENABLED!=="true"&&addRaw!=null&&addRaw!=="")throw new PosGuardError("optical_add_not_released","ADD is not enabled yet",403);
  if(addRaw!=null&&addRaw!==""&&(typeof addRaw!=="number"&&(typeof addRaw!=="string"||!/^\+?\d+(\.\d{1,2})?$/.test(addRaw.trim()))))throw new PosGuardError("optical_catalog_prescription_invalid","Invalid ADD power",422);
  const lens_add=numeric(addRaw,0,10);
  if(lens_add!==null&&(kind!=="lens"||Math.round(lens_add*100)/100!==lens_add))throw new PosGuardError("optical_catalog_prescription_invalid","Invalid ADD power",422);
  const price=Number(input.price);
  if(!name||!sku||!Object.prototype.hasOwnProperty.call(categories,kind)) {
    throw new PosGuardError("optical_catalog_required","ชื่อสินค้า ประเภท และ SKU / บาร์โค้ด จำเป็นต้องกรอก",422);
  }
  if(!/^[^\s,;()]{1,90}$/.test(sku)) {
    throw new PosGuardError("optical_catalog_sku_invalid","SKU / บาร์โค้ด ต้องไม่มีช่องว่างหรือเครื่องหมายพิเศษที่ไม่รองรับ",422);
  }
  if(!Number.isFinite(price)||price<0||price>999999999||
    (currency==="LAK"&&!Number.isInteger(price))||
    Math.round(price*100)/100!==price) {
    throw new PosGuardError("optical_catalog_price_invalid","ราคาสินค้าไม่ถูกต้อง หรือมีทศนิยมเกินที่สกุลเงินรองรับ",422);
  }
  return {name,sku,kind,unit,note,price,category:categories[kind],
    brand,model,color,frame_size,lens_name,lens_index,lens_sph,lens_cyl,lens_axis,lens_add};
}
function ownOrigin(request:Request) {
  const origin=request.headers.get("origin");
  if(!origin)return true;
  try{return new URL(origin).host===new URL(request.url).host;}catch{return false;}
}
async function context(request:Request,requestedBranchId?:string|null) {
  if(!ownOrigin(request))throw new PosGuardError("origin_forbidden","Invalid request origin",403);
  const scope=await requirePosSession();
  requirePermission(scope,"inventory:view");
  const branches=await getOpticalBranchScope(scope);
  const branchId=verifyOpticalBranch(requestedBranchId||scope.session.branch_id,branches);
  await requireTenantFeature(scope.session.tenant_id,"stock_management",branchId);
  const mode=await getCustomPosStockUiMode(scope.session.tenant_id);
  if((mode!=="optical"&&mode!=="mixed") ||
    !await requireOpticalRetailEntitlement(scope.session.tenant_id)) {
    throw new PosGuardError("optical_catalog_forbidden","This store is not IT-authorized CUSTOM Optical.",403);
  }
  const role=String(scope.session.role??"").toLowerCase();
  if(role!=="owner"&&role!=="manager") {
    throw new PosGuardError("optical_catalog_role_forbidden","Only an owner or manager can change Optical products.",403);
  }
  verifyOpticalBranch(branchId,await getOpticalManageBranchScope(scope,branches));
  const currency=await getTenantPosCurrencyCode(scope.session.tenant_id);
  return {scope,branchId,currency,db:getSupabaseServiceClient()};
}
async function audit(ctx:Awaited<ReturnType<typeof context>>,action:string,ids:string[]) {
  for(const id of ids.slice(0,50)){
    try{await appendAuditLog({
      tenantId:ctx.scope.session.tenant_id,
      branchId:ctx.branchId,
      actorUserId:ctx.scope.session.user_id,
      actorRole:ctx.scope.session.role as BranchRole,
      action,targetTable:"products",targetId:id,
      metadata:{catalog:"custom_optical"}
    });}catch(error){console.error("[optical-catalog] audit append failed",error);}
  }
}
function catchError(error:unknown) {
  if(error instanceof PosGuardError)return response(error.code,error.message,error.status);
  if(error instanceof FeatureGateError)return response(error.code,error.message,error.status);
  console.error("[optical-catalog] unexpected failure",error);
  return response("optical_catalog_failed","ไม่สามารถดำเนินการได้ กรุณาลองใหม่หรือติดต่อ IT",500);
}
function isOpticalProduct(product:{category?:string|null;metadata?:Record<string,unknown>|null}) {
  const meta=product.metadata??{};
  return meta.business_mode==="optical_retail"||
    meta.optical_kind==="frame"||meta.optical_kind==="lens"||meta.optical_kind==="accessory"||
    /^(กรอบแว่น|เลนส์|แว่นตา|optical|frames?|lenses?|imdc optical qa)(\s|$)/i.test(String(product.category??"").trim());
}
async function findProduct(ctx:Awaited<ReturnType<typeof context>>,id:string) {
  if(!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id))return null;
  const {data,error}=await ctx.db.from("products")
    .select("id,name,sku,price,category,sell_unit,metadata,stock_deduction_mode,updated_at")
    .eq("id",id).eq("tenant_id",ctx.scope.session.tenant_id)
    .eq("branch_id",ctx.branchId)
    .is("deleted_at",null).maybeSingle();
  if(error)throw new Error(error.message);
  return data && isOpticalProduct(data)?data:null;
}
async function skuTaken(ctx:Awaited<ReturnType<typeof context>>,skus:string[],exceptId?:string) {
  // Match case-insensitively even though the DB unique index is case-sensitive.
  // Page through the full branch catalog: PostgREST caps a single response.
  const result=await collectPagedShiftRows<{id:string;sku:string}>((from,to)=>
    ctx.db.from("products").select("id,sku")
      .eq("tenant_id",ctx.scope.session.tenant_id)
      .eq("branch_id",ctx.branchId)
      .order("id",{ascending:true}).range(from,to)
  );
  if(result.error)throw new Error("Scoped SKU validation unavailable");
  const set=new Set(skus.map(x=>x.toLocaleLowerCase()));
  return (result.data??[]).some(p=>p.id!==exceptId && set.has(String(p.sku).toLocaleLowerCase()));
}

export async function POST(request:Request){
  try{
    const body=await request.json().catch(()=>null) as {items?:ProductInput[];branch_id?:string}|null;
    const ctx=await context(request,body?.branch_id);
    if(!body||!Array.isArray(body.items)||body.items.length<1||body.items.length>50)
      return response("optical_catalog_batch_invalid","เพิ่มสินค้าได้ครั้งละ 1–50 รายการ",422);
    const items=body.items.map(row=>parseItem(row,ctx.currency));
    const keys=items.map(row=>row.sku.toLocaleLowerCase());
    if(new Set(keys).size!==keys.length||await skuTaken(ctx,items.map(x=>x.sku))) {
      return response("optical_catalog_sku_duplicate","SKU / บาร์โค้ด ซ้ำกับรายการในฟอร์มหรือภายในสาขา",409);
    }
    const {data,error}=await ctx.db.from("products").insert(items.map(row=>({
      tenant_id:ctx.scope.session.tenant_id,branch_id:ctx.branchId,
      name:row.name,sku:row.sku,category:row.category,price:row.price,sell_unit:row.unit,
      stock_deduction_mode:"unit_only",is_combo:false,is_active:true,
      metadata:{business_mode:"optical_retail",optical_kind:row.kind,
        optical_note:row.note,currency_code:ctx.currency,stock_verification:"pending",
        optical_brand:row.brand,optical_model:row.model,optical_color:row.color,
        optical_frame_size:row.frame_size,optical_lens_name:row.lens_name,
        optical_lens_index:row.lens_index,optical_lens_sph:row.lens_sph,
        optical_lens_cyl:row.lens_cyl,optical_lens_axis:row.lens_axis,optical_lens_add:row.lens_add}
    }))).select("id,sku");
    if(error)return response(error.code==="23505"?"optical_catalog_sku_duplicate":"optical_catalog_insert_failed",
      error.code==="23505"?"SKU / บาร์โค้ด ซ้ำภายในสาขา":"บันทึกสินค้าไม่สำเร็จ",error.code==="23505"?409:500);
    await audit(ctx,"optical_catalog_created",(data??[]).map(x=>x.id));
    return NextResponse.json({data:{count:data?.length??0},error:null},{status:201});
  }catch(error){return catchError(error);}
}
export async function PATCH(request:Request){
  try{
    const body=await request.json().catch(()=>null) as {id?:string;item?:ProductInput;branch_id?:string;edit_fields?:string;expected_product_at?:string;expected_bin_at?:string;reason?:string}|null;
    const ctx=await context(request,body?.branch_id);
    const product=await findProduct(ctx,String(body?.id??""));
    if(!product)return response("optical_catalog_not_found","ไม่พบสินค้า Optical ในสาขานี้",404);
    if(!body?.item)return response("optical_catalog_invalid","ข้อมูลสินค้าไม่ครบ",422);
    if(body.edit_fields==="specification"){
      if(process.env.OPTICAL_ATOMIC_PRICE_EDIT_ENABLED!=="true"||ctx.currency!=="LAK")
        return response("optical_spec_not_released","Atomic specification editing is not enabled.",403);
      const addEnabled=process.env.OPTICAL_LENS_ADD_V2_ENABLED==="true";
      const keys=["unit","brand","model","color","frame_size","lens_name","lens_index","lens_sph","lens_cyl","lens_axis"];
      if(addEnabled)keys.push("lens_add");
      const reason=typeof body.reason==="string"?body.reason.trim():"";
      const version=(v:unknown)=>typeof v==="string"&&v.length<=64&&Number.isFinite(Date.parse(v));
      if(Object.keys(body.item).some(k=>!keys.includes(k))||keys.some(k=>!Object.prototype.hasOwnProperty.call(body.item,k))||
        !version(body.expected_product_at)||!version(body.expected_bin_at)||reason.length<3||reason.length>300)
        return response("optical_spec_invalid","Invalid specification, reason or stock versions.",422);
      const item=parseItem({...body.item,name:product.name,sku:product.sku,kind:product.metadata?.optical_kind,price:product.price},ctx.currency);
      const {unit,brand,model,color,frame_size,lens_name,lens_index,lens_sph,lens_cyl,lens_axis,lens_add}=item;
      const {data,error}=await ctx.db.rpc(addEnabled?"optical_edit_linked_specification_v2":"optical_edit_linked_specification_v1",{
        p_tenant_id:ctx.scope.session.tenant_id,p_branch_id:ctx.branchId,p_actor:ctx.scope.session.user_id,p_product_id:product.id,
        p_expected_product_at:body.expected_product_at!,p_expected_bin_at:body.expected_bin_at!,
        p_fields:{unit,brand,model,color,frame_size,lens_name,lens_index,lens_sph,lens_cyl,lens_axis,...(addEnabled?{lens_add}:{})},p_reason:reason});
      if(error){
        const msg=error.message??"";
        if(msg.includes("FORBIDDEN"))return response("optical_spec_forbidden","Store owner or manager permission required.",403);
        if(msg.includes("OPTICAL_SPEC_UNIT_HISTORY"))return response("optical_spec_unit_history","Cannot change unit for stock or a SKU with transaction history.",409);
        if(msg.includes("CONFLICT"))return response("optical_spec_conflict","Stock or bill changed. Refresh first.",409);
        if(msg.includes("OPTICAL_SPEC_INVALID"))return response("optical_spec_invalid","Invalid specification.",422);
        return response("optical_spec_unavailable","Specification change not confirmed. Refresh before retrying.",503);
      }
      if(data!==true)return response("optical_spec_unavailable","Specification change not confirmed.",503);
      return NextResponse.json({data:{updated:true},error:null});
    }
    if(body.edit_fields==="price"){
      if(process.env.OPTICAL_ATOMIC_PRICE_EDIT_ENABLED!=="true"||ctx.currency!=="LAK")
        return response("optical_price_not_released","Atomic price editing is not enabled.",403);
      const price=body.item.price,reason=typeof body.reason==="string"?body.reason.trim():"";
      const version=(v:unknown)=>typeof v==="string"&&v.length<=64&&Number.isFinite(Date.parse(v));
      if(Object.keys(body.item).some(k=>k!=="price")||typeof price!=="number"||!Number.isSafeInteger(price)||price<0||price>999999999||
        !version(body.expected_product_at)||!version(body.expected_bin_at)||reason.length<3||reason.length>300)
        return response("optical_price_invalid","Enter an integer LAK price, reason and current stock versions.",422);
      const {data,error}=await ctx.db.rpc("optical_edit_linked_price_v1",{
        p_tenant_id:ctx.scope.session.tenant_id,p_branch_id:ctx.branchId,p_actor:ctx.scope.session.user_id,
        p_product_id:product.id,p_expected_product_at:body.expected_product_at!,p_expected_bin_at:body.expected_bin_at!,
        p_price:price,p_reason:reason});
      if(error){
        const msg=error.message??"";
        if(msg.includes("OPTICAL_PRICE_FORBIDDEN"))return response("optical_price_forbidden","Store owner or manager permission required.",403);
        if(msg.includes("OPTICAL_PRICE_CONFLICT"))return response("optical_price_conflict","Stock or bill changed. Refresh and reconcile reservations before editing.",409);
        return response("optical_price_unavailable","Price change not confirmed. Refresh before retrying.",503);
      }
      if(data!==true)return response("optical_price_unavailable","Price change not confirmed. Refresh before retrying.",503);
      return NextResponse.json({data:{updated:true},error:null});
    }
    // Explicit general-field edit: never reconstruct authoritative bin fields
    // from a disabled or stale client form.
    if(body.edit_fields==="general"){
      if(body.expected_product_at!==product.updated_at)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
      const input=body.item;
      if(Object.keys(input).some(k=>!["name","sku","note"].includes(k)))
        return response("optical_catalog_invalid","Only general details can be edited here.",422);
      const name=safe(input.name,180),sku=safe(input.sku,90),note=safe(input.note,500);
      if(!name||!sku||!/^([^\s,;()]){1,90}$/.test(sku))
        return response("optical_catalog_required","ชื่อสินค้า และ SKU / บาร์โค้ด จำเป็นต้องกรอก",422);
      if(await skuTaken(ctx,[sku],product.id))
        return response("optical_catalog_sku_duplicate","SKU / บาร์โค้ด ซ้ำภายในสาขา",409);
      const metadata=product.metadata&&typeof product.metadata==="object"?product.metadata:{};
      const query=ctx.db.from("products").update({name,sku,
        metadata:{...metadata,optical_note:note},updated_at:new Date().toISOString()})
        .eq("id",product.id).eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).is("deleted_at",null);
      const result=await (product.updated_at?query.eq("updated_at",product.updated_at):query.is("updated_at",null)).select("id").maybeSingle();
      if(result.error)return response(result.error.code==="23505"?"optical_catalog_sku_duplicate":"optical_catalog_update_failed","แก้ไขสินค้าไม่สำเร็จ",result.error.code==="23505"?409:503);
      if(!result.data)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
      await audit(ctx,"optical_catalog_general_updated",[product.id]);
      return NextResponse.json({data:{updated:true},error:null});
    }
    if(body.edit_fields!==undefined)return response("optical_catalog_invalid","Unknown edit scope.",422);
    const item=parseItem(body.item,ctx.currency);
    if(await skuTaken(ctx,[item.sku],product.id))
      return response("optical_catalog_sku_duplicate","SKU / บาร์โค้ด ซ้ำภายในสาขา",409);
    const {data:bin,error:binError}=await ctx.db.from("optical_stock_bins")
      .select("id,kind,unit_price,brand,model,color,frame_size,lens_index,lens_sph,lens_cyl")
      .eq("tenant_id",ctx.scope.session.tenant_id)
      .eq("branch_id",ctx.branchId).eq("product_id",product.id).maybeSingle();
    if(binError)return response("optical_catalog_inventory_check_failed","ตรวจสอบสต๊อกสินค้าไม่สำเร็จ",503);
    if(bin&&(bin.kind!==item.kind||Number(bin.unit_price)!==item.price))return response("optical_catalog_inventory_linked","Use the atomic price or specification editor for this product.",409);
    if(bin)return response("optical_catalog_stock_linked","Use scoped general or atomic linked edits for this product.",409);
    const metadata=product.metadata && typeof product.metadata==="object"?product.metadata:{};
    const updateQuery=ctx.db.from("products").update({
      name:item.name,sku:item.sku,category:item.category,price:item.price,sell_unit:item.unit,
      metadata:{...metadata,business_mode:"optical_retail",optical_kind:item.kind,
        optical_note:item.note,optical_brand:item.brand,optical_model:item.model,
        optical_color:item.color,optical_frame_size:item.frame_size,
        optical_lens_name:item.lens_name,optical_lens_index:item.lens_index,
        optical_lens_sph:item.lens_sph,optical_lens_cyl:item.lens_cyl,
        optical_lens_axis:item.lens_axis,optical_lens_add:item.lens_add},
      updated_at:new Date().toISOString()
    }).eq("id",product.id).eq("tenant_id",ctx.scope.session.tenant_id)
      .eq("branch_id",ctx.branchId).is("deleted_at",null);
    const {data:updated,error}=await (product.updated_at?updateQuery.eq("updated_at",product.updated_at):updateQuery.is("updated_at",null)).select("id").maybeSingle();
    if(error)return response(error.code==="23505"?"optical_catalog_sku_duplicate":"optical_catalog_update_failed",
      error.code==="23505"?"SKU / บาร์โค้ด ซ้ำภายในสาขา":"แก้ไขสินค้าไม่สำเร็จ",error.code==="23505"?409:500);
    if(!updated)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
    await audit(ctx,"optical_catalog_updated",[product.id]);
    return NextResponse.json({data:{updated:true},error:null});
  }catch(error){return catchError(error);}
}
/** Hide or restore a referenced Optical SKU without touching stock, reservations,
 * work-order links or receipts. Scoped to an active manager/owner in this branch. */
export async function PUT(request:Request){
  try{
    const body=await request.json().catch(()=>null) as {id?:string;branch_id?:string;action?:string}|null;
    const ctx=await context(request,body?.branch_id);
    if(!body||!["archive","restore"].includes(body.action??""))
      return response("optical_catalog_visibility_invalid","Invalid inventory visibility action.",422);
    const product=await findProduct(ctx,String(body.id??""));
    if(!product)return response("optical_catalog_not_found","ไม่พบสินค้า Optical ในสาขานี้",404);
    const archived=body.action==="archive";
    const metadata=product.metadata && typeof product.metadata==="object"?product.metadata:{};
    const archiveQuery=ctx.db.from("products").update({
      is_active:!archived,
      metadata:{
        ...metadata,
        optical_sale_archived_at:archived?new Date().toISOString():null,
        optical_sale_archived_by:archived?ctx.scope.session.user_id:null
      },
      updated_at:new Date().toISOString()
    }).eq("id",product.id).eq("tenant_id",ctx.scope.session.tenant_id)
      .eq("branch_id",ctx.branchId).is("deleted_at",null);
    const {data:changed,error}=await (product.updated_at?archiveQuery.eq("updated_at",product.updated_at):archiveQuery.is("updated_at",null)).select("id").maybeSingle();
    if(!changed&&!error)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
    if(error)return response("optical_catalog_visibility_failed","เปลี่ยนสถานะการจำหน่ายไม่สำเร็จ",503);
    await audit(ctx,archived?"optical_catalog_sale_archived":"optical_catalog_sale_restored",[product.id]);
    return NextResponse.json({data:{archived},error:null});
  }catch(error){return catchError(error);}
}

export async function DELETE(request:Request){
  try{
    const body=await request.json().catch(()=>null) as {id?:string;branch_id?:string;expected_product_at?:string|null;archive_if_referenced?:boolean}|null;
    const ctx=await context(request,body?.branch_id);
    const product=await findProduct(ctx,String(body?.id??""));
    if(!product)return response("optical_catalog_not_found","ไม่พบสินค้า Optical ในสาขานี้",404);
    if(body?.archive_if_referenced===true&&body.expected_product_at!==product.updated_at)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
    // Deleting an inventory-linked SKU could break outstanding reservations,
    // receipts or legacy recipes: require a separate stock cutover instead.
    const refs=await Promise.all([
      ctx.db.from("optical_stock_bins").select("id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1),
      ctx.db.from("recipes").select("product_id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1),
      ctx.db.from("optical_work_order_lines").select("id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1),
      ctx.db.from("order_items").select("id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1),
      ctx.db.from("optical_stock_adjustments").select("id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1),
      ctx.db.from("optical_pos_sale_stock_ledger").select("id").eq("tenant_id",ctx.scope.session.tenant_id)
        .eq("branch_id",ctx.branchId).eq("product_id",product.id).limit(1)
    ]);
    if(refs.some(r=>r.error))return response("optical_catalog_reference_check_failed","ตรวจสอบรายการอ้างอิงไม่สำเร็จ",503);
    if(refs.some(r=>(r.data??[]).length>0)){
      if(body?.archive_if_referenced!==true)return response("optical_catalog_in_use","สินค้านี้มีข้อมูลอ้างอิง ให้ใช้การเก็บประวัติแทน",409);
      const now=new Date().toISOString();
      const q=ctx.db.from("products").update({is_active:false,updated_at:now,metadata:{...product.metadata,optical_sale_archived_at:now,optical_sale_archived_by:ctx.scope.session.user_id}})
        .eq("id",product.id).eq("tenant_id",ctx.scope.session.tenant_id).eq("branch_id",ctx.branchId).is("deleted_at",null);
      const {data,error}=await (product.updated_at?q.eq("updated_at",product.updated_at):q.is("updated_at",null)).select("id").maybeSingle();
      if(error)return response("optical_catalog_visibility_failed","ไม่สามารถนำสินค้าออกจากหน้าขายได้",503);
      if(!data)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
      await audit(ctx,"optical_catalog_sale_archived",[product.id]);
      return NextResponse.json({data:{deleted:false,archived:true},error:null});
    }
    const deleteQuery=ctx.db.from("products").update({
      is_active:false,deleted_at:new Date().toISOString(),updated_at:new Date().toISOString(),
      deleted_by:ctx.scope.session.user_id,delete_reason:"optical_catalog_soft_delete"
    }).eq("id",product.id).eq("tenant_id",ctx.scope.session.tenant_id)
      .eq("branch_id",ctx.branchId).is("deleted_at",null);
    const {data:deleted,error}=await (product.updated_at?deleteQuery.eq("updated_at",product.updated_at):deleteQuery.is("updated_at",null)).select("id").maybeSingle();
    if(!deleted&&!error)return response("optical_catalog_changed","สินค้าเปลี่ยนแปลงแล้ว กรุณาโหลดข้อมูลใหม่",409);
    if(error)return response("optical_catalog_delete_failed","ไม่สามารถลบสินค้าได้",500);
    await audit(ctx,"optical_catalog_soft_deleted",[product.id]);
    return NextResponse.json({data:{deleted:true},error:null});
  }catch(error){return catchError(error);}
}