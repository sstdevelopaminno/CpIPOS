import "server-only";
import { quotePos118QrPortionBasket,type Pos118QrPortionItem } from "@/lib/server/pos118-qr-portions";
import { isPos118RestaurantBranch } from "@/lib/pos/pos118-restaurant-presentation";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import type {PosSessionRow} from "@/lib/pos-session-guard";
import type { AuthContext } from "@/lib/auth-context";
import { readRequiredEnv } from "@/lib/env";
import { isRestaurantQrKitchenHardeningEnabled } from "@/lib/restaurant-qr-profile";
import { loadRestaurantQrKitchenFlagsForScope } from "@/lib/services/restaurant-qr-kitchen-profile-service";
import { invalidatePosBranchRuntimeCaches } from "@/lib/pos-cache-invalidation";
import { mergeCategoryNames } from "@/lib/pos/category-normalization";
import { isProductRecommended } from "@/lib/pos/product-metadata";
import { dispatchOrderToKitchen, queueMissingKitchenPrintJobsForOrder } from "@/lib/services/kitchen-routing-service";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

const ACTIVE_TABLE_STATUSES = ["open", "ordering", "pending_payment"];
const DEFAULT_QR_TTL_HOURS = 18;
const TABLE_QR_RECENT_DUPLICATE_WINDOW_MS = 15_000;

type QrSessionRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  table_id: string;
  table_session_id: string;
  status: "active" | "revoked" | "expired";
  expires_at: string;
  created_by: string;
};

type QrContext = QrSessionRow & {
  table_code: string;
  table_name: string | null;
  branch_name: string;
  branch_code: string | null;
  tenant_code: string | null;
  store_name: string;
  table_status: string;
  table_session_status: string;
  table_session_order_id: string | null;
  table_session_updated_at: string | null;
};

type SubmitQrOrderRow = {
  submission_id: string;
  order_id: string | null;
  order_no: string | null;
  table_id: string;
  table_session_id: string;
  subtotal: number;
  tax_total: number;
  grand_total: number;
  duplicate_request: boolean;
  review_status?: "pending_pos_review" | "kitchen_confirming" | "accepted" | "partially_accepted" | "rejected" | null;
  kitchen_pending_review?: boolean;
};

type TableQrServiceRequestType = "call_staff" | "request_checkout";
type TableQrOrderItemInput = { product_id: string; quantity: number; note?: string | null };

type TableQrCustomerIngredientOption = {
  ingredient_id: string;
  name: string;
};

type TableQrMenuProduct = {
  id: string;
  name: string;
  category: string;
  price: number;
  is_recommended: boolean;
  customer_ingredient_selection_enabled: boolean;
  customer_ingredient_options: TableQrCustomerIngredientOption[];
};

type SubmittedOrderSummary = {
  item_count: number;
  total_amount: number;
  items: Array<{
    product_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    status: "active" | "cancelled";
    cancelled_quantity?: number | null;
  }>;
};

type SubmittedOrderItemRow = {
  product_id: string | null;
  quantity: number | null;
  unit_price: number | null;
  line_total: number | null;
  metadata?: Record<string, unknown> | null;
  products: { name?: string | null } | null;
};

type TableQrProductRow = {
  id: string;
  name: string;
  price: number;
  is_active?: boolean;
};

type TableQrRecipeChoiceRow = {
  product_id: string;
  ingredient_id: string;
  ingredients: { name?: string | null } | Array<{ name?: string | null }> | null;
};

type TableQrMenuCacheEntry = {
  expiresAt: number;
  products: TableQrMenuProduct[];
};

const TABLE_QR_MENU_CACHE_TTL_MS = 60_000;
const tableQrMenuCache = new Map<string, TableQrMenuCacheEntry>();

function readTableQrMenuCache(tenantId: string, branchId: string): TableQrMenuProduct[] | null {
  const key = `${tenantId}:${branchId}`;
  const entry = tableQrMenuCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tableQrMenuCache.delete(key);
    return null;
  }
  return entry.products;
}

function writeTableQrMenuCache(tenantId: string, branchId: string, products: TableQrMenuProduct[]) {
  tableQrMenuCache.set(`${tenantId}:${branchId}`, {
    expiresAt: Date.now() + TABLE_QR_MENU_CACHE_TTL_MS,
    products
  });
}

function signingSecret(): string {
  return readRequiredEnv("TABLE_QR_SIGNING_SECRET", "table_qr_signing_secret_missing");
}

function signatureFor(sessionId: string, secret = signingSecret()): string {
  return createHmac("sha256", secret).update(`table-order:${sessionId}`).digest("base64url");
}

export function buildTableQrToken(sessionId: string): string {
  return `${sessionId}.${signatureFor(sessionId)}`;
}

export function parseAndVerifyTableQrToken(token: string): string | null {
  const [sessionId, signature, extra] = token.split(".");
  if (!sessionId || !signature || extra) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
  const expected = signatureFor(sessionId);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return null;
  return timingSafeEqual(actualBuffer, expectedBuffer) ? sessionId : null;
}

export async function issueTableQrSession(args: {
  auth: AuthContext;
  tableId: string;
  requestOrigin: string;
}) {
  const { auth, tableId, requestOrigin } = args;
  if (!auth.tenantId || !auth.branchId) throw new Error("missing_scope");
  const secret = signingSecret();
  const supabase = getSupabaseServiceClient();

  const [{ data: table, error: tableError }, { data: tableSession, error: sessionError }] = await Promise.all([
    supabase
      .from("dining_tables")
      .select("id,table_code,table_name,status,is_active")
      .eq("tenant_id", auth.tenantId)
      .eq("branch_id", auth.branchId)
      .eq("id", tableId)
      .maybeSingle<{ id: string; table_code: string; table_name: string | null; status: string; is_active: boolean }>(),
    supabase
      .from("table_bill_sessions")
      .select("id,tenant_id,branch_id,table_id,status,opened_by")
      .eq("tenant_id", auth.tenantId)
      .eq("branch_id", auth.branchId)
      .eq("table_id", tableId)
      .in("status", ACTIVE_TABLE_STATUSES)
      .order("opened_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; tenant_id: string; branch_id: string; table_id: string; status: string; opened_by: string }>()
  ]);

  if (tableError) throw new Error(tableError.message);
  if (sessionError) throw new Error(sessionError.message);
  if (!table || !table.is_active || !["occupied", "ordering", "pending_payment"].includes(table.status)) {
    throw new Error("table_not_open");
  }
  if (!tableSession) throw new Error("table_session_not_open");

  const expiresAt = new Date(Date.now() + DEFAULT_QR_TTL_HOURS * 60 * 60 * 1000).toISOString();
  const { data: existing } = await supabase
    .from("table_qr_sessions")
    .select("id,tenant_id,branch_id,table_id,table_session_id,status,expires_at,created_by")
    .eq("tenant_id", auth.tenantId)
    .eq("branch_id", auth.branchId)
    .eq("table_session_id", tableSession.id)
    .eq("status", "active")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle<QrSessionRow>();

  let qrSession = existing;
  if (!qrSession) {
    await supabase
      .from("table_qr_sessions")
      .update({ status: "expired" })
      .eq("tenant_id", auth.tenantId)
      .eq("branch_id", auth.branchId)
      .eq("table_session_id", tableSession.id)
      .eq("status", "active");

    const { data: created, error: createError } = await supabase
      .from("table_qr_sessions")
      .insert({
        tenant_id: auth.tenantId,
        branch_id: auth.branchId,
        table_id: tableId,
        table_session_id: tableSession.id,
        status: "active",
        expires_at: expiresAt,
        created_by: auth.userId
      })
      .select("id,tenant_id,branch_id,table_id,table_session_id,status,expires_at,created_by")
      .single<QrSessionRow>();
    if (createError) throw new Error(createError.message);
    qrSession = created;
  }

  const token = `${qrSession.id}.${signatureFor(qrSession.id, secret)}`;
  const orderUrl = `${requestOrigin.replace(/\/$/, "")}/table-order/${encodeURIComponent(token)}`;
  const qrDataUrl = await QRCode.toDataURL(orderUrl, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 420,
    color: { dark: "#000000", light: "#ffffff" }
  });

  return {
    qr_session_id: qrSession.id,
    table_session_id: tableSession.id,
    table_id: table.id,
    table_code: table.table_code,
    table_name: table.table_name,
    order_url: orderUrl,
    qr_data_url: qrDataUrl,
    expires_at: qrSession.expires_at
  };
}

