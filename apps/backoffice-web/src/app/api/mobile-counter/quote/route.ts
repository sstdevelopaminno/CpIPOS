import { NextResponse } from "next/server";
import { requireMobileCounterPilot } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError } from "@/lib/pos-session-guard";
import { FeatureGateError } from "@/lib/feature-gate";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { parseLiveRwQuote, parseLiveRwTax } from "@/lib/retail-wholesale/live-checkout";
import { quoteMobileRwCart } from "@/lib/retail-wholesale/mobile-legacy-quote";

export const dynamic="force-dynamic";
function reply(data:unknown,status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});}
/** Read-only quote. No payment, stock reservation, or client-supplied monetary values. */
export async function POST(request:Request){
 try{
  const origin=process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
  if(process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT!=="true"||process.env.MOBILE_COUNTER_RW_QUOTE_ENABLED!=="true"||
    !origin||new URL(request.url).origin!==origin||request.headers.get("origin")!==origin)
    return reply({error:{code:"mobile_quote_denied"}},403);
  const {scope}=await requireMobileCounterPilot();
  const s=scope.session;
  let input:ReturnType<typeof parseLiveRwQuote>;
  try{input=parseLiveRwQuote(await request.json());}catch{return reply({error:{code:"mobile_quote_invalid"}},422);}
  const db=getPrimarySupabaseServiceClient();
  const [catalog,tax]=await Promise.all([
    db.from("products").select("id,sku,name,price,metadata,updated_at")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("is_active",true).is("deleted_at",null)
      .in("id",input.lines.map(l=>l.productId)),
    db.from("tenant_tax_settings").select("id,is_enabled,calculation_base,settings,updated_at")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).maybeSingle()
  ]);
  if(catalog.error||tax.error)return reply({error:{code:"mobile_quote_unavailable"}},503);
  try{
    const quote=quoteMobileRwCart(input,catalog.data??[],parseLiveRwTax(tax.data));
    return reply({data:quote});
  }catch{return reply({error:{code:"mobile_quote_catalog_or_tax_conflict"}},409);}
 }catch(e){
  if(e instanceof PosGuardError||e instanceof FeatureGateError)return reply({error:{code:e.code}},e.status);
  return reply({error:{code:"mobile_quote_unavailable"}},503);
 }
}
