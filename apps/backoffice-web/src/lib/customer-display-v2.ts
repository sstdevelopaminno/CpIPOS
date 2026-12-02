export type CustomerDisplayV2Phase = "idle" | "cart" | "cash" | "qr" | "paid";
export type CustomerDisplayV2PaymentMethod = "cash" | "bank_transfer" | null;

export const CUSTOMER_DISPLAY_V2_IDLE_TIMEOUT_MS = 5 * 60_000;
export const CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS = 500;
export const CUSTOMER_DISPLAY_V2_ENABLED_KEY = "pos_customer_display_v2_enabled_v001";

/**
 * Windows Web POS already opens a device-local second monitor automatically.
 * Unlike a separately paired browser display, it must not require the operator
 * to open the manual pairing/setup page before sale items start publishing.
 * The publish/read endpoints still enforce POS session, branch and device scope.
 * Never auto-enable a regular browser or an unrelated Windows desktop process.
 */
export function isIntegratedWindowsWebPos(): boolean {
  if (typeof window === "undefined") return false;
  const runtime = (window as unknown as {
    CpIPOSWindowsRuntime?: { runtime?: string };
  }).CpIPOSWindowsRuntime;
  return runtime?.runtime === "windows_native_webview2";
}

export const CUSTOMER_DISPLAY_V2_SALE_STATE_EVENT = "pos:customer-display-v2-sale-state";
export const CUSTOMER_DISPLAY_V2_PAYMENT_EVENT = "pos:customer-display-v2-payment";
export const CUSTOMER_DISPLAY_V2_PAYMENT_STORAGE_KEY = "pos_customer_display_v2_payment_v001";
export const CUSTOMER_DISPLAY_V2_LAST_ACTIVITY_KEY = "pos_customer_display_v2_last_activity_v001";

export type CustomerDisplayV2PaymentState = {
  phase: "cash" | "qr" | "paid";
  order_no?: string | null;
  total_amount?: number | null;
  cash_received?: number | null;
  change_amount?: number | null;
  payment_method?: CustomerDisplayV2PaymentMethod;
  payment_qr_url?: string | null;
  updated_at: string;
};

export type CustomerDisplayV2ItemPayload = {
  product_id: string;
  name: string;
  quantity: number;
  price: number;
  notes?: string | null;
  line_total?: number;
  quantity_label?: string;
  price_unit_label?: string;
};

export type CustomerDisplayV2Payload = {
  version: 2;
  transaction_kind?: "recycling_buy" | "recycling_sell";
  tax_amount?: number;
  phase: CustomerDisplayV2Phase;
  store_name: string;
  store_logo_url: string | null;
  branch_name: string | null;
  device_id: string | null;
  device_code: string | null;
  device_name: string | null;
  order_no: string | null;
  items: CustomerDisplayV2ItemPayload[];
  subtotal_amount?: number | null;
  discount_amount?: number | null;
  total_amount: number;
  cash_received: number | null;
  change_amount: number | null;
  payment_method: CustomerDisplayV2PaymentMethod;
  payment_qr_url: string | null;
  media_urls: string[];
  last_activity_at: string;
  updated_at: string;
};

function channelPart(value: string | null | undefined) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 46);
}

export function buildCustomerDisplayV2Channel(device: {
  id?: string | null;
  code?: string | null;
}) {
  const identity = channelPart(device.id) || channelPart(device.code) || "default";
  return `pos-${identity}-display`.slice(0, 64);
}

export function resolveCustomerDisplayV2Phase(input: {
  nowMs: number;
  lastActivityAtMs: number;
  itemCount: number;
  paymentState?: CustomerDisplayV2PaymentState | null;
}): CustomerDisplayV2Phase {
  const paymentState = input.paymentState;
  if (paymentState?.phase === "paid") return "paid";
  if (paymentState?.phase === "qr") return "qr";
  if (paymentState?.phase === "cash") return "cash";
  if (input.itemCount > 0) return "cart";

  // An empty POS has no customer transaction to present. Keep the secondary
  // display on its stable idle brand immediately instead of rendering an empty
  // cart for up to five minutes and visually jumping away from the idle logo.
  return "idle";
}

export function readCustomerDisplayV2PaymentState(raw: string | null): CustomerDisplayV2PaymentState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as CustomerDisplayV2PaymentState;
    if (value.phase !== "cash" && value.phase !== "qr" && value.phase !== "paid") return null;
    if (!value.updated_at) return null;
    return value;
  } catch {
    return null;
  }
}

export const RECYCLING_DISPLAY_LEASE_MS = 20_000;
// Expire confirmed success locally even if the cashier has not yet sent idle.
export function expireCustomerDisplayPaidState(payload: CustomerDisplayV2Payload, now = Date.now()): CustomerDisplayV2Payload {
  if (payload.phase !== "paid") return payload;
  const stamp = Date.parse(payload.updated_at);
  if (Number.isFinite(stamp) && now - stamp < CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS) return payload;
  return { ...payload, phase: "idle", order_no: null, items: [], subtotal_amount: 0,
    discount_amount: 0, tax_amount: 0, total_amount: 0, cash_received: null,
    change_amount: null, payment_method: null, payment_qr_url: null };
}

