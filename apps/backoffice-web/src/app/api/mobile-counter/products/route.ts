import { NextResponse } from "next/server";
import { requireMobileCounterPilot } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError } from "@/lib/pos-session-guard";
import { FeatureGateError } from "@/lib/feature-gate";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { loadProductMediaMap } from "@/lib/product-media";
import { mobileRwRule } from "@/lib/retail-wholesale/mobile-legacy-quote";
import { MOBILE_CATALOG_PAGE_SIZE,mobileCatalogPage,parseMobileCatalogQuery } from "@/lib/retail-wholesale/mobile-catalog-query";

export const dynamic = "force-dynamic";
function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Read-only, branch-scoped catalog. A scanner never depends on a truncated listing. */
export async function GET(request: Request) {
  try {
    const url=new URL(request.url);
    if(process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT!=="true"||!process.env.MOBILE_COUNTER_LOGIN_ORIGIN||
       url.origin!==process.env.MOBILE_COUNTER_LOGIN_ORIGIN.trim())return reply({error:{code:"mobile_counter_deployment_denied"}},403);
    const {scope}=await requireMobileCounterPilot();
    const s=scope.session;
    let query:ReturnType<typeof parseMobileCatalogQuery>;
    try{query=parseMobileCatalogQuery(url.searchParams);}catch{return reply({error:{code:"mobile_catalog_invalid"}},422);}
    const base=getPrimarySupabaseServiceClient().from("products")
      .select("id,sku,name,category,price,metadata,updated_at")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("is_active",true).is("deleted_at",null);
    const result=query.kind==="barcode"
      ?await base.eq("sku",query.barcode).limit(2).abortSignal(AbortSignal.timeout(10000))
      :await (query.pattern?base.ilike("name",query.pattern):base).order("category").order("name").order("id")
        .range(query.offset,query.offset+MOBILE_CATALOG_PAGE_SIZE).abortSignal(AbortSignal.timeout(10000));
    if(result.error)return reply({error:{code:"catalog_unavailable"}},503);
    let page;
    try{page=mobileCatalogPage(query,result.data??[]);}catch{return reply({error:{code:"mobile_catalog_barcode_ambiguous"}},409);}
    const thumbnails=new Map<string,string>();
    if(page.rows.length)try{
      const assets=await loadProductMediaMap({tenantId:s.tenant_id,branchId:s.branch_id,productIds:page.rows.map(p=>p.id)});
      for(const [id,asset] of assets)thumbnails.set(id,asset.thumbnail_url);
    }catch{/* Optional media. */}
    const products=page.rows.map(p=>{
      let rule:ReturnType<typeof mobileRwRule>|null=null,wholesaleReady=false;
      try{rule=mobileRwRule(p);try{mobileRwRule(p,"wholesale");wholesaleReady=true;}catch{/* Invalid wholesale prices are not quotable. */}}catch{/* Unconfigured remains visible, never quotable. */}
      return {id:p.id,name:p.name,sku:p.sku,category:p.category,reference_price:Number(p.price??0),thumbnail_url:thumbnails.get(p.id)??null,
        revision:rule?.revision??null,wholesale_ready:wholesaleReady,units:rule?["piece",...(rule.pack?["pack"]:[]),...(rule.carton?["carton"]:[])]:[]};
    });
    return reply({data:{checkout_enabled:false,quote_enabled:process.env.MOBILE_COUNTER_RW_QUOTE_ENABLED==="true",products,next_offset:page.nextOffset}});
  }catch(e){
    if(e instanceof PosGuardError||e instanceof FeatureGateError)return reply({error:{code:e.code}},e.status);
    return reply({error:{code:"mobile_counter_unavailable"}},503);
  }
}
