// Exact owner-approved pilot inventory and device identities. These are identifiers,
// not secrets or authorization tokens. Never accept a scope from a request body.
export const POS118_INGREDIENT_SCOPE = {
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_id: "03af6b52-18e3-4a55-a480-8d10ba51d354",
  device_code: "POS-118",
} as const;

export const POS118_NOODLE_IDS = [
  "e14a2fee-37ca-465f-82c7-686ec7b362c6",
  "f17d5446-abdf-4ad2-a64e-c02c4df7acc2",
  "59072ed3-c403-4dc2-918c-c9731633945e",
  "350d37d3-f17b-452d-965a-d6503901bcec",
  "544ada52-15fb-492d-8ff2-2bd74fda6443",
  "a9611df7-dd38-45e0-a763-9ee9d1ab328b",
  "2bb05d57-628a-4bb7-9e9e-69872dcef69a",
] as const;

// Explicit verified eight noodle dishes; no soup-only dishes or wildcard names.
export const POS118_NOODLE_PRODUCT_IDS = [
  "3e1cb8af-4106-4922-8566-0f2f7637a35e",
  "137ea7f3-88e6-48a2-a327-4e9187db3ac8",
  "f5635f3d-4a64-41c8-9f9b-b7198eaa6976",
  "44932e7d-5c5e-44d2-a8d2-c610539b042f",
  "4a0df799-ce20-4b6d-87d2-733545b574c2",
  "8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84",
  "dc9da1b2-f2f3-43a1-b210-579cd5d8862f",
  "4a938dae-8866-44ae-8fcb-e58a41ee353e",
] as const;
const noodleIds = new Set<string>(POS118_NOODLE_IDS);
const productIds = new Set<string>(POS118_NOODLE_PRODUCT_IDS);

type TrustedSessionScope = {
  tenant_id?: string | null;
  branch_id?: string | null;
  user_id?: string | null;
  role?: string | null;
  status?: string | null;
  device_id?: string | null;
  device_code?: string | null;
  shift_id?: string | null;
};

function isPilotBranch(scope: TrustedSessionScope) {
  return scope.tenant_id === POS118_INGREDIENT_SCOPE.tenant_id &&
    scope.branch_id === POS118_INGREDIENT_SCOPE.branch_id &&
    scope.status === "active" && Boolean(scope.user_id);
}

// Admin may configure the scoped branch from its authorized manager session.
// POS itself is gated separately by the exact registered terminal.
export function pos118RateAdminAllowed(scope: TrustedSessionScope, enabled: string | undefined) {
  return enabled === "true" && isPilotBranch(scope) && (scope.role === "owner" || scope.role === "manager");
}

export function pos118IngredientQuoteAllowed(scope: TrustedSessionScope, enabled: string | undefined) {
  return enabled === "true" && isPilotBranch(scope) && Boolean(scope.shift_id) &&
    scope.device_id === POS118_INGREDIENT_SCOPE.device_id &&
    scope.device_code === POS118_INGREDIENT_SCOPE.device_code &&
    (scope.role === "owner" || scope.role === "manager" || scope.role === "staff");
}

export function isPos118NoodleId(value: unknown): value is string {
  return typeof value === "string" && noodleIds.has(value);
}

export function isPos118NoodleProductId(value: unknown): value is string {
  return typeof value === "string" && productIds.has(value);
}

// Exact numeric(12,2) selling-price bound in satang. Blank is unset; explicit
// 0 is an authorized free extra. Reject exponent notation or partial amounts.
export const MAX_SATANG = 999999999999;
export function parseIngredientRateBaht(raw: unknown): number | null {
  if (typeof raw !== "string") throw new Error("INVALID_RATE");
  const value = raw.trim();
  if (!value) return null;
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error("INVALID_RATE");
  const satang = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(satang) || satang > MAX_SATANG) throw new Error("INVALID_RATE");
  return satang;
}

function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("INVALID_REQUEST");
  return raw as Record<string, unknown>;
}

function exactKeys(raw: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(raw);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) throw new Error("INVALID_REQUEST");
}