export async function resolveTableQrContext(token: string): Promise<QrContext> {
  const qrSessionId = parseAndVerifyTableQrToken(token);
  if (!qrSessionId) throw new Error("invalid_qr_token");
  const supabase = getSupabaseServiceClient();
  const { data: qr, error: qrError } = await supabase
    .from("table_qr_sessions")
    .select("id,tenant_id,branch_id,table_id,table_session_id,status,expires_at,created_by")
    .eq("id", qrSessionId)
    .maybeSingle<QrSessionRow>();
  if (qrError) throw new Error(qrError.message);
  if (!qr || qr.status !== "active" || new Date(qr.expires_at).getTime() <= Date.now()) {
    throw new Error("qr_session_expired");
  }

  const [{ data: tableSession }, { data: table }, { data: branch }, store] = await Promise.all([
    supabase
      .from("table_bill_sessions")
      .select("id,status,closed_at,order_id,updated_at")
      .eq("id", qr.table_session_id)
      .eq("tenant_id", qr.tenant_id)
      .eq("branch_id", qr.branch_id)
      .eq("table_id", qr.table_id)
      .maybeSingle<{ id: string; status: string; closed_at: string | null; order_id: string | null; updated_at: string | null }>(),
    supabase
      .from("dining_tables")
      .select("id,table_code,table_name,status,is_active")
      .eq("id", qr.table_id)
      .eq("tenant_id", qr.tenant_id)
      .eq("branch_id", qr.branch_id)
      .maybeSingle<{ id: string; table_code: string; table_name: string | null; status: string; is_active: boolean }>(),
    supabase
      .from("branches")
      .select("code,name")
      .eq("id", qr.branch_id)
      .eq("tenant_id", qr.tenant_id)
      .maybeSingle<{ code: string | null; name: string | null }>(),
    loadReceiptStoreProfile(qr.tenant_id)
  ]);

  if (!tableSession || !ACTIVE_TABLE_STATUSES.includes(tableSession.status) || tableSession.closed_at) {
    throw new Error("table_session_closed");
  }
  if (!table || !table.is_active || !["occupied", "ordering", "pending_payment"].includes(table.status)) {
    throw new Error("table_not_available");
  }

  return {
    ...qr,
    table_code: table.table_code,
    table_name: table.table_name,
    branch_name: branch?.name?.trim() || "Branch",
    branch_code: branch?.code?.trim() || null,
    tenant_code: null,
    store_name: store?.display_name?.trim() || store?.name?.trim() || "CpIPOS",
    table_status: table.status,
    table_session_status: tableSession.status,
    table_session_order_id: tableSession.order_id,
    table_session_updated_at: tableSession.updated_at
  };
}

function canAcceptTableQrOrder(context: QrContext) {
  return context.table_session_status !== "pending_payment" && context.table_status !== "pending_payment";
}

function ensureTableQrOrderAcceptable(context: QrContext) {
  if (!canAcceptTableQrOrder(context)) throw new Error("table_order_not_available_pending_payment");
}

async function loadSubmittedOrderSummary(context: QrContext, supabase = getSupabaseServiceClient()): Promise<SubmittedOrderSummary> {
  const orderId = context.table_session_order_id;
  if (!orderId) return { item_count: 0, total_amount: 0, items: [] };

  const [{ data: orderRow, error: orderError }, { data: itemRows, error: itemError }] = await Promise.all([
    supabase
      .from("orders")
      .select("id,total_amount,grand_total")
      .eq("tenant_id", context.tenant_id)
      .eq("branch_id", context.branch_id)
      .eq("id", orderId)
      .maybeSingle<{ id: string; total_amount: number | null; grand_total: number | null }>(),
    supabase
      .from("order_items")
      .select("product_id,quantity,unit_price,line_total,metadata,products(name)")
      .eq("tenant_id", context.tenant_id)
      .eq("branch_id", context.branch_id)
      .eq("order_id", orderId)
      .limit(80)
  ]);

  if (orderError) throw new Error(orderError.message);
  if (itemError) throw new Error(itemError.message);

  const itemMap = new Map<string, { product_id: string; name: string; quantity: number; unit_price: number; line_total: number; status: "active" | "cancelled"; cancelled_quantity?: number | null }>();
  for (const row of ((itemRows ?? []) as SubmittedOrderItemRow[])) {
    const productId = String(row.product_id ?? "").trim();
    if (!productId) continue;
    const unitPrice = Math.max(0, Number(row.unit_price ?? 0));
    const isCancelled = String(row.metadata?.bill_line_state ?? "").toLowerCase() === "cancelled";
    const status = isCancelled ? "cancelled" : "active";
    const key = `${productId}:${unitPrice}:${status}`;
    const current = itemMap.get(key);
    const quantity = isCancelled
      ? Math.max(0, Number(row.metadata?.cancelled_quantity ?? row.quantity ?? 0))
      : Math.max(0, Number(row.quantity ?? 0));
    const lineTotal = isCancelled ? 0 : Math.max(0, Number(row.line_total ?? unitPrice * quantity));
    if (quantity <= 0 && !isCancelled) continue;
    if (current) {
      current.quantity = Number((current.quantity + quantity).toFixed(3));
      current.line_total = Number((current.line_total + lineTotal).toFixed(2));
      if (isCancelled) current.cancelled_quantity = Number(((current.cancelled_quantity ?? 0) + quantity).toFixed(3));
    } else {
      itemMap.set(key, {
        product_id: productId,
        name: String(row.products?.name ?? "Item"),
        quantity,
        unit_price: unitPrice,
        line_total: Number(lineTotal.toFixed(2)),
        status,
        cancelled_quantity: isCancelled ? quantity : null
      });
    }
  }

  const items = Array.from(itemMap.values()).filter((item) => item.quantity > 0 || item.status === "cancelled");
  return {
    item_count: items.filter((item) => item.status === "active").reduce((sum, item) => sum + item.quantity, 0),
    total_amount: Number(orderRow?.grand_total ?? orderRow?.total_amount ?? items.reduce((sum, item) => sum + item.line_total, 0)),
    items
  };
}

