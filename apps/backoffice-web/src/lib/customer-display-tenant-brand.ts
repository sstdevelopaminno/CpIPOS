import type {CustomerDisplayBranding} from "@/lib/customer-display-branding";
export type DisplayTenantProfile={id:string;name:string|null;display_name:string|null;logo_url:string|null};
export function tenantDisplayIdentity(profile:DisplayTenantProfile,mode:CustomerDisplayBranding){
 const logo=String(profile.logo_url??"").trim();
 const allowed=logo.length<=2_000_000&&(logo.startsWith("https://")||logo.startsWith("http://")||logo.startsWith("data:image/"));
 return {store_name:String(profile.display_name??"").trim()||String(profile.name??"").trim()||"CpIPOS",store_logo_url:mode==="store"&&allowed?logo:null};
}
export function matchesDisplayTenantIdentity(payload:Record<string,unknown>,profile:DisplayTenantProfile){
 const name=String(payload.store_name??"").trim(),logo=String(payload.store_logo_url??"").trim();
 const names=[profile.name,profile.display_name,tenantDisplayIdentity(profile,"store").store_name].map(v=>String(v??"").trim()).filter(Boolean);
 // A nonempty foreign logo is never an acceptable active-bill source.
 return names.includes(name)&&(!logo||logo===String(profile.logo_url??"").trim());
}
export function verifiedDisplayPayload(payload:Record<string,unknown>,profile:DisplayTenantProfile,mode:CustomerDisplayBranding){
 const identity=tenantDisplayIdentity(profile,mode);
 if(payload.phase!=="idle"&&!matchesDisplayTenantIdentity(payload,profile)){
  // Do not relabel a potentially foreign bill as belonging to this shop.
  return {...payload,...identity,phase:"idle",transaction_kind:undefined,order_no:null,items:[],subtotal_amount:0,discount_amount:0,tax_amount:0,total_amount:0,cash_received:null,change_amount:null,payment_method:null,payment_qr_url:null,media_urls:[]};
 }
 return {...payload,...identity};
}
