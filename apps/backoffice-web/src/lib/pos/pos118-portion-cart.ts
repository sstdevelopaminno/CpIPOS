// Client-only representation of the versioned POS-118 dine-in contract.
// Neither stored browser state nor a displayed quote grants authority to sell.
import type { Pos118PortionOrderLine, Pos118NewOrderLine, Pos118PortionOrderRequest } from "./pos118-ingredient-rate-policy";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const requestId=/^pos118-portions-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type PortionCartLine = {cart_line_id?:string;product_id:string;name:string;quantity:number;price:number;notes?:string|null;
  pos118_portion?:Pos118PortionOrderLine;pos118_order_id?:string|null;pos118_revision?:number};
export type PortionOrderRef={id:string;portion_revision?:number|null;status:string};
export type PortionCommitBody=Omit<Pos118PortionOrderRequest,"subtotalSatang"|"requestId">;
export type PortionPending={key:string;tableId:string;sessionId:string;shiftId:string;body:PortionCommitBody;cart:PortionCartLine[]};
function ensureId(value:unknown):string {if(typeof value!=="string"||!uuid.test(value))throw new Error("INVALID_PORTION_ID");return value;}
function positive(value:number,max=999){if(!Number.isSafeInteger(value)||value<1||value>max)throw new Error("INVALID_PORTION_QUANTITY");return value;}
function cents(value:number){const result=Math.round(value*100);if(!Number.isSafeInteger(result)||result<0||result>999999999999||Math.abs(value-result/100)>0.000001)throw new Error("INVALID_PORTION_AMOUNT");return result;}
export function portionRevision(value:unknown):number|null {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=1&&value<2147483647?value:null;
}
export function makePortionCartLine(args:{lineId:string;productId:string;name:string;quantity:number;price:number;priceKind:"regular"|"special";
  primaryIngredientId:string|null;selections:Pos118NewOrderLine["selections"];note:string|null;displayNotes:string|null;order:PortionOrderRef|null}):PortionCartLine{
  const lineId=ensureId(args.lineId), productId=ensureId(args.productId),quantity=positive(args.quantity);
  const price=cents(args.price);
  const revision=args.order?portionRevision(args.order.portion_revision):0;
  if(args.order&&revision===null)throw new Error("LEGACY_ORDER_NOT_ENROLLED");
  return {cart_line_id:lineId,product_id:productId,name:args.name,quantity,price:price/100,notes:args.displayNotes,
    pos118_order_id:args.order?.id??null,pos118_revision:revision??0,
    pos118_portion:{lineId,productId,quantity,claimedUnitPriceSatang:price,priceKind:args.priceKind,
      primaryIngredientId:args.primaryIngredientId,selections:args.selections.map(x=>({...x})),note:args.note}};
}
export function buildPortionCommitBody(args:{tableId:string;order:PortionOrderRef|null;cart:PortionCartLine[];discount:number;grandTotal:number}):PortionCommitBody{
  const orderId=args.order?.id??null;
  const expectedRevision=args.order?portionRevision(args.order.portion_revision):0;
  if(args.order&&(args.order.status!=="queued"||expectedRevision===null))throw new Error("LEGACY_ORDER_NOT_ENROLLED");
  const seen=new Set<string>();
  const items=args.cart.map(item=>{
    const line=item.pos118_portion;
    if(!line||item.cart_line_id!==line.lineId||item.product_id!==line.productId||line.claimedUnitPriceSatang!==cents(item.price)||
      item.pos118_order_id!==orderId||item.pos118_revision!==expectedRevision||seen.has(line.lineId))throw new Error("PORTION_CART_RELOAD_REQUIRED");
    ensureId(line.lineId);ensureId(line.productId);seen.add(line.lineId);
    const quantity=positive(item.quantity);
    if("retain" in line&&quantity>line.quantity)throw new Error("PORTION_ADD_NEW_LINE");
    return {...line,quantity};
  });
  if((!orderId&&!items.length)||items.length>100)throw new Error("PORTION_CART_INVALID");
  return {tableId:ensureId(args.tableId),orderId:orderId?ensureId(orderId):null,expectedRevision:expectedRevision??0,
    items,discountSatang:cents(args.discount),claimedGrandTotalSatang:cents(args.grandTotal)};
}
export function markPortionCommitted(cart:PortionCartLine[],orderId:string,revision:number):PortionCartLine[]{
  ensureId(orderId);if(portionRevision(revision)===null)throw new Error("PORTION_REVISION_INVALID");
  return cart.map(item=>{const line=item.pos118_portion;if(!line)throw new Error("PORTION_CART_INVALID");
    return {...item,pos118_order_id:orderId,pos118_revision:revision,
      pos118_portion:{lineId:line.lineId,productId:line.productId,quantity:positive(item.quantity),claimedUnitPriceSatang:cents(item.price),retain:true}};});
}
export function hydratePortionCartLine(item:PortionCartLine,metadata:unknown,orderId:string,revision:number):PortionCartLine{
  if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))throw new Error("PORTION_SNAPSHOT_MISSING");
  const snapshot=metadata as Record<string,unknown>;
  if(snapshot.version!==1||snapshot.productId!==item.product_id||snapshot.unitPriceSatang!==cents(item.price)||
    portionRevision(revision)===null)throw new Error("PORTION_SNAPSHOT_MISMATCH");
  const lineId=ensureId(snapshot.lineId);ensureId(orderId);
  return {...item,cart_line_id:lineId,pos118_order_id:orderId,pos118_revision:revision,
    pos118_portion:{lineId,productId:item.product_id,quantity:positive(item.quantity),claimedUnitPriceSatang:cents(item.price),retain:true}};
}
export function matchesPortionDraft(cart:PortionCartLine[],orderId:string,revision:number){
  return cart.length>0&&cart.every(item=>item.pos118_portion&&item.pos118_order_id===orderId&&item.pos118_revision===revision);
}
export function portionStorageKey(sessionId:string){return "cpi-pos118-portion-pending-v1:"+ensureId(sessionId);}
export function parsePortionPending(raw:string|null,tableId:string,sessionId:string,shiftId:string):PortionPending|null{
  if(raw===null)return null;
  const pending=JSON.parse(raw) as PortionPending;
  if(!pending||!requestId.test(pending.key)||pending.tableId!==tableId||pending.sessionId!==sessionId||pending.shiftId!==shiftId||
    pending.body?.tableId!==tableId||!Array.isArray(pending.cart)||!Array.isArray(pending.body?.items))throw new Error("PORTION_PENDING_RELOAD_REQUIRED");
  const verified=buildPortionCommitBody({tableId,order:pending.body.orderId?{id:pending.body.orderId,status:"queued",portion_revision:pending.body.expectedRevision}:null,
    cart:pending.cart,discount:pending.body.discountSatang/100,grandTotal:pending.body.claimedGrandTotalSatang/100});
  if(JSON.stringify(verified)!==JSON.stringify(pending.body))throw new Error("PORTION_PENDING_RELOAD_REQUIRED");
  return pending;
}

// A single local journal per saved bill revision. Never replace an ambiguous
// cash request with a void or a different amount. Server-side receipt and
// order/shift validation remain authoritative.
export function portionTerminalStorageKey(orderId:string,revision:number){
  if(portionRevision(revision)===null)throw new Error("PORTION_REVISION_INVALID");
  return "cpi-pos118-terminal-pending-v1:"+ensureId(orderId)+":"+revision;
}
export function persistPortionTerminalRequest(
  storage:Pick<Storage,"getItem"|"setItem">,orderId:string,revision:number,
  action:"cash"|"cancel",body:object
){
  const key=portionTerminalStorageKey(orderId,revision);
  const serialized=JSON.stringify({action,body});
  const existing=storage.getItem(key);
  if(existing!==null&&existing!==serialized)throw new Error("PORTION_TERMINAL_PENDING_CONFLICT");
  if(existing===null)storage.setItem(key,serialized);
  if(storage.getItem(key)!==serialized)throw new Error("PORTION_TERMINAL_PENDING_CONFLICT");
  return {storageKey:key,serialized};
}