async function loadTableQrCommonState(context: QrContext, supabase = getSupabaseServiceClient()) {
  const [hasSubmittedFoodOrder, submittedSummary] = await Promise.all([
    hasSubmittedFoodOrderForContext(context, supabase),
    loadSubmittedOrderSummary(context, supabase)
  ]);
  return {
    store_name: context.store_name,
    branch_name: context.branch_name,
    table_code: context.table_code,
    table_name: context.table_name,
    expires_at: context.expires_at,
    can_order: canAcceptTableQrOrder(context),
    order_status: context.table_session_order_id ? "queued" : null,
    bill_status: context.table_session_status,
    has_submitted_food_order: hasSubmittedFoodOrder,
    submitted_summary: submittedSummary,
    server_revision: context.table_session_updated_at ?? context.expires_at
  };
}

export async function loadTableQrState(context: QrContext) {
  return loadTableQrCommonState(context);
}

export async function loadTableQrMenu(context: QrContext) {
  const supabase = getSupabaseServiceClient();
  const common = await loadTableQrCommonState(context, supabase);

  const cachedProducts = readTableQrMenuCache(context.tenant_id, context.branch_id);
  if (cachedProducts) {
    return {
      ...common,
      categories: mergeCategoryNames(cachedProducts.map((product) => product.category)),
      products: cachedProducts
    };
  }

  const { data, error } = await supabase
    .from("products")
    .select("id,name,category,price,is_active,customer_ingredient_selection_enabled,metadata")
    .eq("tenant_id", context.tenant_id)
    .eq("branch_id", context.branch_id)
    .eq("is_active", true)
    .order("category", { ascending: true })
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);

  const selectableProductIds = (data ?? [])
    .filter((row) => row.customer_ingredient_selection_enabled === true)
    .map((row) => String(row.id));
  const customerIngredientOptionsByProduct = new Map<string, TableQrCustomerIngredientOption[]>();

  if (selectableProductIds.length > 0) {
    const { data: recipeRows, error: recipeError } = await supabase
      .from("recipes")
      .select("product_id,ingredient_id,ingredients(name)")
      .eq("tenant_id", context.tenant_id)
      .eq("branch_id", context.branch_id)
      .eq("applies_when_takeaway_only", false)
      .in("product_id", selectableProductIds);
    if (recipeError) throw new Error(recipeError.message);

    for (const row of (recipeRows ?? []) as TableQrRecipeChoiceRow[]) {
      const productId = String(row.product_id ?? "").trim();
      const ingredientId = String(row.ingredient_id ?? "").trim();
      const ingredientRecord = Array.isArray(row.ingredients) ? row.ingredients[0] : row.ingredients;
      const name = String(ingredientRecord?.name ?? "").trim();
      if (!productId || !ingredientId || !name || name.startsWith("STOCK:")) continue;
      const current = customerIngredientOptionsByProduct.get(productId) ?? [];
      current.push({ ingredient_id: ingredientId, name });
      customerIngredientOptionsByProduct.set(productId, current);
    }
  }

  const products = (data ?? []).map((row) => {
    const productId = String(row.id);
    const customerSelectable = row.customer_ingredient_selection_enabled === true;
    return {
      id: productId,
      name: String(row.name ?? ""),
      category: String(row.category ?? "เน€เธโฌเน€เธเธเน€เธยเน€เธเธ"),
      price: Number(row.price ?? 0),
      is_recommended: isProductRecommended((row as { metadata?: unknown }).metadata),
      customer_ingredient_selection_enabled: customerSelectable,
      customer_ingredient_options: customerSelectable ? customerIngredientOptionsByProduct.get(productId) ?? [] : []
    };
  });
  writeTableQrMenuCache(context.tenant_id, context.branch_id, products);
  return {
    ...common,
    categories: mergeCategoryNames(products.map((product) => product.category)),
    products
  };
}

export async function hasSubmittedFoodOrderForContext(context: QrContext, supabase = getSupabaseServiceClient()) {
  if (!context.table_session_order_id) return false;
  const { data, error } = await supabase
    .from("order_items")
    .select("id")
    .eq("tenant_id", context.tenant_id)
    .eq("branch_id", context.branch_id)
    .eq("order_id", context.table_session_order_id)
    .limit(1);

  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

async function queueTableQrKitchenPrints(args: { context: QrContext; orderId: string; requestId: string;session?:PosSessionRow }) {
  try {
    await queueMissingKitchenPrintJobsForOrder({
      auth: {
        userId: args.context.created_by,
        tenantId: args.context.tenant_id,
        branchId: args.context.branch_id,
        branchRole: "staff",
        platformRole: "tenant_user"
      },
      orderId: args.orderId,session:args.session,runtimeDeviceCode:args.session?.device_code
    });
  } catch (error) {
    console.warn("[table-qr-ordering] kitchen print recovery failed", {
      orderId: args.orderId,
      requestId: args.requestId,
      message: error instanceof Error ? error.message : "kitchen_print_recovery_failed"
    });
  }
}

function sanitizeTableOrderClientId(value: string | null | undefined) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return /^[a-z0-9_-]{8,80}$/.test(normalized) ? normalized : "anonymous";
}

function buildQrOrderPayloadFingerprint(args: { items: Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }>; note?: string | null }) {
  const payload = {
    note: typeof args.note === "string" && args.note.trim() ? args.note.trim().slice(0, 500) : null,
    items: args.items
      .map((item) => ({
        product_id: String(item.product_id ?? "").trim(),
        quantity: Math.max(1, Math.min(99, Math.trunc(Number(item.quantity ?? 0)))),
        note: typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, 240) : null,
        selected_ingredient_ids: Array.isArray(item.selected_ingredient_ids)
          ? Array.from(new Set(item.selected_ingredient_ids.map((value) => String(value ?? "").trim()).filter(Boolean))).sort()
          : []
      }))
      .sort((left, right) => {
        if (left.product_id === right.product_id) return (left.note ?? "").localeCompare(right.note ?? "");
        return left.product_id.localeCompare(right.product_id);
      })
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

type PendingQrOrderItem = { product_id: string; quantity: number; note: string | null; selected_ingredient_ids: string[] };

function normalizePendingQrOrderItems(items: Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }>): PendingQrOrderItem[] {
  const normalized: PendingQrOrderItem[] = [];
  for (const item of items) {
    const productId = String(item.product_id ?? "").trim();
    const rawQuantity = Math.trunc(Number(item.quantity ?? 0));
    if (!productId || !Number.isFinite(rawQuantity) || rawQuantity < 1 || rawQuantity > 99) throw new Error("INVALID_ITEM");
    const selectedIngredientIds = Array.isArray(item.selected_ingredient_ids)
      ? Array.from(new Set(item.selected_ingredient_ids.map((value) => String(value ?? "").trim()).filter(Boolean))).sort()
      : [];
    normalized.push({
      product_id: productId,
      quantity: rawQuantity,
      note: typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, 240) : null,
      selected_ingredient_ids: selectedIngredientIds
    });
  }
  return normalized;
}

