import { requirePosSession, requirePermission } from "@/lib/pos-session-guard";
import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { isPos118PrintScope, POS118_UUID } from "@/lib/printing/pos118-checkout-print-status";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { ok, fail } from "@/lib/http";
async function allowed(){
 const scope=await requirePosSession();
 requirePermission(scope,"inventory:view");
 if(!isPos118PrintScope(scope.session)||scope.session.device_id!=="03af6b52-18e3-4a55-a480-8d10ba51d354"||!["owner","manager"].includes(scope.session.role))return null;
 await assertPosMenuPageAllowed(scope.session.tenant_id,"/preview/pos/stock");
 return scope.session;
}
export async function GET(req:Request){
 try{
 const s=await allowed(); const id=new URL(req.url).searchParams.get("id");
 if(!s||!id||!POS118_UUID.test(id))return fail("pos118_price_scope","ไม่สามารถเข้าถึงราคาวัตถุดิบ",403);
 const row=await getSupabaseServiceClient().from("ingredients").select("id,pos118_extra_price_satang").eq("id",id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).maybeSingle();
 if(row.error||!row.data)return fail("pos118_price_unavailable","ยังไม่พร้อมตั้งราคาเพิ่ม",409);
 return ok({price_satang:row.data.pos118_extra_price_satang});
 }catch{return fail("pos118_price_scope","ไม่สามารถเข้าถึงราคาวัตถุดิบ",403);}
}
export async function POST(req:Request){
 try{
 const s=await allowed(),b=await req.json().catch(()=>null);
 if(!s||typeof b?.id!=="string"||!POS118_UUID.test(b.id))return fail("pos118_price_scope","ไม่มีสิทธิ์แก้ไขราคาวัตถุดิบ",403);
 if(!Number.isSafeInteger(b.price_satang)||b.price_satang<0||b.price_satang>9999999)return fail("pos118_price_invalid","ราคาเพิ่มไม่ถูกต้อง",422);
 const row=await getSupabaseServiceClient().from("ingredients").update({pos118_extra_price_satang:b.price_satang}).eq("id",b.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).not("name","ilike","STOCK:%").not("name","ilike","__archived__:%").select("id,pos118_extra_price_satang").maybeSingle();
 if(row.error||!row.data)return fail("pos118_price_save_failed","บันทึกราคาเพิ่มไม่สำเร็จ",409);
 return ok({price_satang:row.data.pos118_extra_price_satang});
 }catch{return fail("pos118_price_scope","ไม่มีสิทธิ์แก้ไขราคาวัตถุดิบ",403);}
}
