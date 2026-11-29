// A separate read-only live boundary; never relax the isolated writer fence.
export function rwLiveReadinessAllowed(env:{VERCEL_ENV?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_LIVE_READINESS_ENABLED?:string}):boolean{
 return env.VERCEL_ENV==="production"&&env.RW_LIVE_READINESS_ENABLED==="true"&&
 (env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co"||env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co/");
}
export function parseRwLiveReadiness(data:unknown){
 if(!data||typeof data!=="object"||Array.isArray(data))return null;
 const r=data as Record<string,unknown>;
 if(r.eligible!==true||typeof r.readiness_enrolled!=="boolean"||r.warehouse_write_enabled!==false||r.checkout_write_enabled!==false||r.finance_write_enabled!==false||r.production_release_authorized!==false)return null;
 return {eligible:true,readiness_enrolled:r.readiness_enrolled,warehouse_write_enabled:false,checkout_write_enabled:false,finance_write_enabled:false,production_release_authorized:false};
}