function buildPendingQrOrderResult(args: { context: QrContext; submissionId: string; subtotal: number; duplicateRequest: boolean }): SubmitQrOrderRow {
  return {
    submission_id: args.submissionId,
    order_id: null,
    order_no: null,
    table_id: args.context.table_id,
    table_session_id: args.context.table_session_id,
    subtotal: round2(args.subtotal),
    tax_total: 0,
    grand_total: round2(args.subtotal),
    duplicate_request: args.duplicateRequest,
    review_status: "pending_pos_review",
    kitchen_pending_review: true
  };
}

async function insertPendingTableQrOrder(args: {
  context: QrContext;
  requestId: string;
  items: Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }>;
  note?: string | null;
  clientId: string;
  payloadFingerprint: string;
  portionItems?:Pos118QrPortionItem[];
  supabase: ReturnType<typeof getSupabaseServiceClient>;
}): Promise<SubmitQrOrderRow> {
  const cleanItems = normalizePendingQrOrderItems(args.items);
  if (cleanItems.length < 1) throw new Error("INVALID_ITEM");
  const productIds = Array.from(new Set(cleanItems.map((item) => item.product_id)));
  const { data: productRows, error: productError } = await args.supabase
    .from("products")
    .select("id,name,price,is_active")
    .eq("tenant_id", args.context.tenant_id)
    .eq("branch_id", args.context.branch_id)
    .in("id", productIds);
  if (productError) throw new Error(productError.message);

  const productMap = new Map<string, TableQrProductRow>();
  for (const product of (productRows ?? []) as TableQrProductRow[]) {
    if (product.is_active === false) continue;
    productMap.set(String(product.id), product);
  }
  for (const item of cleanItems) {
    if (!productMap.has(item.product_id)) throw new Error("PRODUCT_NOT_AVAILABLE");
  }

  const quotes=args.portionItems ? await quotePos118QrPortionBasket(args.context,args.portionItems) : null;
  const subtotal = round2(cleanItems.reduce((sum, item,index) => sum + Number(quotes?.[index].unit_price??productMap.get(item.product_id)?.price??0) * item.quantity, 0));
  const submissionId = randomUUID();
  const cleanNote = typeof args.note === "string" && args.note.trim() ? args.note.trim().slice(0, 500) : null;
  const { error } = await args.supabase.from("table_qr_orders").insert({
    id: submissionId,
    tenant_id: args.context.tenant_id,
    branch_id: args.context.branch_id,
    table_id: args.context.table_id,
    table_session_id: args.context.table_session_id,
    qr_session_id: args.context.id,
    order_id: null,
    request_id: args.requestId,
    event_type: "order",
    review_status: "pending_pos_review",
    item_count: cleanItems.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    payload: {
      items: args.portionItems ? args.portionItems.map((item,index)=>({...item,note:quotes?.[index].label??null})) : cleanItems,
      ...(args.portionItems ? {portion_contract:"pos118_v1"} : {}),
      note: cleanNote,
      client_id: args.clientId,
      payload_fingerprint: args.payloadFingerprint,
      payload_fingerprint_version: 1,
      review_status: "pending_pos_review",
      kitchen_status: "waiting_staff_confirmation",
      source: "table_qr",
      lifecycle: "restaurant_qr_pos_review_v1"
    }
  });
  if (error) throw new Error(error.message);
  invalidatePosBranchRuntimeCaches({ tenantId: args.context.tenant_id, branchId: args.context.branch_id });
  return buildPendingQrOrderResult({ context: args.context, submissionId, subtotal, duplicateRequest: false });
}
async function loadRecentQrOrderPayloadDuplicate(args: {
  context: QrContext;
  clientId: string;
  payloadFingerprint: string;
  supabase: ReturnType<typeof getSupabaseServiceClient>;
}): Promise<SubmitQrOrderRow | null> {
  if (args.clientId === "anonymous") return null;
  const duplicateSince = new Date(Date.now() - TABLE_QR_RECENT_DUPLICATE_WINDOW_MS).toISOString();
  const { data, error } = await args.supabase
    .from("table_qr_orders")
    .select("id,order_id,payload,created_at,item_count,subtotal,review_status")
    .eq("tenant_id", args.context.tenant_id)
    .eq("branch_id", args.context.branch_id)
    .eq("qr_session_id", args.context.id)
    .eq("event_type", "order")
    .gte("created_at", duplicateSince)
    .order("created_at", { ascending: false })
    .limit(8);

  if (error) {
    console.warn("[table-qr-ordering] recent duplicate lookup failed", { message: error.message, qrSessionId: args.context.id });
    return null;
  }

  for (const row of data ?? []) {
    const payload = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : null;
    if (payload?.client_id !== args.clientId || payload?.payload_fingerprint !== args.payloadFingerprint) continue;
    if (!row.order_id) {
      return buildPendingQrOrderResult({ context: args.context, submissionId: String(row.id), subtotal: Number(row.subtotal ?? 0), duplicateRequest: true });
    }
    return loadOrderTotalsForQrResult({
      context: args.context,
      submissionId: String(row.id),
      orderId: String(row.order_id),
      duplicateRequest: true,
      supabase: args.supabase
    });
  }
  return null;
}

