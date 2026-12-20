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
 const db=getSupabaseServiceClient();
 const ingredient=await db.from("ingredients").select("id").eq("id",id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).not("name","ilike","STOCK:%").not("name","ilike","__archived__:%").maybeSingle();
 if(ingredient.error||!ingredient.data)return fail("pos118_price_unavailable","ไม่พบวัตถุดิบในสาขานี้",409);
 const row=await db.from("pos118_custom_ingredient_prices").select("price_satang").eq("ingredient_id",id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).maybeSingle();
 if(row.error)return fail("pos118_price_unavailable","ยังไม่พร้อมตั้งราคาเพิ่ม",409);
 return ok({price_satang:row.data?.price_satang??null});
 }catch{return fail("pos118_price_scope","ไม่สามารถเข้าถึงราคาวัตถุดิบ",403);}
}
export async function POST(req:Request){
 try{
 const s=await allowed(),b=await req.json().catch(()=>null);
 if(!s||typeof b?.id!=="string"||!POS118_UUID.test(b.id))return fail("pos118_price_scope","ไม่มีสิทธิ์แก้ไขราคาวัตถุดิบ",403);
 if(!Number.isSafeInteger(b.price_satang)||b.price_satang<0||b.price_satang>9999999)return fail("pos118_price_invalid","ราคาเพิ่มไม่ถูกต้อง",422);
 const db=getSupabaseServiceClient();
 const ingredient=await db.from("ingredients").select("id").eq("id",b.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).not("name","ilike","STOCK:%").not("name","ilike","__archived__:%").maybeSingle();
 if(ingredient.error||!ingredient.data)return fail("pos118_price_scope","ไม่พบวัตถุดิบในสาขานี้",403);
 const row=await db.from("pos118_custom_ingredient_prices").upsert({tenant_id:s.tenant_id,branch_id:s.branch_id,ingredient_id:b.id,price_satang:b.price_satang},{onConflict:"tenant_id,branch_id,ingredient_id"}).select("price_satang").single();
 if(row.error||!row.data)return fail("pos118_price_save_failed","บันทึกราคาเพิ่มไม่สำเร็จ",409);
 return ok({price_satang:row.data.price_satang});
 }catch{return fail("pos118_price_scope","ไม่มีสิทธิ์แก้ไขราคาวัตถุดิบ",403);}
}