export function isCustomerDisplayPayloadFresh(payload: CustomerDisplayV2Payload, now = Date.now()): boolean {
  if (!payload.transaction_kind) return true;
  const stamp = Date.parse(payload.updated_at);
  return Number.isFinite(stamp) && now - stamp <= RECYCLING_DISPLAY_LEASE_MS && stamp - now <= RECYCLING_DISPLAY_LEASE_MS;
}


// Wake hints carry no cart, payment data or credentials. The receiver still
// reads the authoritative state through its own authenticated device endpoint.
export const CUSTOMER_DISPLAY_WAKE_KEY = "pos_customer_display_v2_wake_v001";
export function signalCustomerDisplayUpdate(channel: unknown) {
  if (typeof window === "undefined" || typeof channel !== "string" || !channel) return;
  const message = JSON.stringify({ channel, nonce: Math.random(), at: Date.now() });
  try { window.localStorage.setItem(CUSTOMER_DISPLAY_WAKE_KEY, message); } catch { /* storage may be unavailable */ }
  try {
    const bus = new BroadcastChannel(CUSTOMER_DISPLAY_WAKE_KEY);
    bus.postMessage(message);
    bus.close();
  } catch { /* older WebView: storage event or polling fallback */ }
}
export function subscribeCustomerDisplayUpdates(onWake: (channel: string) => void) {
  let previous = "";
  const receive = (raw: unknown) => {
    if (typeof raw !== "string" || raw === previous) return;
    try {
      const message = JSON.parse(raw) as { channel?: unknown };
      if (typeof message.channel !== "string" || !message.channel) return;
      previous = raw;
      onWake(message.channel);
    } catch { /* malformed or unrelated notification */ }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === CUSTOMER_DISPLAY_WAKE_KEY) receive(event.newValue);
  };
  window.addEventListener("storage", onStorage);
  let bus: BroadcastChannel | null = null;
  try {
    bus = new BroadcastChannel(CUSTOMER_DISPLAY_WAKE_KEY);
    bus.onmessage = (event) => receive(event.data);
  } catch { /* polling remains available */ }
  return () => {
    window.removeEventListener("storage", onStorage);
    bus?.close();
  };
}

/** Read-only display snapshot from the currently visible, committed cashier bill.
 * No pricing mutation, payment request, receipt printing or entitlement grant. */
export type CoreDisplayBill={order_no:string;items:CustomerDisplayV2ItemPayload[];total_amount:number;discount_amount?:number;tax_total?:number};
export type CoreDisplayPricing={subtotal_amount:number;discount_amount:number;total_amount:number};
export type CoreDisplaySaleState={cart:CustomerDisplayV2ItemPayload[];orderNo:string|null;paymentOpen:boolean;pricing:CoreDisplayPricing;paymentState:CustomerDisplayV2PaymentState|null};
export function buildCoreDisplaySaleState(input:{
 cart:CustomerDisplayV2ItemPayload[];orderNo:string|null;pricing:CoreDisplayPricing;
 review:CoreDisplayBill|null;cash:CoreDisplayBill|null;transfer:CoreDisplayBill|null;
 receipt:(CoreDisplayBill&{payment_method:"cash"|"bank_transfer";cash_received:number;change_amount:number})|null;
 receiptSaved:boolean;tableUnavailable:boolean;cashReceived:number;qrUrl:string|null;nowIso:string;
}):CoreDisplaySaleState{
 const bill=input.receipt??input.cash??input.transfer??input.review;
 const cart=(bill?bill.items:input.tableUnavailable?[]:input.cart).filter(item=>Number.isFinite(item.quantity)&&item.quantity>0);
 const pricing=bill?{subtotal_amount:Number(cart.reduce((sum,item)=>sum+item.quantity*item.price,0).toFixed(2)),discount_amount:Number(bill.discount_amount??0),total_amount:bill.total_amount}:input.tableUnavailable?{subtotal_amount:0,discount_amount:0,total_amount:0}:input.pricing;
 const orderNo=bill?.order_no??(input.tableUnavailable?null:input.orderNo);
 let paymentState:CustomerDisplayV2PaymentState|null=null;
 if(input.receipt&&input.receiptSaved){
  paymentState={phase:"paid",order_no:input.receipt.order_no,total_amount:input.receipt.total_amount,cash_received:input.receipt.payment_method==="cash"?input.receipt.cash_received:null,change_amount:input.receipt.payment_method==="cash"?input.receipt.change_amount:null,payment_method:input.receipt.payment_method,payment_qr_url:null,updated_at:input.nowIso};
 }else if(!input.receipt&&input.cash){
  paymentState={phase:"cash",order_no:input.cash.order_no,total_amount:input.cash.total_amount,cash_received:input.cashReceived,change_amount:Math.max(0,Number((input.cashReceived-input.cash.total_amount).toFixed(2))),payment_method:"cash",payment_qr_url:null,updated_at:input.nowIso};
 }else if(!input.receipt&&input.transfer){
  paymentState={phase:"qr",order_no:input.transfer.order_no,total_amount:input.transfer.total_amount,cash_received:null,change_amount:null,payment_method:"bank_transfer",payment_qr_url:input.qrUrl,updated_at:input.nowIso};
 }
 return {cart,orderNo,paymentOpen:!!paymentState,pricing,paymentState};
}