async function markQrOrderPayloadFingerprint(args: {
  context: QrContext;
  submissionId: string;
  clientId: string;
  payloadFingerprint: string;
  supabase: ReturnType<typeof getSupabaseServiceClient>;
}) {
  if (args.clientId === "anonymous") return;
  try {
    const { data, error: loadError } = await args.supabase
      .from("table_qr_orders")
      .select("payload")
      .eq("tenant_id", args.context.tenant_id)
      .eq("branch_id", args.context.branch_id)
      .eq("id", args.submissionId)
      .eq("qr_session_id", args.context.id)
      .maybeSingle<{ payload: Record<string, unknown> | null }>();
    if (loadError) {
      console.warn("[table-qr-ordering] duplicate fingerprint payload load failed", { submissionId: args.submissionId, message: loadError.message });
      return;
    }
    const payload = data?.payload && typeof data.payload === "object" ? data.payload : {};
    const { error: updateError } = await args.supabase
      .from("table_qr_orders")
      .update({
        payload: {
          ...payload,
          client_id: args.clientId,
          payload_fingerprint: args.payloadFingerprint,
          payload_fingerprint_version: 1
        }
      })
      .eq("tenant_id", args.context.tenant_id)
      .eq("branch_id", args.context.branch_id)
      .eq("id", args.submissionId)
      .eq("qr_session_id", args.context.id);
    if (updateError) {
      console.warn("[table-qr-ordering] duplicate fingerprint payload update failed", { submissionId: args.submissionId, message: updateError.message });
    }
  } catch (error) {
    console.warn("[table-qr-ordering] duplicate fingerprint payload marking skipped", {
      submissionId: args.submissionId,
      message: error instanceof Error ? error.message : "fingerprint_mark_failed"
    });
  }
}
export async function submitTableQrOrder(args: {
  context: QrContext;
  requestId: string;
  items: Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }>;
  note?: string | null;
  clientId?: string | null;
  portionItems?:Pos118QrPortionItem[];
}) {
  const { context, requestId, items, note } = args;
  ensureTableQrOrderAcceptable(context);
  const supabase = getSupabaseServiceClient();
  const clientId = sanitizeTableOrderClientId(args.clientId);
  const payloadFingerprint = args.portionItems ? createHash("sha256").update(JSON.stringify({items:args.portionItems,note:note??null})).digest("hex") : buildQrOrderPayloadFingerprint({ items, note });
  const recentDuplicate = await loadRecentQrOrderPayloadDuplicate({ context, clientId, payloadFingerprint, supabase });
  if (recentDuplicate) return recentDuplicate;

  const flags = await loadRestaurantQrKitchenFlagsForScope({
    tenantId: context.tenant_id,
    branchId: context.branch_id,
    tenantCode: context.tenant_code,
    branchCode: context.branch_code
  });
  if (isRestaurantQrKitchenHardeningEnabled(flags)) {
    return insertPendingTableQrOrder({ context, requestId, items, note, clientId, payloadFingerprint, portionItems:args.portionItems, supabase });
  }
  if(args.portionItems && !isPos118RestaurantBranch(context)) throw new Error("POS118_PORTION_SCOPE_MISMATCH");
  const { data, error } = await supabase.rpc(args.portionItems ? "pos118_submit_qr_portions_tx" : "submit_table_qr_order_tx", {
    p_qr_session_id: context.id,
    p_request_id: requestId,
    p_items: args.portionItems ?? items,
    p_note: note ?? null
  });
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) as SubmitQrOrderRow | null;
  if (!row) throw new Error("table_qr_order_failed");

  if (!row.duplicate_request && row.order_id) {
    await queueTableQrKitchenPrints({ context, orderId: row.order_id, requestId });
    invalidatePosBranchRuntimeCaches({ tenantId: context.tenant_id, branchId: context.branch_id });
  }

  await markQrOrderPayloadFingerprint({ context, submissionId: row.submission_id, clientId, payloadFingerprint, supabase });
  return row;
}

type ReviewPendingQrOrderAction = "accept" | "reject";

type PendingQrSubmissionRow = {
  id: string;
  qr_session_id: string;
  order_id: string | null;
  request_id: string | null;
  review_status: string | null;
  payload: Record<string, unknown> | null;
  subtotal: number | null;
  kitchen_submission_id?: string | null;
};

function readPendingQrPayloadItems(payload: Record<string, unknown> | null): Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }> {
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  return rawItems
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>) : null))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      product_id: String(item.product_id ?? ""),
      quantity: Number(item.quantity ?? 0),
      note: typeof item.note === "string" ? item.note : null,
      selected_ingredient_ids: item.selected_ingredient_ids
    }));
}

function filterAcceptedQrPayloadItems(args: {
  payload: Record<string, unknown> | null;
  acceptedItemIndexes?: number[] | null;
}): Array<{ product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: unknown }> {
  const items = readPendingQrPayloadItems(args.payload);
  if (!Array.isArray(args.acceptedItemIndexes) || args.acceptedItemIndexes.length === 0) return items;
  const acceptedIndexes = new Set(args.acceptedItemIndexes.map((value) => Math.trunc(Number(value))).filter((value) => Number.isInteger(value) && value >= 0));
  return items.filter((_, index) => acceptedIndexes.has(index));
}

function isTerminalQrReviewStatus(status: string | null | undefined) {
  return status === "accepted" || status === "partially_accepted" || status === "rejected";
}

function isSameQrReviewDecision(action: ReviewPendingQrOrderAction, status: string | null | undefined) {
  return action === "reject" ? status === "rejected" : status === "accepted" || status === "partially_accepted";
}

function buildQrReviewKitchenConfirmRequestId(submissionId: string) {
  return `pos-qr-review-${submissionId}-accept:kitchen-confirm:${submissionId}`.slice(0, 120);
}

async function loadAlreadyReviewedQrResult(args: {
  context: QrContext;
  submission: PendingQrSubmissionRow;
  action: ReviewPendingQrOrderAction;
  actorUserId?: string;
  session?:PosSessionRow;
  supabase: ReturnType<typeof getSupabaseServiceClient>;
}) {
  if (!isTerminalQrReviewStatus(args.submission.review_status)) throw new Error("QR_REVIEW_CONFIRM_IN_PROGRESS");
  const sameDecision = isSameQrReviewDecision(args.action, args.submission.review_status);
  if ((args.submission.review_status === "accepted" || args.submission.review_status === "partially_accepted") && args.submission.order_id) {
    const kitchen = await dispatchOrderToKitchen({
      tenantId: args.context.tenant_id,
      branchId: args.context.branch_id,
      orderId: args.submission.order_id,
      eventKey: `qr-review-confirm:${args.submission.id}`,
      action: "new",
      actorUserId: args.actorUserId ?? null,
      actorRole: "staff",session:args.session
    });
    const kitchenSent = kitchen.ok && kitchen.routedZoneCount > 0;
    const result = await loadOrderTotalsForQrResult({
      context: args.context,
      submissionId: args.submission.id,
      orderId: args.submission.order_id,
      duplicateRequest: true,
      supabase: args.supabase
    });
    return {
      ...result,
      review_status: args.submission.review_status,
      kitchen_pending_review: false,
      kitchen_sent: kitchenSent,
      kitchen_error: kitchenSent ? null : kitchen.ok ? "KITCHEN_ROUTE_MISSING" : kitchen.message,
      already_reviewed: true,
      review_conflict: !sameDecision
    };
  }
  return {
    submission_id: args.submission.id,
    order_id: args.submission.order_id,
    order_no: null,
    table_id: args.context.table_id,
    table_session_id: args.context.table_session_id,
    subtotal: Number(args.submission.subtotal ?? 0),
    tax_total: 0,
    grand_total: Number(args.submission.subtotal ?? 0),
    duplicate_request: true,
    review_status: args.submission.review_status,
    kitchen_pending_review: false,
    kitchen_sent: false,
    already_reviewed: true,
    review_conflict: !sameDecision
  };
}

