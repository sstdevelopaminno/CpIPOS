import {hasBranchFeature} from "@/lib/feature-gate";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";

/** Catalog-only delegated access. Never use this policy for POS login, shift, warehouse, PIN or archive. */
export const SUPHALAK_CATALOG_TENANT = "5abc8248-7218-43fa-8e93-a3c64b74b81e";
export function isSuphalakCatalogManager(auth: CatalogSession): boolean {
 return auth.tenantId===SUPHALAK_CATALOG_TENANT && !!auth.branchId && !!auth.userId && (auth.branchRole==="owner"||auth.branchRole==="manager");
}
type CatalogSession={tenantId:string|null|undefined;branchId:string|null|undefined;userId:string|null|undefined;branchRole:string|null|undefined};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Caller must already authenticate a POS session with inventory:view and stock_management. */
export async function delegatedCatalogBranches(auth: CatalogSession): Promise<string[]> {
 if(!isSuphalakCatalogManager(auth))return [];
 try { const result=await getPrimarySupabaseServiceClient().rpc("rw_catalog_delegate_branches_v1",{p_tenant:auth.tenantId,p_source:auth.branchId,p_actor:auth.userId});
 return !result.error&&Array.isArray(result.data)&&result.data.every((v:unknown)=>typeof v==="string"&&UUID.test(v))?result.data:[]; } catch { return []; }
}
/** Call only after establishing target membership or catalog delegation. Fail closed on feature lookup errors. */
export async function delegatedCatalogTargetFeatureEnabled(auth: CatalogSession,target: string): Promise<boolean> {
 if(!isSuphalakCatalogManager(auth)||!UUID.test(target)||target===auth.branchId)return false;
 try { return await hasBranchFeature(auth.tenantId!,target,"stock_management") === true; } catch { return false; }
}
export async function catalogTargetAllowed(auth: CatalogSession,target: unknown): Promise<boolean> {
 if(typeof target!=="string"||!auth.branchId||!auth.tenantId||!auth.userId||!["owner","manager"].includes(auth.branchRole??""))return false;
 if(target===auth.branchId)return true;
 if(!UUID.test(target)||!isSuphalakCatalogManager(auth))return false;
 return (await delegatedCatalogBranches(auth)).includes(target)&&await delegatedCatalogTargetFeatureEnabled(auth,target);
}
