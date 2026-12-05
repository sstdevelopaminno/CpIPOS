/** Readiness-only contract. It cannot authorize a write even when enrolled.
 * Candidate, not connected to any production API or environment variable.
 */
export function rwCheckoutReadinessProbeAllowed(env:{VERCEL_ENV?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_CHECKOUT_READINESS_ENABLED?:string}){
 return env.VERCEL_ENV==="production"&&env.RW_CHECKOUT_READINESS_ENABLED==="true"&&
 (env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co"||env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co/");
}
const denied=["checkout_write_enabled","payment_write_enabled","document_write_enabled","print_enqueue_enabled","production_release_authorized"] as const;
export function parseRwCheckoutReadiness(data:unknown){
 if(!data||typeof data!=="object"||Array.isArray(data))return null;
 const r=data as Record<string,unknown>;
 const keys=["version","eligible","session_verified","device_verified","shift_verified","readiness_enrolled",...denied];
 if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(r,k))||r.version!==1||r.eligible!==true||r.session_verified!==true||r.device_verified!==true||r.shift_verified!==true||typeof r.readiness_enrolled!=="boolean"||denied.some(k=>r[k]!==false))return null;
 return {version:1,eligible:true,session_verified:true,device_verified:true,shift_verified:true,readiness_enrolled:r.readiness_enrolled,checkout_write_enabled:false,payment_write_enabled:false,document_write_enabled:false,print_enqueue_enabled:false,production_release_authorized:false} as const;
}
