import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {readThroughRuntimeCache} from "@/lib/route-runtime-cache";
import type {DisplayTenantProfile} from "@/lib/customer-display-tenant-brand";
export async function loadDisplayTenantProfile(tenantId:string,forceRefresh=false):Promise<DisplayTenantProfile>{
 const {value}=await readThroughRuntimeCache<DisplayTenantProfile>({
  key:"customer-display-tenant-profile:"+tenantId,ttlMs:2000,forceRefresh,loaderTimeoutMs:2500,
  loader:async(signal)=>{
   const {data,error}=await getSupabaseServiceClient().from("tenants").select("id,name,display_name,logo_url").eq("id",tenantId).abortSignal(signal!).maybeSingle<DisplayTenantProfile>();
   if(error||!data||data.id!==tenantId)throw new Error("customer_display_tenant_profile_unavailable");
   return data;
  }
 });
 return value;
}