export async function reviewPendingTableQrOrder(args: {
  auth: Pick<AuthContext, "userId" | "tenantId" | "branchId">;
  tableId: string;
  submissionId: string;
  action: ReviewPendingQrOrderAction;
  requestId: string;
  acceptedItemIndexes?: number[] | null;
  session?:PosSessionRow;
}) {
  const tenantId = args.auth.tenantId;
  const branchId = args.auth.branchId;
  if (!tenantId || !branchId) throw new Error("QR_REVIEW_SCOPE_REQUIRED");
  const supabase = getSupabaseServiceClient();
  const { data: submission, error: loadError } = await supabase
    .from("table_qr_orders")
    .select("id,qr_session_id,order_id,request_id,review_status,payload,subtotal,kitchen_submission_id")
    .eq("tenant_id", tenantId)
    .eq("branch_id", branchId)
    .eq("table_id", args.tableId)
    .eq("id", args.submissionId)
    .eq("event_type", "order")
    .maybeSingle<PendingQrSubmissionRow>();
  if (loadError) throw new Error(loadError.message);
  if (!submission) throw new Error("QR_REVIEW_SUBMISSION_NOT_FOUND");

  const context = await resolveTableQrContext(buildTableQrToken(submission.qr_session_id));
  if (context.tenant_id !== tenantId || context.branch_id !== branchId || context.table_id !== args.tableId) {
    throw new Error("QR_REVIEW_SCOPE_MISMATCH");
  }

  if (isTerminalQrReviewStatus(submission.review_status)) {
    return loadAlreadyReviewedQrResult({ context, submission, action: args.action, actorUserId: args.auth.userId,session:args.session, supabase });
  }

  const payload = submission.payload && typeof submission.payload === "object" ? submission.payload : {};
  if (args.action === "reject") {
    const { data: rejected, error: rejectError } = await supabase
      .from("table_qr_orders")
      .update({
        review_status: "rejected",
        reviewed_by: args.auth.userId,
        reviewed_at: new Date().toISOString(),
        payload: { ...payload, review_status: "rejected", kitchen_status: "not_sent_rejected" }
      })
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .eq("table_id", args.tableId)
      .eq("id", args.submissionId)
      .eq("review_status", "pending_pos_review")
      .select("id,qr_session_id,order_id,request_id,review_status,payload,subtotal,kitchen_submission_id")
      .maybeSingle<PendingQrSubmissionRow>();
    if (rejectError) throw new Error(rejectError.message);
    if (!rejected) return loadAlreadyReviewedQrResult({ context, submission, action: args.action, actorUserId: args.auth.userId,session:args.session, supabase });
    invalidatePosBranchRuntimeCaches({ tenantId, branchId });
    return { submission_id: args.submissionId, review_status: "rejected", kitchen_sent: false, already_reviewed: false, review_conflict: false };
  }

  if (submission.order_id) {
    const kitchen = await dispatchOrderToKitchen({
      tenantId, branchId, orderId: submission.order_id,
      eventKey: `qr-review-confirm:${args.submissionId}`,
      action: "new",
      actorUserId: args.auth.userId,
      actorRole: "staff",session:args.session
    });
    const kitchenSent = kitchen.ok && kitchen.routedZoneCount > 0;
    const result = await loadOrderTotalsForQrResult({ context, submissionId: submission.id, orderId: submission.order_id, duplicateRequest: true, supabase });
    return { ...result, already_reviewed: true, review_conflict: false,
      kitchen_sent: kitchenSent, kitchen_error: kitchenSent ? null : kitchen.ok ? "KITCHEN_ROUTE_MISSING" : kitchen.message };
  }
  if (submission.review_status !== "pending_pos_review") throw new Error("QR_REVIEW_NOT_PENDING");

  const acceptedItems = filterAcceptedQrPayloadItems({ payload, acceptedItemIndexes: args.acceptedItemIndexes });
  if (acceptedItems.length === 0) {
    return reviewPendingTableQrOrder({ ...args, action: "reject" });
  }

  // The POS118 portion transaction owns the review row lock and commits
  // terminal review, order and stock as one unit. Never use the generic
  // claim/reset pair for this contract.
  if (payload.portion_contract === "pos118_v1") {
    if (!isPos118RestaurantBranch(context)) throw new Error("POS118_PORTION_SCOPE_MISMATCH");
    const rawPortionItems = (payload.items as Array<Record<string, unknown>>)
      .filter((_, index) => !args.acceptedItemIndexes?.length || args.acceptedItemIndexes.some(value => Math.trunc(Number(value)) === index))
      .map(item => { const { note: ignored, ...rest } = item; void ignored; return rest; });
    const { data, error } = await supabase.rpc("pos118_accept_qr_portions_tx", {
      p_qr_session_id: context.id,
      p_request_id: buildQrReviewKitchenConfirmRequestId(args.submissionId),
      p_items: rawPortionItems,
      p_review_submission_id: args.submissionId,
      p_tenant_id: tenantId,
      p_branch_id: branchId,
      p_actor_user_id: args.auth.userId,
      p_note: typeof payload.note === "string" ? payload.note : null
    });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as SubmitQrOrderRow | null;
    if (!row?.order_id || (row.review_status !== "accepted" && row.review_status !== "partially_accepted")) throw new Error("QR_REVIEW_ACCEPT_FAILED");
    const kitchen = await dispatchOrderToKitchen({
      tenantId, branchId, orderId: row.order_id,
      eventKey: `qr-review-confirm:${args.submissionId}`, action: "new",
      actorUserId: args.auth.userId, actorRole: "staff", session: args.session
    });
    const kitchenSent = kitchen.ok && kitchen.routedZoneCount > 0;
    if (kitchenSent) await queueTableQrKitchenPrints({ context, orderId: row.order_id, requestId: buildQrReviewKitchenConfirmRequestId(args.submissionId), session: args.session });
    invalidatePosBranchRuntimeCaches({ tenantId, branchId });
    return { ...row, submission_id: args.submissionId, kitchen_pending_review: false,
      kitchen_sent: kitchenSent, kitchen_error: kitchenSent ? null : kitchen.ok ? "KITCHEN_ROUTE_MISSING" : kitchen.message,
      already_reviewed: row.duplicate_request, review_conflict: false };
  }

  const { data: claimed, error: claimError } = await supabase
    .from("table_qr_orders")
    .update({
      review_status: "kitchen_confirming",
      reviewed_by: args.auth.userId,
      reviewed_at: new Date().toISOString(),
      payload: { ...payload, review_status: "kitchen_confirming", kitchen_status: "staff_confirmed_waiting_enqueue" }
    })
    .eq("tenant_id", tenantId)
    .eq("branch_id", branchId)
    .eq("table_id", args.tableId)
    .eq("id", args.submissionId)
    .eq("review_status", "pending_pos_review")
    .select("id")
    .maybeSingle<{ id: string }>();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) return loadAlreadyReviewedQrResult({ context, submission, action: args.action, actorUserId: args.auth.userId,session:args.session, supabase });

  try {
    const { data, error } = await supabase.rpc("submit_table_qr_order_tx", {
      p_qr_session_id: context.id,
      p_request_id: buildQrReviewKitchenConfirmRequestId(args.submissionId),
      p_items: acceptedItems,
      p_note: typeof payload.note === "string" ? payload.note : null
    });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as SubmitQrOrderRow | null;
    if (!row?.order_id) throw new Error("QR_REVIEW_ACCEPT_FAILED");

    const acceptedAll = acceptedItems.length === readPendingQrPayloadItems(payload).length;
    const reviewStatus = acceptedAll ? "accepted" : "partially_accepted";
    const { data: terminalRow, error: updateError } = await supabase
      .from("table_qr_orders")
      .update({
        order_id: row.order_id,
        review_status: reviewStatus,
        kitchen_submission_id: row.submission_id,
        payload: { ...payload, accepted_items: acceptedItems, review_status: reviewStatus, kitchen_status: "sent_after_staff_confirmation" }
      })
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .eq("table_id", args.tableId)
      .eq("id", args.submissionId)
      .eq("review_status", "kitchen_confirming")
      .select("id")
      .maybeSingle<{ id: string }>();
    if (updateError) throw new Error(updateError.message);
    if (!terminalRow) throw new Error("QR_REVIEW_CONFIRM_IN_PROGRESS");

    // Cashier confirmation must dispatch even when automatic QR-to-Kitchen send is OFF.
    // Existing ticket recovery in dispatchOrderToKitchen avoids duplicate Kitchen tickets.
    const kitchen = await dispatchOrderToKitchen({
      tenantId, branchId, orderId: row.order_id,
      eventKey: `qr-review-confirm:${args.submissionId}`,
      action: "new",
      actorUserId: args.auth.userId,
      actorRole: "staff",session:args.session
    });
    const kitchenSent = kitchen.ok && kitchen.routedZoneCount > 0;
    if (kitchenSent) await queueTableQrKitchenPrints({ context, orderId: row.order_id, requestId: buildQrReviewKitchenConfirmRequestId(args.submissionId),session:args.session });
    invalidatePosBranchRuntimeCaches({ tenantId, branchId });
    return { ...row, submission_id: args.submissionId, review_status: reviewStatus, kitchen_pending_review: false,
      kitchen_sent: kitchenSent, kitchen_error: kitchenSent ? null : kitchen.ok ? "KITCHEN_ROUTE_MISSING" : kitchen.message,
      already_reviewed: false, review_conflict: false };
  } catch (error) {
    await supabase
      .from("table_qr_orders")
      .update({
        review_status: "pending_pos_review",
        payload: { ...payload, review_status: "pending_pos_review", kitchen_status: "confirm_failed_retry_allowed", kitchen_error: error instanceof Error ? error.message : "QR_REVIEW_ACCEPT_FAILED" }
      })
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .eq("table_id", args.tableId)
      .eq("id", args.submissionId)
      .eq("review_status", "kitchen_confirming");
    throw error;
  }
}
function round2(value: number): number {
  return Number((Number.isFinite(value) ? value : 0).toFixed(2));
}

