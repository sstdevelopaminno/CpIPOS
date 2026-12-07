import type { DisplayPreferenceScope } from "@/lib/customer-display-orientation";
export type CustomerDisplayBranding = "system" | "store";
export function parseCustomerDisplayBranding(value:unknown):CustomerDisplayBranding {
 return value==="system"?"system":"store";
}
// Match the existing orientation scope: tenant, branch, terminal. Never global.
export function customerDisplayBrandingCookie(scope:DisplayPreferenceScope):string|null {
 const device=scope.id?.trim()||scope.code?.trim();
 if(!scope.tenantId?.trim()||!scope.branchId?.trim()||!device)return null;
 return "cpipos_cd_branding_"+[scope.tenantId,scope.branchId,device].map(v=>encodeURIComponent(v)).join(".");
}
export function readCustomerDisplayBranding(header:string,key:string|null):CustomerDisplayBranding {
 if(!key)return "store";
 const value=header.split(";").map(v=>v.trim()).find(v=>v.startsWith(key+"="))?.slice(key.length+1);
 return parseCustomerDisplayBranding(value);
}
export function customerDisplayBrandingCookieValue(key:string,mode:CustomerDisplayBranding,secure:boolean):string {
 return key+"="+mode+"; Path=/; Max-Age=31536000; SameSite=Lax"+(secure?"; Secure":"");
}
export function resolveCustomerDisplayLogo(mode:CustomerDisplayBranding,logo:unknown):string|null {
 if(mode==="system"||typeof logo!=="string")return null;
 return logo.trim()||null;
}
