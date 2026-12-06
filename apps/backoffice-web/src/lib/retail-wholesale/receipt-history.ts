// Verify an immutable goods receipt event against its exact scoped command.
export type ReceiptHistoryRow={requestId:string;lineId:string;actorId:string;sku:string;quantity:number;costMinor:number;evidenceRef:string;createdAt:string};
type Scope={branchId:string;orderId:string;lineId:string;sku:string};
type Event={request_id:unknown;purchase_line_id:unknown;actor_id:unknown;quantity:unknown;cost_minor:unknown;response:unknown;created_at:unknown};
type Command={request_id:unknown;actor_id:unknown;payload:unknown;result:unknown};
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
const uuid=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const integer=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value);
function exact(a:unknown,b:unknown):boolean{
 if(a===b)return true;
 if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>exact(v,b[i]));
 const x=record(a),y=record(b);
 return !!x&&!!y&&Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>Object.hasOwn(y,k)&&exact(x[k],y[k]));
}
export function verifyReceiptHistoryRow(scope:Scope,e:Event,c:Command|undefined):ReceiptHistoryRow|null{
 const payload=record(c?.payload),result=record(c?.result);
 if(!c||!payload||!result||!uuid(e.request_id)||c.request_id!==e.request_id||!uuid(e.actor_id)||c.actor_id!==e.actor_id||!uuid(e.purchase_line_id)||e.purchase_line_id!==scope.lineId||!scope.sku||payload.operation!=="rw_live_goods_receipt"||payload.branch_id!==scope.branchId||payload.order_id!==scope.orderId||payload.purchase_line_id!==scope.lineId)return null;
 if(!integer(e.quantity)||e.quantity<=0||payload.quantity!==e.quantity||!integer(e.cost_minor)||e.cost_minor<0||result.receipt_cost_minor!==e.cost_minor||result.purchase_line_id!==scope.lineId||result.gl_posted!==false||!integer(result.received_quantity)||result.received_quantity<e.quantity||!exact(e.response,c.result))return null;
 if(typeof payload.evidence_ref!=="string"||payload.evidence_ref.trim()!==payload.evidence_ref||payload.evidence_ref.length<8||payload.evidence_ref.length>120||typeof e.created_at!=="string"||!Number.isFinite(Date.parse(e.created_at)))return null;
 return {requestId:e.request_id,lineId:e.purchase_line_id,actorId:e.actor_id,sku:scope.sku,quantity:e.quantity,costMinor:e.cost_minor,evidenceRef:payload.evidence_ref,createdAt:e.created_at};
}