function normalizeOrderItemInputs(items: TableQrOrderItemInput[]): Array<{ product_id: string; quantity: number; note: string | null }> {
  const itemMap = new Map<string, { product_id: string; quantity: number; note: string | null }>();
  for (const item of items) {
    const productId = String(item.product_id ?? "").trim();
    const quantity = Math.trunc(Number(item.quantity ?? 0));
    if (!productId || !Number.isFinite(quantity) || quantity < 0 || quantity > 99) {
      throw new Error("INVALID_ITEM");
    }
    if (quantity === 0) continue;
    const note = typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, 240) : null;
    const key = `${productId}:${note ?? ""}`;
    const current = itemMap.get(key);
    if (current) {
      current.quantity = Math.min(99, current.quantity + quantity);
    } else {
      itemMap.set(key, { product_id: productId, quantity, note });
    }
  }
  return Array.from(itemMap.values());
}

async function loadOrderTotalsForQrResult(args: {
  context: QrContext;
  submissionId: string;
  orderId: string;
  duplicateRequest: boolean;
  supabase?: ReturnType<typeof getSupabaseServiceClient>;
}): Promise<SubmitQrOrderRow> {
  const supabase = args.supabase ?? getSupabaseServiceClient();
  const { data: orderRow, error } = await supabase
    .from("orders")
    .select("id,order_no,subtotal,tax_total,total_amount,grand_total")
    .eq("tenant_id", args.context.tenant_id)
    .eq("branch_id", args.context.branch_id)
    .eq("id", args.orderId)
    .maybeSingle<{ id: string; order_no: string; subtotal: number | null; tax_total: number | null; total_amount: number | null; grand_total: number | null }>();

  if (error) throw new Error(error.message);
  if (!orderRow) throw new Error("ORDER_NOT_FOUND");

  return {
    submission_id: args.submissionId,
    order_id: orderRow.id,
    order_no: orderRow.order_no,
    table_id: args.context.table_id,
    table_session_id: args.context.table_session_id,
    subtotal: Number(orderRow.subtotal ?? 0),
    tax_total: Number(orderRow.tax_total ?? 0),
    grand_total: Number(orderRow.grand_total ?? orderRow.total_amount ?? 0),
    duplicate_request: args.duplicateRequest,
    review_status: "accepted",
    kitchen_pending_review: false
  };
}

async function calculateQrOrderTotals(args: {
  context: QrContext;
  subtotal: number;
  discountAmount: number;
  gpAmount: number;
  supabase: ReturnType<typeof getSupabaseServiceClient>;
}) {
  const baseAmount = Math.max(0, round2(args.subtotal - args.discountAmount - args.gpAmount));
  let taxTotal = 0;
  const taxLines: Array<{ id: string; label: string; rate_pct: number; mode: string; amount: number }> = [];

  const { data: taxSettings, error } = await args.supabase
    .from("tenant_tax_settings")
    .select("is_enabled,settings")
    .eq("tenant_id", args.context.tenant_id)
    .eq("branch_id", args.context.branch_id)
    .limit(1)
    .maybeSingle<{ is_enabled: boolean | null; settings: { lines?: unknown[] } | null }>();

  if (error) throw new Error(error.message);

  if (taxSettings?.is_enabled === true && Array.isArray(taxSettings.settings?.lines)) {
    for (const rawLine of taxSettings.settings.lines) {
      if (!rawLine || typeof rawLine !== "object") continue;
      const line = rawLine as Record<string, unknown>;
      if (line.is_active === false) continue;
      const ratePct = Math.max(0, Number(line.rate_pct ?? 0));
      if (!Number.isFinite(ratePct) || ratePct <= 0) continue;
      const mode = String(line.mode ?? "add_to_bill");
      const amount = round2(baseAmount * (ratePct / 100)) * (mode === "deduct_from_bill" ? -1 : 1);
      taxTotal = round2(taxTotal + amount);
      taxLines.push({
        id: String(line.id ?? randomUUID()),
        label: String(line.label ?? "Tax"),
        rate_pct: ratePct,
        mode,
        amount
      });
    }
  }

  return {
    subtotal: round2(args.subtotal),
    tax_total: round2(taxTotal),
    grand_total: round2(Math.max(0, baseAmount + taxTotal)),
    tax_lines: taxLines
  };
}

