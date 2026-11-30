export type CustomerDisplayOrientation = "auto" | "landscape" | "portrait" | "portrait-left";
export type DisplayPreferenceScope = {tenantId:string;branchId:string;id?:string|null;code?:string|null};
export function parseCustomerDisplayOrientation(value:unknown):CustomerDisplayOrientation {
  return value==="landscape"||value==="portrait"||value==="portrait-left"?value:"auto";
}
export function customerDisplayOrientationCookie(scope:DisplayPreferenceScope):string|null {
  const device=scope.id?.trim()||scope.code?.trim();
  if(!scope.tenantId||!scope.branchId||!device)return null;
  // Cookie name encodes the authenticated tenant, branch and terminal; never a global switch.
  return "cpipos_cd_orientation_"+[scope.tenantId,scope.branchId,device].map(v=>encodeURIComponent(v)).join(".");
}
export function readCustomerDisplayOrientation(header:string,key:string|null):CustomerDisplayOrientation {
  if(!key)return "auto";
  const value=header.split(";").map(v=>v.trim()).find(v=>v.startsWith(key+"="))?.slice(key.length+1);
  return parseCustomerDisplayOrientation(value);
}
export function customerDisplayOrientationCookieValue(key:string,orientation:CustomerDisplayOrientation,secure:boolean):string {
  return key+"="+orientation+"; Path=/; Max-Age=31536000; SameSite=Lax"+(secure?"; Secure":"");
}