export function parsePos118RateEdit(raw: unknown) {
  const body = record(raw);
  exactKeys(body, ["ingredientId", "priceBaht", "expectedRevision"]);
  if (!isPos118NoodleId(body.ingredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
  if (typeof body.expectedRevision !== "number" || !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 0 || body.expectedRevision >= 2147483647) throw new Error("INVALID_REVISION");
  return {
    ingredientId: body.ingredientId,
    rateSatang: parseIngredientRateBaht(body.priceBaht),
    expectedRevision: body.expectedRevision,
  };
}

export function parsePos118PortionQuote(raw: unknown) {
  const body = record(raw);
  exactKeys(body, ["productId", "priceKind", "itemQuantity", "primaryIngredientId", "selections", "claimedUnitPriceSatang"]);
  if (!isPos118NoodleProductId(body.productId)) throw new Error("PRODUCT_NOT_ALLOWED");
  if (body.priceKind !== "regular" && body.priceKind !== "special") throw new Error("INVALID_PRICE_KIND");
  if (typeof body.itemQuantity !== "number" || !Number.isSafeInteger(body.itemQuantity) ||
    body.itemQuantity < 1 || body.itemQuantity > 999999999) throw new Error("INVALID_QUANTITY");
  if (!isPos118NoodleId(body.primaryIngredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
  if (!Array.isArray(body.selections) || body.selections.length < 1 || body.selections.length > POS118_NOODLE_IDS.length) {
    throw new Error("INVALID_SELECTIONS");
  }
  const selections = body.selections.map(rawSelection => {
    const selection = record(rawSelection);
    exactKeys(selection, ["ingredientId", "portions"]);
    if (!isPos118NoodleId(selection.ingredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
    if (typeof selection.portions !== "number" || !Number.isSafeInteger(selection.portions) ||
      selection.portions < 1 || selection.portions > 999999999) throw new Error("INVALID_QUANTITY");
    return { ingredientId: selection.ingredientId, portions: selection.portions };
  });
  if (typeof body.claimedUnitPriceSatang !== "number" || !Number.isSafeInteger(body.claimedUnitPriceSatang) ||
    body.claimedUnitPriceSatang < 0 || body.claimedUnitPriceSatang > MAX_SATANG) throw new Error("INVALID_PRICE");
  return {
    productId: body.productId,
    priceKind: body.priceKind,
    itemQuantity: body.itemQuantity,
    primaryIngredientId: body.primaryIngredientId,
    selections,
    claimedUnitPriceSatang: body.claimedUnitPriceSatang,
  } as const;
}

export type Pos118IngredientRateRow = {
  ingredientId: string;
  name: string;
  rateSatang: number | null;
  revision: number;
};

// Stage 4: strict order wire contract. This is intentionally not registered as
// an HTTP mutation until checkout, payment, void and QR integration are tested.
const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const portionRequestId = /^pos118-portions-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function requireUuid(value: unknown): string {
  if (typeof value !== "string" || !canonicalUuid.test(value)) throw new Error("INVALID_ID");
  return value;
}
function boundedInteger(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("INVALID_NUMBER");
  }
  return value;
}
export function pos118AtomicOrderAllowed(
  scope: TrustedSessionScope, atomicEnabled: string | undefined, quoteEnabled: string | undefined
) {
  return atomicEnabled === "true" && pos118IngredientQuoteAllowed(scope, quoteEnabled);
}
export type Pos118RetainedOrderLine = {
  lineId: string; productId: string; quantity: number; claimedUnitPriceSatang: number; retain: true;
};
export type Pos118NewOrderLine = {
  lineId: string; productId: string; quantity: number; claimedUnitPriceSatang: number;
  priceKind: "regular" | "special"; primaryIngredientId: string | null;
  selections: Array<{ ingredientId: string; portions: number }>; note: string | null;
};
export type Pos118PortionOrderLine = Pos118RetainedOrderLine | Pos118NewOrderLine;
export type Pos118PortionOrderRequest = {
  tableId: string; orderId: string | null; expectedRevision: number; requestId: string;
  items: Pos118PortionOrderLine[]; subtotalSatang: number; discountSatang: number; claimedGrandTotalSatang: number;
};
export function parsePos118PortionOrderRequest(raw: unknown, requestId: unknown): Pos118PortionOrderRequest {
  const body = record(raw);
  exactKeys(body, ["tableId", "orderId", "expectedRevision", "items", "discountSatang", "claimedGrandTotalSatang"]);
  if (typeof requestId !== "string" || !portionRequestId.test(requestId)) throw new Error("INVALID_REQUEST_ID");
  const tableId = requireUuid(body.tableId);
  const orderId = body.orderId === null ? null : requireUuid(body.orderId);
  const expectedRevision = boundedInteger(body.expectedRevision, 0, 2147483646);
  if ((orderId === null) !== (expectedRevision === 0)) throw new Error("INVALID_REVISION");
  if (!Array.isArray(body.items) || body.items.length > 100 || (orderId === null && body.items.length === 0)) {
    throw new Error("INVALID_ITEMS");
  }
  const seen = new Set<string>();
  let subtotalSatang = 0;
  const items = body.items.map((rawLine): Pos118PortionOrderLine => {
    const line = record(rawLine);
    const lineId = requireUuid(line.lineId);
    if (seen.has(lineId)) throw new Error("DUPLICATE_LINE");
    seen.add(lineId);
    const productId = requireUuid(line.productId);
    const quantity = boundedInteger(line.quantity, 1, 999);
    const claimedUnitPriceSatang = boundedInteger(line.claimedUnitPriceSatang, 0, MAX_SATANG);
    subtotalSatang += quantity * claimedUnitPriceSatang;
    if (!Number.isSafeInteger(subtotalSatang) || subtotalSatang > MAX_SATANG) throw new Error("SUBTOTAL_OUT_OF_RANGE");
    const base = { lineId, productId, quantity, claimedUnitPriceSatang };
    if (Object.hasOwn(line,"retain")) {
      exactKeys(line, ["lineId", "productId", "quantity", "claimedUnitPriceSatang", "retain"]);
      if (orderId === null || line.retain !== true) throw new Error("INVALID_RETAINED_LINE");
      return {...base, retain: true};
    }
    exactKeys(line, ["lineId", "productId", "quantity", "claimedUnitPriceSatang", "priceKind", "primaryIngredientId", "selections", "note"]);
    if (line.priceKind !== "regular" && line.priceKind !== "special") throw new Error("INVALID_PRICE_KIND");
    const note = line.note;
    if (note !== null && (typeof note !== "string" || Array.from(note.trim()).length > 140)) throw new Error("INVALID_NOTE");
    if (!isPos118NoodleProductId(productId)) {
      if (line.primaryIngredientId !== null || !Array.isArray(line.selections) || line.selections.length !== 0) {
        throw new Error("UNEXPECTED_SELECTION");
      }
      return {...base, priceKind:line.priceKind, primaryIngredientId:null, selections:[], note};
    }
    const quote = parsePos118PortionQuote({
      productId, priceKind:line.priceKind, itemQuantity:quantity, primaryIngredientId:line.primaryIngredientId,
      selections:line.selections, claimedUnitPriceSatang,
    });
    const ids = new Set(quote.selections.map(selection => selection.ingredientId));
    if (ids.size !== quote.selections.length || !ids.has(quote.primaryIngredientId)) throw new Error("INVALID_SELECTION");
    return {...base, priceKind:quote.priceKind, primaryIngredientId:quote.primaryIngredientId,
      selections:quote.selections, note};
  });
  const discountSatang = boundedInteger(body.discountSatang, 0, subtotalSatang);
  const claimedGrandTotalSatang = boundedInteger(body.claimedGrandTotalSatang, 0, MAX_SATANG);
  return { tableId, orderId, expectedRevision, requestId, items, subtotalSatang, discountSatang, claimedGrandTotalSatang };
}

type Pos118ServerTaxBreakdown = { tax_total: number; grand_total: number; lines: Array<{ amount: number }> };
function toSignedSatang(value: number): number {
  if (!Number.isFinite(value)) throw new Error("INVALID_TAX_TOTAL");
  const satang = Math.round(value*100);
  if (!Number.isSafeInteger(satang) || Math.abs(satang) > MAX_SATANG ||
      Math.abs(value-satang/100)>0.000001) throw new Error("INVALID_TAX_TOTAL");
  return satang;
}
type AtomicScope = TrustedSessionScope & { id?: string | null };
type AtomicFlags = { atomicEnabled:string | undefined; quoteEnabled:string | undefined };

// Recovery is limited to the exact authenticated and already recorded
// request. It must precede any current price, tax, table or queue checks.
export function buildPos118RecoveryRpcArgs(scope:AtomicScope, request:Pos118PortionOrderRequest, flags:AtomicFlags) {
  if (!pos118AtomicOrderAllowed(scope,flags.atomicEnabled,flags.quoteEnabled)) throw new Error("PORTION_SCOPE_FORBIDDEN");
  return {
    p_tenant_id: POS118_INGREDIENT_SCOPE.tenant_id, p_branch_id: POS118_INGREDIENT_SCOPE.branch_id,
    p_session_id: requireUuid(scope.id), p_actor: requireUuid(scope.user_id), p_shift_id: requireUuid(scope.shift_id),
    p_table_id: request.tableId, p_order_id: request.orderId, p_expected_revision: request.expectedRevision,
    p_request_id: request.requestId, p_items: request.items,
    p_subtotal: request.subtotalSatang/100, p_discount:request.discountSatang/100,
    p_grand_total:request.claimedGrandTotalSatang/100,
  };
}

// Caller MUST pass server-calculated tax data. The database revalidates
// each selected price and both subtotal and totals in the same transaction.
export function buildPos118AtomicOrderRpcArgs(
  scope: AtomicScope, request: Pos118PortionOrderRequest, tax: Pos118ServerTaxBreakdown, flags:AtomicFlags
) {
  const recovery = buildPos118RecoveryRpcArgs(scope, request, flags);
  const taxSatang = toSignedSatang(tax.tax_total);
  const grandTotalSatang = toSignedSatang(tax.grand_total);
  if (tax.lines.length > 24 || tax.lines.reduce((sum,line)=>sum+toSignedSatang(line.amount),0) !== taxSatang ||
      grandTotalSatang !== Math.max(0, request.subtotalSatang-request.discountSatang+taxSatang) ||
      grandTotalSatang !== request.claimedGrandTotalSatang) throw new Error("PORTION_TOTAL_CHANGED");
  return {...recovery, p_tax_total:taxSatang/100, p_tax_lines:tax.lines};
}

export function parsePos118AtomicReceipt(raw:unknown, request:Pos118PortionOrderRequest) {
  const receipt=record(raw);
  const id=requireUuid(receipt.orderId);
  const tableId=requireUuid(receipt.tableId);
  if (request.orderId!==null && id!==request.orderId) throw new Error("PORTION_RECEIPT_MISMATCH");
  if (tableId!==request.tableId || receipt.revision!==request.expectedRevision+1 ||
    receipt.status!=="queued" || typeof receipt.duplicateRequest!=="boolean" ||
    typeof receipt.orderNo!=="string" || !receipt.orderNo.trim() || receipt.orderNo.length>200 ||
    typeof receipt.createdAt!=="string" || !Number.isFinite(Date.parse(receipt.createdAt)) ||
    typeof receipt.totalAmount!=="number" || typeof receipt.subtotal!=="number" ||
    typeof receipt.discountAmount!=="number" || typeof receipt.taxTotal!=="number" ||
    !Array.isArray(receipt.taxLines) || receipt.taxLines.length>24) throw new Error("PORTION_RECEIPT_MISMATCH");
  const subtotal=toSignedSatang(receipt.subtotal), discount=toSignedSatang(receipt.discountAmount);
  const tax=toSignedSatang(receipt.taxTotal), total=toSignedSatang(receipt.totalAmount);
  if (subtotal!==request.subtotalSatang || discount!==request.discountSatang ||
    total!==request.claimedGrandTotalSatang || total!==Math.max(0,subtotal-discount+tax) ||
    receipt.taxLines.reduce((sum:number,line:unknown) => {
      const amount=record(line).amount;
      if(typeof amount!=="number") throw new Error("PORTION_RECEIPT_MISMATCH");
      return sum+toSignedSatang(amount);
    },0)!==tax) throw new Error("PORTION_RECEIPT_MISMATCH");
  return {id,order_no:receipt.orderNo,status:receipt.status,created_at:receipt.createdAt,table_id:tableId,
    subtotal:receipt.subtotal,discount_amount:receipt.discountAmount,tax_total:receipt.taxTotal,tax_lines:receipt.taxLines,
    total_amount:receipt.totalAmount,portion_revision:receipt.revision,duplicate_request:receipt.duplicateRequest};
}

export function mapPos118AtomicOrderError(message:string) {
  const code=message.split(":")[0].trim();
  if (code==="PORTION_SCOPE_FORBIDDEN") return {code:"ingredient_order_forbidden",status:403,message:"Active authorized POS-118 session required."};
  if (code==="PORTION_RATE_UNSET") return {code:"ingredient_extra_rate_unset",status:409,message:"Manager must configure the extra portion price."};
  if (["PORTION_PRICE_MISMATCH","PORTION_SUBTOTAL_MISMATCH","PORTION_TOTAL_CHANGED","PORTION_BASE_PRICE_UNAVAILABLE"].includes(code))
    return {code:"ingredient_price_changed",status:409,message:"Price or tax changed. Reload the selection; do not create a duplicate request."};
  if (["INSUFFICIENT_STOCK","DINING_STOCK_UNAVAILABLE"].includes(code))
    return {code:"ingredient_stock_unavailable",status:409,message:"Selected ingredient stock is insufficient."};
  if (["PORTION_TABLE_UNAVAILABLE","TABLE_BILL_NOT_OPEN","TABLE_BILL_ORDER_CONFLICT","PORTION_EXISTING_BILL_RELOAD",
    "PORTION_ORDER_NOT_QUEUED","PORTION_ORDER_NOT_FOUND","PORTION_LEGACY_BILL_NOT_ENROLLED","PORTION_ORDER_REVISION_CONFLICT",
    "PORTION_RETAINED_LINE_CHANGED","PORTION_RETAINED_LINE_NOT_FOUND","PORTION_REQUEST_CONFLICT","PORTION_STOCK_LEDGER_CONFLICT",
    "PORTION_RECIPE_CHANGED","PORTION_PRODUCT_UNAVAILABLE","PORTION_ORDER_REQUIRES_SCOPED_WRITE"].includes(code))
    return {code:"ingredient_order_conflict",status:409,message:"Bill or catalog changed. Reload the bill before continuing."};
  if (["PORTION_INVALID_REQUEST","PORTION_INVALID_LINE","PORTION_INVALID_SELECTION","PORTION_INVALID_TAX",
    "PORTION_DUPLICATE_LINE","PORTION_PRICE_OUT_OF_RANGE","PORTION_NOTES_TOO_LONG","PORTION_PRODUCT_NOT_ALLOWED"].includes(code))
    return {code:"invalid_ingredient_order",status:422,message:"Invalid ingredient order request."};
  return {code:"ingredient_order_unavailable",status:503,message:"Order result is uncertain. Recover or retry only with the same request ID."};
}

// Lifecycle candidate: only cash and authorized queued cancellation. A
// terminal operation must have a stable order/revision key; never regenerate
// it after an uncertain response. Treat malformed enrollment as a conflict.
export function pos118TerminalRevision(metadata:unknown):number|null {
  if (metadata===null || metadata===undefined) return null;
  const value=record(metadata);
  if (!Object.hasOwn(value,"pos118_portion_revision")) return null;
  return boundedInteger(value.pos118_portion_revision,1,2147483647);
}
export function pos118TerminalKey(orderId:unknown,revision:unknown) {
  return "pos118-close-"+requireUuid(orderId)+"-"+boundedInteger(revision,1,2147483647);
}
function unsignedMoneySatang(value:unknown) {
  if(typeof value!=="number") throw new Error("PORTION_TERMINAL_INVALID");
  const satang=toSignedSatang(value);
  if(satang<0) throw new Error("PORTION_TERMINAL_INVALID");
  return satang;
}
type TerminalInput={
  orderId:unknown; revision:unknown; requestId:unknown; total:unknown;
} & ({action:"cash";cash:unknown}|{action:"cancel";approvalId:unknown;reason:unknown});
export function buildPos118TerminalRpcArgs(scope:AtomicScope,enrolledRevision:number,input:TerminalInput,enabled:string|undefined) {
  if(!pos118IngredientQuoteAllowed(scope,enabled))throw new Error("PORTION_SCOPE_FORBIDDEN");
  const orderId=requireUuid(input.orderId),revision=boundedInteger(input.revision,1,2147483647);
  const requestId=pos118TerminalKey(orderId,revision);
  if(input.requestId!==requestId||revision!==enrolledRevision)throw new Error("PORTION_TERMINAL_CONFLICT");
  const total=unsignedMoneySatang(input.total);
  const cash=input.action==="cash"?unsignedMoneySatang(input.cash):null;
  if(cash!==null&&(total<=0||cash<total))throw new Error("PORTION_TERMINAL_INVALID");
  const reason=input.action==="cancel"?input.reason:null;
  if(input.action==="cancel"&&(typeof reason!=="string"||!reason.trim()||Array.from(reason).length>200))
    throw new Error("PORTION_TERMINAL_INVALID");
  return {p_tenant_id:POS118_INGREDIENT_SCOPE.tenant_id,p_branch_id:POS118_INGREDIENT_SCOPE.branch_id,
    p_session_id:requireUuid(scope.id),p_actor:requireUuid(scope.user_id),p_shift_id:requireUuid(scope.shift_id),
    p_order_id:orderId,p_revision:revision,p_request_id:requestId,p_action:input.action,
    p_total_satang:total,p_cash_satang:cash,p_approval_id:input.action==="cancel"?requireUuid(input.approvalId):null,
    p_reason:reason as string|null};
}
export function parsePos118CashReceipt(raw:unknown,args:ReturnType<typeof buildPos118TerminalRpcArgs>,tableId:string|null) {
  const receipt=record(raw);
  if(receipt.id!==args.p_order_id||receipt.status!=="completed"||receipt.order_status!=="completed"||
     receipt.table_id!==tableId||!tableId||receipt.table_cleanup_ok!==true||
     receipt.payment_group_id!==args.p_request_id||unsignedMoneySatang(receipt.total_paid)!==args.p_total_satang||
     typeof receipt.duplicate_request!=="boolean")throw new Error("PORTION_TERMINAL_RESULT_INVALID");
  return {payment_group_id:args.p_request_id,total_paid:args.p_total_satang/100,status:"completed",duplicate_request:receipt.duplicate_request};
}
export function mapPos118TerminalError(message:string) {
  const code=message.split(":")[0].trim();
  if(code==="PORTION_SCOPE_FORBIDDEN")return {code:"ingredient_terminal_forbidden",status:403,message:"Active authorized POS-118 session required."};
  if(code==="CANCELLATION_APPROVAL_INVALID")return {code:"cancellation_approval_invalid",status:403,message:"Targeted PIN approval required."};
  if(["PORTION_TERMINAL_CONFLICT","PORTION_ORDER_REVISION_CONFLICT","PORTION_STOCK_LEDGER_CONFLICT","TABLE_BILL_NOT_OPEN",
     "PORTION_ORDER_NOT_QUEUED","PORTION_LEGACY_BILL_NOT_ENROLLED","PORTION_TABLE_UNAVAILABLE"].includes(code))
    return {code:"ingredient_terminal_conflict",status:409,message:"Bill changed. Reconcile the original request before continuing."};
  if(["PORTION_TERMINAL_INVALID","INVALID_ID","INVALID_NUMBER","INVALID_TAX_TOTAL","INVALID_REQUEST"].includes(code))
    return {code:"ingredient_terminal_invalid",status:422,message:"Invalid ingredient bill settlement."};
  return {code:"ingredient_terminal_unavailable",status:503,message:"Outcome uncertain. Recover only with the original request."};
}
