/** Trusted server-side scope and immutable metadata read from orders, never
 * a client-supplied device or flag. The lifecycle SQL protects this marker
 * across creation mode/feature changes. Ordinary orders in the same branch
 * and all other tenants/branches keep their provider workflow. */
type Scope = {tenant_id:string;branch_id:string};
export function isPos118ProviderTargetScope(tenantId:unknown,branchId:unknown,target:Scope):boolean {
 return tenantId===target.tenant_id&&branchId===target.branch_id;
}
export function hasPos118CandidateOrderMarker(metadata:unknown):boolean {
 return metadata!==null&&typeof metadata==="object"&&!Array.isArray(metadata)&&Object.hasOwn(metadata,"pos118_order_v1");
}