export async function updateTableQrOrderItems(args: {
  context: QrContext;
  requestId: string;
  items: TableQrOrderItemInput[];
  note?: string | null;
}) {
  const { context, requestId, items, note } = args;
  ensureTableQrOrderAcceptable(context);
  const cleanRequestId = requestId.trim();
  if (!cleanRequestId) throw new Error("REQUEST_ID_REQUIRED");

  const cleanItems = normalizeOrderItemInputs(items);
  if (!context.table_session_order_id) {
    if (cleanItems.length > 0) {
      return submitTableQrOrder({ context, requestId: cleanRequestId, items: cleanItems, note });
    }
    throw new Error("TABLE_BILL_NOT_OPEN");
  }

  const supabase = getSupabaseServiceClient();
  const { data: existingSubmission, error: existingSubmissionError } = await supabase
    .from("table_qr_orders")
    .select("id,order_id")
    .eq("qr_session_id", context.id)
    .eq("request_id", cleanRequestId)
    .maybeSingle<{ id: string; order_id: string | null }>();
  if (existingSubmissionError) throw new Error(existingSubmissionError.message);
  if (existingSubmission?.order_id) {
    return loadOrderTotalsForQrResult({
      context,
      submissionId: existingSubmission.id,
      orderId: existingSubmission.order_id,
      duplicateRequest: true,
      supabase
    });
  }

  const { data: orderRow, error: orderError } = await supabase
    .from("orders")
    .select("id,order_no,status,shift_id,discount_amount,gp_amount")
    .eq("tenant_id", context.tenant_id)
    .eq("branch_id", context.branch_id)
    .eq("id", context.table_session_order_id)
    .maybeSingle<{ id: string; order_no: string; status: string; shift_id: string | null; discount_amount: number | null; gp_amount: number | null }>();
  if (orderError) throw new Error(orderError.message);
  if (!orderRow) throw new Error("ORDER_NOT_FOUND");
  if (!orderRow.shift_id) throw new Error("SHIFT_NOT_OPEN");
  if (["paid", "closed", "cleared", "cancelled", "completed"].includes(String(orderRow.status ?? "").toLowerCase())) {
    throw new Error("ORDER_NOT_APPENDABLE");
  }

  const productIds = cleanItems.map((item) => item.product_id);
  const productMap = new Map<string, TableQrProductRow>();
  if (productIds.length > 0) {
    const { data: productRows, error: productError } = await supabase
      .from("products")
      .select("id,name,price,is_active")
      .eq("tenant_id", context.tenant_id)
      .eq("branch_id", context.branch_id)
      .in("id", productIds);
    if (productError) throw new Error(productError.message);
    for (const product of (productRows ?? []) as TableQrProductRow[]) {
      if (product.is_active === false) continue;
      productMap.set(String(product.id), product);
    }
    for (const item of cleanItems) {
      if (!productMap.has(item.product_id)) throw new Error("PRODUCT_NOT_AVAILABLE");
    }
  }

  const rpcItems = cleanItems.map((item) => {
    const product = productMap.get(item.product_id);
    const unitPrice = Number(product?.price ?? 0);
    return {
      product_id: item.product_id,
      quantity: item.quantity,
      unit_price: unitPrice,
      notes: item.note,
      note: item.note
    };
  });
  const subtotal = round2(rpcItems.reduce((sum, item) => sum + round2(item.unit_price * item.quantity), 0));
  const discountAmount = Math.min(subtotal, Math.max(0, Number(orderRow.discount_amount ?? 0)));
  const gpAmount = Math.min(Math.max(0, subtotal - discountAmount), Math.max(0, Number(orderRow.gp_amount ?? 0)));
  const totals = await calculateQrOrderTotals({ context, subtotal, discountAmount, gpAmount, supabase });

  const { data: rpcData, error: rpcError } = await supabase.rpc("replace_queued_dine_in_order_tx", {
    p_tenant_id: context.tenant_id,
    p_branch_id: context.branch_id,
    p_shift_id: orderRow.shift_id,
    p_actor_user_id: context.created_by,
    p_order_id: orderRow.id,
    p_table_id: context.table_id,
    p_items: rpcItems,
    p_app_total_amount: totals.subtotal,
    p_discount_amount: discountAmount,
    p_gp_amount: gpAmount,
    p_tax_total: totals.tax_total,
    p_grand_total: totals.grand_total,
    p_tax_lines: totals.tax_lines
  });
  if (rpcError) throw new Error(rpcError.message);
  const updatedOrder = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as { order_id: string; order_no: string; order_status: string; created_at: string; total_amount: number } | null;
  if (!updatedOrder) throw new Error("TABLE_QR_ORDER_UPDATE_FAILED");

  const submissionId = randomUUID();
  const { error: eventError } = await supabase.from("table_qr_orders").insert({
    id: submissionId,
    tenant_id: context.tenant_id,
    branch_id: context.branch_id,
    table_id: context.table_id,
    table_session_id: context.table_session_id,
    qr_session_id: context.id,
    order_id: updatedOrder.order_id,
    request_id: cleanRequestId,
    event_type: "order",
    item_count: cleanItems.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    payload: {
      items: cleanItems,
      note: note?.trim() ? note.trim().slice(0, 500) : null,
      update_type: "replace_queued_dine_in_order_tx"
    }
  });
  if (eventError) {
    console.warn("[table-qr-ordering] table_qr_orders event insert failed after bill update", {
      tableSessionId: context.table_session_id,
      orderId: updatedOrder.order_id,
      message: eventError.message
    });
  }

  await queueTableQrKitchenPrints({ context, orderId: updatedOrder.order_id, requestId: cleanRequestId });
  invalidatePosBranchRuntimeCaches({ tenantId: context.tenant_id, branchId: context.branch_id });

  return loadOrderTotalsForQrResult({
    context,
    submissionId,
    orderId: updatedOrder.order_id,
    duplicateRequest: false,
    supabase
  });
}
export async function submitTableQrServiceRequest(args: {
  context: QrContext;
  requestId: string;
  requestType: TableQrServiceRequestType;
  note?: string | null;
}) {
  const { context, requestId, requestType, note } = args;
  const cleanRequestId = requestId.trim();
  if (!cleanRequestId) throw new Error("REQUEST_ID_REQUIRED");
  ensureTableQrOrderAcceptable(context);

  const supabase = getSupabaseServiceClient();
  if (requestType === "request_checkout") {
    const hasSubmittedFoodOrder = await hasSubmittedFoodOrderForContext(context, supabase);
    if (!hasSubmittedFoodOrder) throw new Error("FOOD_ORDER_REQUIRED_BEFORE_CHECKOUT");
  }

  const { data: existing, error: existingError } = await supabase
    .from("table_qr_orders")
    .select("id,created_at")
    .eq("qr_session_id", context.id)
    .eq("request_id", cleanRequestId)
    .maybeSingle<{ id: string; created_at: string }>();
  if (existingError) throw new Error(existingError.message);
  if (existing) {
    return { submission_id: existing.id, duplicate_request: true };
  }

  const { data, error } = await supabase
    .from("table_qr_orders")
    .insert({
      tenant_id: context.tenant_id,
      branch_id: context.branch_id,
      table_id: context.table_id,
      table_session_id: context.table_session_id,
      qr_session_id: context.id,
      order_id: null,
      request_id: cleanRequestId,
      event_type: requestType,
      item_count: 0,
      subtotal: 0,
      payload: {
        type: requestType,
        note: note?.trim() ? note.trim().slice(0, 500) : null,
        table_code: context.table_code
      }
    })
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  invalidatePosBranchRuntimeCaches({ tenantId: context.tenant_id, branchId: context.branch_id });

  return { submission_id: data.id, duplicate_request: false };
}
