"use client";

import { type WheelEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tableQrVariantKey, tableQrProductId, tableQrProductQuantity, tableQrLineQuantity } from "@/lib/pos/table-qr-cart-variants";
import { changePos118Portions, quotePos118Portions, pos118PortionLineKey, parsePos118PortionLineKey, type Pos118Portion, type Pos118PortionRates } from "@/lib/pos/pos118-qr-portions";
import { isPos118ChoiceProduct } from "@/lib/pos/pos118-existing-choice";
import { applyPos118CategoryOrder,applyPos118ProductOrder,type Pos118MenuOrder } from "@/lib/pos/pos118-menu-order";
import { mergeCategoryNames } from "@/lib/pos/category-normalization";
import styles from "./table-order-mobile.module.css";

type CustomerIngredientOption = {
  ingredient_id: string;
  name: string;
};

type MenuProduct = {
  id: string;
  name: string;
  category: string;
  price: number;
  is_recommended?: boolean;
  customer_ingredient_selection_enabled?: boolean;
  customer_ingredient_selection_max?: number;
  customer_ingredient_options?: CustomerIngredientOption[];
  pos118_portion_rates?: Pos118PortionRates;
  image_url?: string | null;
  thumbnail_url?: string | null;
  stock_on_hand_units?: number | null;
  allow_negative_stock?: boolean;
  is_available?: boolean;
  is_low_stock?: boolean;
};

type SubmittedSummaryItem = {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  status?: "active" | "cancelled";
  cancelled_quantity?: number | null;
};

type MenuResponse = {
  data?: {
    store_name: string;
    store_logo_url?: string | null;
    branch_name: string;
    table_code: string;
    table_name: string | null;
    expires_at: string;
    categories?: string[];
    menu_order?: Pos118MenuOrder | null;
    restaurant_variant_ordering?: boolean;
    pos118_portion_contract?: boolean;
    products?: MenuProduct[];
    can_order?: boolean;
    order_status?: string | null;
    bill_status?: string | null;
    server_revision?: string | null;
    has_submitted_food_order?: boolean;
    submitted_summary?: {
      item_count: number;
      total_amount: number;
      items: SubmittedSummaryItem[];
    };
  };
  error?: { code?: string; message?: string };
};

type SubmitResponse = {
  data?: {
    submission_id?: string;
    order_no?: string;
    table_code?: string;
    grand_total?: number;
    review_status?: "pending_pos_review" | "kitchen_confirming" | "accepted" | "partially_accepted" | "rejected" | null;
    kitchen_pending_review?: boolean | null;
    action?: "call_staff" | "request_checkout";
  };
  error?: { code?: string; message?: string };
};

type CheckoutDetails = { subtotal: number; discount: number; tax: number; total: number; qr_url: string | null; qr_static: boolean; transfer_state: "waiting" | "unavailable" | "ready"; cashier_method?: "cash" | "bank_transfer" | null; bill_revision?: string | null };
type ServiceRequestAction = "call_staff" | "request_checkout";
type ToastMessage = { kind: "success" | "warning" | "error"; title: string; detail?: string };
type SubmitItem = { product_id: string; quantity: number; note?: string | null; selected_ingredient_ids?: string[]; ingredient_portions?: Pos118Portion[]; quoted_unit_price?: number };

const MENU_LOAD_TIMEOUT_MS = 45_000;
const SUBMIT_TIMEOUT_MS = 20_000;
const MENU_STATUS_FAST_POLL_MS = 3_000;
const MENU_STATUS_IDLE_POLL_MS = 15_000;
const ALL_CATEGORY = "\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14";
const RECOMMENDED_CATEGORY = "\u0E41\u0E19\u0E30\u0E19\u0E33";
const LINK_CLOSED_MESSAGE = "ลิงก์สั่งอาหารหมดอายุหรือปิดบิลแล้ว";
const LINK_PAID_DETAIL = "ถูกชำระเงินแล้ว";
const TABLE_ORDER_CLIENT_ID_STORAGE_PREFIX = "cpipos_table_order_client_id_v1:";

function money(value: number) {
  return new Intl.NumberFormat("th-TH", { style: "currency", currency: "THB" }).format(value);
}

function productMark(name: string) {
  return name.trim().slice(0, 1).toUpperCase() || "M";
}

function productAvailable(product: MenuProduct) {
  if (product.allow_negative_stock === true) return true;
  if (product.is_available === false || product.is_low_stock === true) return false;
  const stock = product.stock_on_hand_units;
  if (stock === null || stock === undefined || !Number.isFinite(stock)) return true;
  return Math.floor(stock) > 0;
}

function productMaxQuantity(product: MenuProduct) {
  if (product.allow_negative_stock === true) return 99;
  const stock = product.stock_on_hand_units;
  if (stock === null || stock === undefined || !Number.isFinite(stock)) return 99;
  return Math.max(0, Math.min(99, Math.floor(stock)));
}

function publicOrderErrorMessage(response: Response, body: SubmitResponse | MenuResponse | null, fallback: string) {
  const code = body?.error?.code;
  const message = body?.error?.message?.trim();
  if (code === "table_order_not_available") return message || "โต๊ะนี้ไม่สามารถสั่งอาหารเพิ่มได้แล้ว กรุณาติดต่อพนักงาน";
  if (code === "product_unavailable" || code === "insufficient_stock") return message || "มีเมนูที่สต๊อกไม่เพียงพอ กรุณาโหลดเมนูใหม่";
  if (code === "invalid_toppings" || code === "too_many_toppings") return message || "รายการท็อปปิ้งไม่ถูกต้อง กรุณาเลือกใหม่";
  if (code === "invalid_payload" || code === "invalid_items" || code === "invalid_order_items") return message || "รายการอาหารไม่ถูกต้อง กรุณาตรวจสอบตะกร้าแล้วลองใหม่อีกครั้ง";
  if (code === "invalid_token" || code === "expired_token" || code === "qr_expired" || response.status === 401 || response.status === 403) return message || "ลิงก์ QR นี้หมดอายุหรือไม่สามารถใช้งานได้ กรุณาขอ QR ใหม่จากพนักงาน";
  if (response.status === 409) return message || "โต๊ะนี้ไม่พร้อมรับรายการเพิ่ม กรุณาติดต่อพนักงาน";
  if (response.status >= 500) return message || "ระบบสั่งอาหารขัดข้องชั่วคราว กรุณาลองใหม่หรือติดต่อพนักงาน";
  return message || fallback;
}

async function readJson<T>(response: Response): Promise<T | null> {
  try { return (await response.json()) as T; } catch { return null; }
}

async function fetchJsonWithTimeout<T>(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    return { response, body: await readJson<T>(response) };
  } finally {
    window.clearTimeout(timeout);
  }
}

function buildRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getTableOrderClientId(token: string) {
  const fallback = `client_${buildRequestId().replace(/[^a-z0-9_-]/gi, "_")}`.slice(0, 80).toLowerCase();
  if (typeof window === "undefined") return fallback;
  const key = `${TABLE_ORDER_CLIENT_ID_STORAGE_PREFIX}${token.slice(0, 64)}`;
  const existing = window.localStorage.getItem(key);
  if (existing && /^[a-z0-9_-]{8,80}$/.test(existing)) return existing;
  window.localStorage.setItem(key, fallback);
  return fallback;
}

function selectedCustomerIngredientOptions(product: MenuProduct, selectedIngredientIds: string[] | undefined) {
  if (!product.customer_ingredient_selection_enabled || !selectedIngredientIds?.length) return [];
  const selected = new Set(selectedIngredientIds);
  return (product.customer_ingredient_options ?? []).filter((option) => selected.has(option.ingredient_id));
}

function customerIngredientSelectionMax(product: MenuProduct) {
  const optionCount = product.customer_ingredient_options?.length ?? 0;
  const configured = Math.trunc(Number(product.customer_ingredient_selection_max ?? 0));
  if (configured > 0) return Math.min(configured, optionCount);
  return optionCount;
}

function buildCustomerIngredientNote(product: MenuProduct, selectedIngredientIds: string[] | undefined) {
  const names = selectedCustomerIngredientOptions(product, selectedIngredientIds)
    .map((option) => option.name.trim())
    .filter(Boolean);
  if (!names.length) return null;
  return `ลูกค้าเลือก: ${names.join(", ")}`.slice(0, 240);
}

function buildSubmitItems(
  cartItems: Array<MenuProduct & { quantity: number; lineKey: string }>,
  customerIngredientChoices: Record<string, string[]>
): SubmitItem[] {
  return cartItems
    .map((item) => {
      const portions=parsePos118PortionLineKey(item.lineKey);
      const selectedIngredientIds = selectedCustomerIngredientOptions(item, customerIngredientChoices[item.lineKey])
        .map((option) => option.ingredient_id);
      return {
        product_id: String(item.id ?? "").trim(),
        quantity: Number(item.quantity),
        note: portions ? null : buildCustomerIngredientNote(item, selectedIngredientIds),
        selected_ingredient_ids: portions ? [] : selectedIngredientIds,
        ...(portions ? {ingredient_portions:portions,quoted_unit_price:item.price} : {})
      };
    })
    .filter((item) => item.product_id && Number.isFinite(item.quantity) && item.quantity > 0)
    .map((item) => ({
      product_id: item.product_id,
      quantity: Math.max(1, Math.min(99, Math.trunc(item.quantity))),
      note: item.note,
      selected_ingredient_ids: item.selected_ingredient_ids,
      ...("ingredient_portions" in item ? {ingredient_portions:item.ingredient_portions,quoted_unit_price:item.quoted_unit_price} : {})
    }));
}

function buildSubmitFingerprint(items: SubmitItem[]) {
  return JSON.stringify(
    items
      .map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity,
        note: item.note ?? null,
        selected_ingredient_ids: [...(item.selected_ingredient_ids ?? [])].sort(),
        ingredient_portions:item.ingredient_portions,quoted_unit_price:item.quoted_unit_price
      }))
      .sort((left, right) => {
        if (left.product_id === right.product_id) return (left.note ?? "").localeCompare(right.note ?? "");
        return left.product_id.localeCompare(right.product_id);
      })
  );
}

function hasExistingSubmittedFoodOrder(menu: MenuResponse["data"] | null) {
  if (!menu) return false;
  if (menu.has_submitted_food_order) return true;
  return ["queued", "preparing", "completed", "served"].includes(String(menu.order_status ?? "").toLowerCase());
}

function isClosedMenu(menu: MenuResponse["data"] | null) {
  if (!menu) return false;
  const bill = String(menu.bill_status ?? "").toLowerCase();
  const order = String(menu.order_status ?? "").toLowerCase();
  return ["paid", "closed", "cleared", "cancelled"].includes(bill) || ["paid", "closed", "cleared", "cancelled"].includes(order);
}

function isClosedOrderResponse(response: Response, body: { error?: { code?: string } } | null) {
  const code = body?.error?.code;
  return code === "table_order_link_expired" || code === "table_order_not_available" || code === "expired_token" || code === "qr_expired" || response.status === 410;
}

export function TableOrderMobile({ token }: { token: string }) {
  const [menu, setMenu] = useState<MenuResponse["data"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState(ALL_CATEGORY);
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [cartOpen, setCartOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serviceSubmitting, setServiceSubmitting] = useState<ServiceRequestAction | null>(null);
  const [successOrderNo, setSuccessOrderNo] = useState<string | null>(null);
  const [hasSubmittedFoodOrder, setHasSubmittedFoodOrder] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [submittedOpen, setSubmittedOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [cashSelected, setCashSelected] = useState(false);
  const [transferSelected, setTransferSelected] = useState(false);
  const [checkoutDetails, setCheckoutDetails] = useState<CheckoutDetails | null>(null);
  const [checkoutRequested, setCheckoutRequested] = useState(false);
  const [ingredientPickerProduct, setIngredientPickerProduct] = useState<MenuProduct | null>(null);
  const [ingredientPickerQuantity, setIngredientPickerQuantity] = useState(1);
  const [ingredientPickerSelection, setIngredientPickerSelection] = useState<string[]>([]);
  const [ingredientPickerPortions,setIngredientPickerPortions] = useState<Pos118Portion[]>([]);
  const [customerIngredientChoices, setCustomerIngredientChoices] = useState<Record<string, string[]>>({});
  const [linkClosed, setLinkClosed] = useState(false);
  const categoriesRef = useRef<HTMLElement | null>(null);
  const linkClosedToastShownRef = useRef(false);
  const clientIdRef = useRef<string | null>(null);
  const submitInFlightRef = useRef<{ requestId: string; fingerprint: string } | null>(null);
  const checkoutRequestInFlightRef = useRef<string | null>(null);
  const checkoutRequestRetryRef = useRef<string | null>(null);
  const submitRetryRef = useRef<{ requestId: string; fingerprint: string } | null>(null);
  const apiUrl = useMemo(() => `/api/table-order/${encodeURIComponent(token)}`, [token]);
  const statusUrl = useMemo(() => `${apiUrl}?view=status`, [apiUrl]);

  useEffect(() => { clientIdRef.current = getTableOrderClientId(token); setCheckoutRequested(false); checkoutRequestInFlightRef.current = null; checkoutRequestRetryRef.current = null; }, [token]);

  const tableOrderHeaders = useCallback((headers?: HeadersInit): HeadersInit => ({
    ...(headers ?? {}),
    "x-table-order-client-id": clientIdRef.current ?? "anonymous"
  }), []);

  const showLinkClosedPopup = useCallback((detail = LINK_PAID_DETAIL) => {
    setLinkClosed(true);
    setCart({});
    setCartOpen(false);
    setCheckoutOpen(false);
    setCheckoutRequested(false);
    setSubmittedOpen(false);
    setCheckoutDetails(null);
    setError(null);
    if (linkClosedToastShownRef.current) return;
    linkClosedToastShownRef.current = true;
    setToast({ kind: "error", title: LINK_CLOSED_MESSAGE, detail });
  }, []);

  const applyMenuData = useCallback((nextMenu: NonNullable<MenuResponse["data"]>) => {
    setMenu(nextMenu);
    setHasSubmittedFoodOrder(hasExistingSubmittedFoodOrder(nextMenu));
    setError(null);
    if (isClosedMenu(nextMenu)) {
      showLinkClosedPopup(LINK_PAID_DETAIL);
      return;
    }
    setLinkClosed(false);
    linkClosedToastShownRef.current = false;
  }, [showLinkClosedPopup]);

  const applyStatusData = useCallback((nextState: NonNullable<MenuResponse["data"]>) => {
    setMenu((current) => {
      const merged = current ? { ...current, ...nextState, categories: current.categories ?? [], products: current.products ?? [] } : nextState;
      setHasSubmittedFoodOrder(hasExistingSubmittedFoodOrder(merged));
      if (isClosedMenu(merged)) showLinkClosedPopup(LINK_PAID_DETAIL);
      else {
        setError(null);
        setLinkClosed(false);
        linkClosedToastShownRef.current = false;
      }
      return merged;
    });
  }, [showLinkClosedPopup]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), MENU_LOAD_TIMEOUT_MS);
    setLoading(true);
    setError(null);
    setLinkClosed(false);
    linkClosedToastShownRef.current = false;
    void fetch(apiUrl, { cache: "no-store", headers: tableOrderHeaders(), signal: controller.signal })
      .then(async (response) => {
        const body = (await readJson<MenuResponse>(response)) ?? {};
        if (!response.ok || !body.data) {
          if (isClosedOrderResponse(response, body)) showLinkClosedPopup();
          throw new Error(publicOrderErrorMessage(response, body, "ไม่สามารถโหลดเมนูได้"));
        }
        applyMenuData(body.data);
      })
      .catch((loadError) => {
        if ((loadError as { name?: string }).name === "AbortError") setError("โหลดเมนูไม่สำเร็จ ระบบใช้เวลานานเกินไป กรุณาสแกน QR ใหม่");
        else setError(loadError instanceof Error ? loadError.message : "ไม่สามารถโหลดเมนูได้");
      })
      .finally(() => { window.clearTimeout(timeout); setLoading(false); });
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [apiUrl, applyMenuData, showLinkClosedPopup, tableOrderHeaders]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    if (!menu || linkClosed) return;
    let cancelled = false;
    let inFlight = false;
    const pollMs = hasSubmittedFoodOrder || menu.has_submitted_food_order
      ? MENU_STATUS_FAST_POLL_MS
      : MENU_STATUS_IDLE_POLL_MS;
    const refresh = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden" || submitting || serviceSubmitting) return;
      inFlight = true;
      try {
        const result = await fetchJsonWithTimeout<MenuResponse>(statusUrl, { cache: "no-store", headers: tableOrderHeaders() }, MENU_LOAD_TIMEOUT_MS);
        if (!cancelled && result.response.ok && result.body?.data) applyStatusData(result.body.data);
        else if (!cancelled && isClosedOrderResponse(result.response, result.body)) showLinkClosedPopup();
      } catch (refreshError) {
        if ((refreshError as { name?: string }).name !== "AbortError") console.warn("[table-order-mobile] refresh failed", refreshError);
      } finally { inFlight = false; }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const interval = window.setInterval(() => void refresh(), pollMs);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [applyStatusData, hasSubmittedFoodOrder, linkClosed, menu, serviceSubmitting, showLinkClosedPopup, statusUrl, submitting, tableOrderHeaders]);

  const isRestaurant = menu?.restaurant_variant_ordering === true;
  useEffect(() => {
    if (!isRestaurant || (!submittedOpen && !checkoutOpen) || linkClosed) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy || !active || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const result = await fetchJsonWithTimeout<{ data?: CheckoutDetails; error?: { code?: string; message?: string } }>(
          `${apiUrl}?view=checkout&transfer=${checkoutOpen ? "1" : "0"}`,
          { cache: "no-store", headers: tableOrderHeaders() }, SUBMIT_TIMEOUT_MS);
        if (active && isClosedOrderResponse(result.response, result.body)) showLinkClosedPopup();
        else if (active) setCheckoutDetails(result.response.ok ? result.body?.data ?? null : null);
      } catch { if (active) setCheckoutDetails(null); }
      finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    window.addEventListener("focus", refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [apiUrl, checkoutOpen, isRestaurant, linkClosed, showLinkClosedPopup, submittedOpen, tableOrderHeaders]);

  const matchedCheckoutRevision = Boolean(checkoutDetails?.bill_revision && checkoutDetails.bill_revision === menu?.server_revision && menu?.bill_status === "pending_payment");
  const cashierCheckoutMethod = matchedCheckoutRevision ? checkoutDetails?.cashier_method : null;
  const canOrder = menu?.can_order !== false && !linkClosed;
  const orderingLocked = menu?.can_order === false && !linkClosed;
  const submittedItems = useMemo(() => menu?.submitted_summary?.items ?? [], [menu?.submitted_summary?.items]);
  const hasRecommendedProducts = useMemo(() => (menu?.products ?? []).some((product) => product.is_recommended === true), [menu?.products]);
  const categoryOptions = useMemo(() => {
    const regularCategories = mergeCategoryNames(menu?.categories ?? []).filter((category) => category !== RECOMMENDED_CATEGORY);
    const ordered = menu?.restaurant_variant_ordering && menu.menu_order ? applyPos118CategoryOrder(regularCategories, menu.menu_order.categories) : regularCategories;
    return [ALL_CATEGORY, ...(hasRecommendedProducts ? [RECOMMENDED_CATEGORY] : []), ...ordered];
  }, [hasRecommendedProducts, menu?.categories, menu?.restaurant_variant_ordering, menu?.menu_order]);

  useEffect(() => {
    if (menu && !categoryOptions.includes(activeCategory)) setActiveCategory(ALL_CATEGORY);
  }, [activeCategory, categoryOptions, menu]);

  const selectCategory = useCallback((category: string, button?: HTMLButtonElement | null) => {
    setActiveCategory(category);
    button?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, []);

  const handleCategoryWheel = useCallback((event: WheelEvent<HTMLElement>) => {
    const container = categoriesRef.current;
    if (!container || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    container.scrollLeft += event.deltaY;
  }, []);

  const filteredProducts = useMemo(() => {
    const text = search.trim().toLowerCase();
    const filtered = (menu?.products ?? []).filter((product) => {
      const matchesCategory =
        activeCategory === ALL_CATEGORY ||
        (activeCategory === RECOMMENDED_CATEGORY ? product.is_recommended === true : product.category === activeCategory);
      return matchesCategory && (!text || product.name.toLowerCase().includes(text));
    });
    const order = menu?.restaurant_variant_ordering ? menu.menu_order?.products[activeCategory === ALL_CATEGORY ? "all" : activeCategory] ?? [] : [];
    return applyPos118ProductOrder(filtered,order);
  }, [activeCategory, menu?.products, menu?.restaurant_variant_ordering, menu?.menu_order, search]);

  const catalog = useMemo(() => new Map((menu?.products ?? []).map((product) => [product.id, product])), [menu?.products]);
  const restaurantVariants = menu?.restaurant_variant_ordering === true;
  const generatedZoneNumber = restaurantVariants ? /^Z[0-9a-f]{8}-(\d+)$/.exec(menu?.table_code ?? "")?.[1] : null;
  const displayedTable = generatedZoneNumber ? (menu?.table_name || generatedZoneNumber) : menu?.table_code;
  const cartItems = useMemo(() => Object.entries(cart).flatMap(([lineKey, quantity]) => {
    const product = catalog.get(tableQrProductId(lineKey));
    const portions=parsePos118PortionLineKey(lineKey);
    const extra=portions && product?.pos118_portion_rates ? quotePos118Portions(product.pos118_portion_rates,portions) : null;
    return product && quantity > 0 ? [{ ...product, price:product.price+(extra??0), quantity, lineKey }] : [];
  }), [cart, catalog]);

  const pickerRemaining = ingredientPickerProduct ? Math.max(0, productMaxQuantity(ingredientPickerProduct) - tableQrProductQuantity(cart, ingredientPickerProduct.id)) : 0;
  const pickerRates=restaurantVariants ? ingredientPickerProduct?.pos118_portion_rates : undefined;
  const pickerExtra=pickerRates ? quotePos118Portions(pickerRates,ingredientPickerPortions) : null;
  const cartCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const cartTotal = cartItems.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const canRequestCheckout = hasSubmittedFoodOrder || Boolean(successOrderNo) || hasExistingSubmittedFoodOrder(menu);

  function changeQuantity(lineKey: string, delta: number) {
    if (submitting || serviceSubmitting || !canOrder) return;
    const productId = tableQrProductId(lineKey);
    const product = catalog.get(productId);
    if (!product) return;
    if (delta > 0 && !productAvailable(product)) {
      setToast({ kind: "warning", title: "เมนูนี้สต๊อกไม่เพียงพอ", detail: product.name });
      return;
    }
    setCart((current) => {
      const maximum = productMaxQuantity(product);
      const nextQuantity = tableQrLineQuantity(current, lineKey, delta, maximum);
      const next = { ...current };
      if (nextQuantity === 0) delete next[lineKey];
      else next[lineKey] = nextQuantity;
      return next;
    });
  }

  function addProduct(product: MenuProduct) {
    if (submitting || serviceSubmitting || !canOrder) return;
    const options = product.customer_ingredient_options ?? [];
    if (product.customer_ingredient_selection_enabled && options.length > 0 && (restaurantVariants || (cart[product.id] ?? 0) === 0)) {
      const selectionMax = customerIngredientSelectionMax(product);
      setIngredientPickerQuantity(1);
      setIngredientPickerPortions([]);
      setIngredientPickerProduct(product);
      setIngredientPickerSelection(restaurantVariants ? [] : (customerIngredientChoices[product.id] ?? []).slice(0, selectionMax));
      return;
    }
    changeQuantity(product.id, 1);
  }

  function closeIngredientPicker() {
    setIngredientPickerProduct(null);
    setIngredientPickerPortions([]);
    setIngredientPickerQuantity(1);
    setIngredientPickerSelection([]);
  }

  function confirmIngredientPicker() {
    if (!ingredientPickerProduct) return;
    const productId = ingredientPickerProduct.id;
    const selectionMax = customerIngredientSelectionMax(ingredientPickerProduct);
    const cleanSelection = pickerRates ? ingredientPickerPortions.map(p=>p.ingredient_id) : ingredientPickerSelection.slice(0, selectionMax);
    if (pickerRates && pickerExtra===null) return;
    if (!pickerRates && restaurantVariants && isPos118ChoiceProduct(productId) && cleanSelection.length !== 1) {
      setToast({ kind: "warning", title: "กรุณาเลือกเส้น 1 ชนิดต่อชาม" });
      return;
    }
    const quantity = restaurantVariants ? Math.min(ingredientPickerQuantity, pickerRemaining) : 1;
    if (quantity < 1) return;
    const lineKey = pickerRates ? pos118PortionLineKey(productId,ingredientPickerPortions) : restaurantVariants ? tableQrVariantKey(productId, cleanSelection) : productId;
    setCustomerIngredientChoices((current) => ({ ...current, [lineKey]: cleanSelection }));
    closeIngredientPicker();
    changeQuantity(lineKey, quantity);
  }

  function removeItem(productId: string) {
    if (submitting || serviceSubmitting) return;
    setCart((current) => { const next = { ...current }; delete next[productId]; return next; });
    setCustomerIngredientChoices((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
  }

  const submitPost = useCallback((payload: unknown, requestId: string) => fetchJsonWithTimeout<SubmitResponse>(apiUrl, {
    method: "POST",
    headers: tableOrderHeaders({ "Content-Type": "application/json", "x-idempotency-key": requestId }),
    body: JSON.stringify(payload)
  }, SUBMIT_TIMEOUT_MS), [apiUrl, tableOrderHeaders]);

  async function submitOrder() {
    if (!menu || submitting || serviceSubmitting || cartItems.length === 0) return;
    if (!canOrder) return showLinkClosedPopup();
    const unavailable = cartItems.find((item) => {
      const portions=parsePos118PortionLineKey(item.lineKey);
      return !productAvailable(item) || tableQrProductQuantity(cart,item.id)>productMaxQuantity(item) ||
        (portions && (!item.pos118_portion_rates || quotePos118Portions(item.pos118_portion_rates,portions)===null));
    });
    if (unavailable) {
      setToast({ kind: "warning", title: "สต๊อกเมนูเปลี่ยนแปลง", detail: `${unavailable.name} กรุณาเลือกใหม่` });
      return;
    }
    const baseItems = buildSubmitItems(cartItems, customerIngredientChoices);
    const hasPortions=menu.pos118_portion_contract === true || baseItems.some(item=>item.ingredient_portions);
    const items = hasPortions ? baseItems.map(item=>({...item,quoted_unit_price:item.quoted_unit_price??catalog.get(item.product_id)?.price})) : baseItems;
    if (!items.length) {
      setToast({ kind: "warning", title: "ยังไม่มีรายการอาหาร", detail: "กรุณาเลือกอาหารอย่างน้อย 1 รายการ" });
      return;
    }
    const fingerprint = buildSubmitFingerprint(items);
    if (submitInFlightRef.current?.fingerprint === fingerprint) return;
    const retry = submitRetryRef.current;
    const requestId = retry?.fingerprint === fingerprint ? retry.requestId : buildRequestId();
    submitRetryRef.current = { requestId, fingerprint };
    submitInFlightRef.current = { requestId, fingerprint };
    setSubmitting(true);
    setError(null);
    setToast(null);
    try {
      const { response, body } = await submitPost({ action: "order", request_id: requestId, note: null, items }, requestId);
      if (!response.ok || !body?.data) {
        if (isClosedOrderResponse(response, body)) return showLinkClosedPopup();
        throw new Error(publicOrderErrorMessage(response, body, "ไม่สามารถส่งรายการได้ กรุณาลองใหม่หรือติดต่อพนักงาน"));
      }
      const orderNo = body.data.order_no ?? "-";
      if (submitRetryRef.current?.requestId === requestId) submitRetryRef.current = null;
      setSuccessOrderNo(orderNo);
      if (restaurantVariants) { setCheckoutRequested(false); checkoutRequestRetryRef.current = null; }
      setHasSubmittedFoodOrder(true);
      setCart({});
      setCustomerIngredientChoices({});
      setCartOpen(false);
      const kitchenPendingReview = body.data.kitchen_pending_review === true || body.data.review_status === "pending_pos_review";
      setToast(kitchenPendingReview
        ? { kind: "success", title: "ส่งรายการให้พนักงานแล้ว", detail: "กรุณารอร้านยืนยันรายการ" }
        : { kind: "success", title: "ส่งรายการเข้าครัวแล้ว", detail: `เลขบิล ${orderNo} · หากต้องการแก้ไขรายการที่ส่งแล้ว กรุณาเรียกพนักงาน` });
      const refreshed = await fetchJsonWithTimeout<MenuResponse>(statusUrl, { cache: "no-store", headers: tableOrderHeaders() }, MENU_LOAD_TIMEOUT_MS).catch(() => null);
      if (refreshed?.response.ok && refreshed.body?.data) applyStatusData(refreshed.body.data);
    } catch (submitError) {
      const detail =
        (submitError as { name?: string }).name === "AbortError"
          ? "ระบบใช้เวลานานเกินไป กรุณาลองใหม่"
          : submitError instanceof Error
            ? submitError.message
            : "กรุณาลองใหม่";
      setError(null);
      setToast({ kind: "error", title: "ส่งรายการไม่สำเร็จ", detail });
    } finally {
      if (submitInFlightRef.current?.requestId === requestId) submitInFlightRef.current = null;
      setSubmitting(false);
    }
  }

  async function submitServiceRequest(action: ServiceRequestAction) {
    if (!menu || submitting || serviceSubmitting) return;
    const scopedCheckout = restaurantVariants && action === "request_checkout";
    if (scopedCheckout && checkoutRequestInFlightRef.current) return;
    if (action === "request_checkout" && !canRequestCheckout) {
      setToast({ kind: "warning", title: "กรุณาส่งรายการอาหารก่อน", detail: "เมื่อส่งอาหารแล้วจึงแจ้งชำระบิลได้" });
      return;
    }
    setServiceSubmitting(action);
    setError(null);
    setToast(null);
    const requestId = (scopedCheckout ? checkoutRequestRetryRef.current : null) ?? buildRequestId();
    if (scopedCheckout) { checkoutRequestInFlightRef.current = requestId; checkoutRequestRetryRef.current = requestId; }
    try {
      const { response, body } = await submitPost({ action, request_id: requestId, note: null }, requestId);
      if (!response.ok || !body?.data) {
        if (isClosedOrderResponse(response, body)) return showLinkClosedPopup();
        throw new Error(publicOrderErrorMessage(response, body, "ส่งคำขอไม่สำเร็จ"));
      }
      if (scopedCheckout && checkoutRequestRetryRef.current === requestId) checkoutRequestRetryRef.current = null;
      if (action === "request_checkout") setCheckoutRequested(true);
      setToast({ kind: "success", title: action === "call_staff" ? "เรียกพนักงานแล้ว กรุณารอสักครู่" : "แจ้งต้องการชำระบิลแล้ว", detail: `โต๊ะ ${displayedTable ?? menu.table_code}` });
    } catch (submitError) {
      const detail =
        (submitError as { name?: string }).name === "AbortError"
          ? "ระบบใช้เวลานานเกินไป กรุณาลองใหม่"
          : submitError instanceof Error
            ? submitError.message
            : "กรุณาลองใหม่";
      setError(null);
      setToast({ kind: "error", title: "ส่งคำขอไม่สำเร็จ", detail });
    } finally {
      if (scopedCheckout && checkoutRequestInFlightRef.current === requestId) checkoutRequestInFlightRef.current = null;
      setServiceSubmitting(null);
    }
  }

  function openCheckout() {
    if (cartCount > 0) {
      setToast({ kind: "warning", title: "กรุณาส่งรายการในตะกร้าก่อนชำระเงิน" });
      return;
    }
    setSubmittedOpen(false);
    setCheckoutDetails(null);
    setCashSelected(false);
    setTransferSelected(false);
    setCheckoutOpen(true);
    // POS-118: notify the cashier on the request itself, before selecting a method.
    if (restaurantVariants && canOrder && !checkoutRequested) void submitServiceRequest("request_checkout");
  }

  function requestCash() {
    setCashSelected(true);
    setTransferSelected(false);
    if (canOrder && !checkoutRequested) void submitServiceRequest("request_checkout");
  }

  function requestTransfer() {
    setCashSelected(false);
    setTransferSelected(true);
    if (canOrder && !checkoutRequested) void submitServiceRequest("request_checkout");
  }

  if (loading) return <main className={styles.statePage}><span className={styles.spinner} /><p>กำลังเปิดเมนูของโต๊ะ...</p></main>;
  if (!menu) return <main className={styles.statePage}>{toast ? <div className={`${styles.toast} ${styles[`toast${toast.kind}`]}`}><strong>{toast.title}</strong>{toast.detail ? <span>{toast.detail}</span> : null}</div> : null}<strong>ไม่สามารถสั่งอาหารผ่านลิงก์นี้ได้</strong>{!linkClosed ? <p>{error || "QR อาจหมดอายุหรือโต๊ะปิดบิลแล้ว กรุณาติดต่อพนักงาน"}</p> : null}</main>;

  return (
    <main className={restaurantVariants ? `${styles.page} ${styles.restaurantMenu}` : styles.page}>
      {restaurantVariants ? <>
        <header className={styles.restaurantHeader}>
          <span className={styles.restaurantWordmark}>Cpi<span>POS</span></span>
          <span className={styles.restaurantTable}>โต๊ะ {displayedTable ?? menu.table_code}</span>
        </header>
        <div className={styles.restaurantStore}>
          <img src={menu.store_logo_url || "/brand/cpipos-symbol-transparent.png"} alt="" onError={(event) => { if (!event.currentTarget.src.endsWith("/brand/cpipos-symbol-transparent.png")) event.currentTarget.src = "/brand/cpipos-symbol-transparent.png"; }} />
          <h1>{menu.store_name}</h1>
        </div>
      </> : <header className={styles.hero}>
        <div><p className={styles.brand}>{menu.store_name}</p><h1>สั่งอาหารที่โต๊ะ {displayedTable ?? menu.table_code}</h1><p>{menu.branch_name}{menu.table_name ? ` · ${menu.table_name}` : ""}</p></div>
        {submittedItems.length > 0 ? (
          <button
            type="button"
            className={styles.submittedHistoryButton}
            onClick={() => setSubmittedOpen(true)}
            aria-label={`ดูรายการที่ส่งแล้ว ${menu.submitted_summary?.item_count ?? 0} รายการ`}
            title="ดูรายการที่ส่งแล้ว"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M6 2h12v20l-3-2-3 2-3-2-3 2V2Z" />
              <path d="M9 7h6M9 11h6M9 15h4" />
            </svg>
            <span>{menu.submitted_summary?.item_count ?? 0}</span>
          </button>
        ) : null}
        <span className={styles.tableBadge}>{displayedTable ?? menu.table_code}</span>
      </header>}

      <section className={styles.controls}>
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ค้นหาเมนู" aria-label="ค้นหาเมนูอาหาร" />
        <nav ref={categoriesRef} className={styles.categories} aria-label="ประเภทอาหาร" onWheel={handleCategoryWheel}>
          {categoryOptions.map((category) => <button key={category} type="button" className={activeCategory === category ? styles.activeCategory : ""} aria-pressed={activeCategory === category} onClick={(event) => selectCategory(category, event.currentTarget)}>{category}</button>)}
        </nav>
      </section>

      {orderingLocked ? <div className={styles.lockedNotice}><strong>โต๊ะนี้กำลังชำระเงิน</strong><span>ระบบล็อกการสั่งเพิ่มแล้ว กรุณาติดต่อพนักงาน</span></div> : null}
      {error && !linkClosed ? <div className={styles.alert}>{error}</div> : null}
      {toast ? <div className={`${styles.toast} ${styles[`toast${toast.kind}`]}`} role="status"><strong>{toast.title}</strong>{toast.detail ? <span>{toast.detail}</span> : null}</div> : null}

      <section className={styles.menuGrid} aria-label="รายการอาหาร">
        {filteredProducts.map((product, index) => {
          const quantity = tableQrProductQuantity(cart, product.id);
          const hasChoices = restaurantVariants && product.customer_ingredient_selection_enabled && (product.customer_ingredient_options?.length ?? 0) > 0;
          const available = productAvailable(product);
          const productImage = product.thumbnail_url || product.image_url;
          return <article className={`${styles.productCard} ${!available ? styles.productCardUnavailable : ""}`} key={product.id}>
            <button type="button" className={styles.productPickButton} onClick={() => addProduct(product)} disabled={submitting || Boolean(serviceSubmitting) || !canOrder || !available} aria-label={available ? `เพิ่ม ${product.name} ลงตะกร้า` : `${product.name} สต๊อกไม่เพียงพอ`}>
              <div className={`${styles.productVisual} ${styles[`tone${index % 5}`]}`}>{productImage ? <img src={productImage} alt="" loading="lazy" decoding="async" style={{ width: "100%", height: "100%", display: "block", objectFit: "cover" }} /> : <span>{productMark(product.name)}</span>}</div>
              <div className={styles.productBody}><p className={styles.productCategory}>{product.category}</p>{product.is_recommended ? <span className={styles.recommendedBadge}>แนะนำ</span> : null}<h2>{product.name}</h2><strong>{money(product.price)}</strong>{hasChoices ? <small className={styles.choiceHint}>เลือกเส้น / ตัวเลือก</small> : null}{!available ? <small className={styles.stockNotice}>สต๊อกไม่เพียงพอ</small> : null}</div>
            </button>
            <div className={styles.productActions}>{hasChoices && quantity === 0 ? <button type="button" className={styles.chooseButton} disabled={submitting || Boolean(serviceSubmitting) || !canOrder || !available} onClick={() => addProduct(product)}>เลือกเส้น / ตัวเลือก</button> : <div className={styles.stepper}>
              <button type="button" onClick={() => { if (hasChoices) setCartOpen(true); else changeQuantity(product.id, -1); }} disabled={quantity === 0 || submitting || Boolean(serviceSubmitting)}>−</button>
              <span>{quantity}</span>
              <button type="button" onClick={() => addProduct(product)} disabled={submitting || Boolean(serviceSubmitting) || !canOrder || !available || quantity >= productMaxQuantity(product)}>+</button>
            </div>}</div>
          </article>;
        })}
      </section>
      {filteredProducts.length === 0 ? <p className={styles.empty}>ไม่พบเมนูที่ค้นหา</p> : null}

      <section className={styles.cartSheet} aria-label="ตะกร้าสั่งอาหาร">
        <div className={styles.cartSummary}><span>{cartCount} รายการในตะกร้า</span><strong>{restaurantVariants ? "" : "ยอดชำระ "}{money(cartTotal)}</strong></div>
        <div className={restaurantVariants ? `${styles.serviceActions} ${styles.restaurantActions}` : styles.serviceActions}>
          <button type="button" onClick={() => void submitServiceRequest("call_staff")} disabled={submitting || Boolean(serviceSubmitting) || !canOrder}>{serviceSubmitting === "call_staff" ? "กำลังเรียก..." : "เรียกพนักงาน"}</button>
          <button type="button" onClick={() => restaurantVariants ? openCheckout() : void submitServiceRequest("request_checkout")} disabled={submitting || Boolean(serviceSubmitting) || (restaurantVariants ? linkClosed : !canOrder) || !canRequestCheckout}>{serviceSubmitting === "request_checkout" ? "กำลังแจ้ง..." : restaurantVariants ? "ขอชำระเงิน" : "ต้องการชำระบิล"}</button>
          {restaurantVariants ? <button type="button" onClick={() => { setCheckoutDetails(null); setSubmittedOpen(true); }} disabled={!submittedItems.length || linkClosed}>ดูบิล {menu.submitted_summary?.item_count ?? 0}</button> : null}
        </div>
        <button type="button" className={styles.cartOpenButton} onClick={() => setCartOpen(true)} disabled={cartCount === 0 || submitting || Boolean(serviceSubmitting)}>ดูรายการตะกร้า ({cartCount})</button>
      </section>

      {cartOpen ? <div className={styles.cartModalBackdrop} role="presentation" onMouseDown={() => setCartOpen(false)}><section className={styles.cartModal} role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <header className={styles.cartModalHead}><div><strong>รายการก่อนส่งเข้าครัว</strong><span>{cartCount} รายการ</span></div><button type="button" onClick={() => setCartOpen(false)}>×</button></header>
        <div className={styles.cartRows}>{cartItems.map((item) => {
          const portions=parsePos118PortionLineKey(item.lineKey);
          const selectedNames = portions ? portions.map(p=>{const name=item.customer_ingredient_options?.find(o=>o.ingredient_id===p.ingredient_id)?.name??"";return name+(p.quantity>1?" ×"+p.quantity:"");}) : selectedCustomerIngredientOptions(item, customerIngredientChoices[item.lineKey]).map((option) => option.name);
          return <article className={styles.cartRow} key={item.lineKey}><div className={styles.cartRowMeta}>{restaurantVariants && (item.thumbnail_url || item.image_url) ? <img className={styles.cartThumb} src={item.thumbnail_url || item.image_url || ""} alt="" /> : null}<strong>{item.name}</strong>{selectedNames.length > 0 ? <small>{restaurantVariants ? "ตัวเลือก: " : "ท็อปปิ้ง: "}{selectedNames.join(", ")}</small> : null}<span>{money(item.price * item.quantity)}</span></div><div className={styles.cartRowControls}><div className={styles.stepper}><button type="button" onClick={() => changeQuantity(item.lineKey, -1)}>−</button><span>{item.quantity}</span><button type="button" onClick={() => changeQuantity(item.lineKey, 1)} disabled={!productAvailable(item) || tableQrProductQuantity(cart, item.id) >= productMaxQuantity(item)}>+</button></div><button type="button" className={styles.deleteItemButton} onClick={() => removeItem(item.lineKey)}>ลบ</button></div></article>;
        })}</div>
        <footer className={styles.cartModalFooter}><span>ยอดชำระ</span><strong>{money(cartTotal)}</strong><button type="button" className={styles.submitButton} onClick={() => void submitOrder()} disabled={submitting || cartCount === 0 || !canOrder}>{submitting ? "กำลังส่งรายการ..." : restaurantVariants ? "ยืนยันและส่งเข้าครัว" : "ยืนยันสั่งอาหาร"}</button><button type="button" className={styles.keepShoppingButton} onClick={() => setCartOpen(false)} disabled={submitting}>เลือกเมนูต่อ</button></footer>
      </section></div> : null}

      {submittedOpen ? (
        <div className={styles.submittedModalBackdrop} role="presentation" onMouseDown={() => setSubmittedOpen(false)}>
          <section className={styles.submittedModal} role="dialog" aria-modal="true" aria-label="รายการที่ส่งแล้ว" onMouseDown={(event) => event.stopPropagation()}>
            <header className={styles.submittedModalHead}>
              <div><strong>{restaurantVariants ? "สรุปบิล" : "รายการที่ส่งแล้ว"}</strong><span>{restaurantVariants ? "ยังไม่ชำระเงิน · " : ""}{menu.submitted_summary?.item_count ?? 0} รายการ</span></div>
              <button type="button" onClick={() => setSubmittedOpen(false)} aria-label="ปิด">×</button>
            </header>
            {restaurantVariants ? <div className={styles.restaurantStore}><img src={menu.store_logo_url || "/brand/cpipos-symbol-transparent.png"} alt="" onError={(event) => { if (!event.currentTarget.src.endsWith("/brand/cpipos-symbol-transparent.png")) event.currentTarget.src = "/brand/cpipos-symbol-transparent.png"; }} /><h1>{menu.store_name}</h1></div> : null}
            <div className={styles.submittedModalRows}>
              {submittedItems.map((item, index) => {
                const cancelled = item.status === "cancelled";
                const quantity = cancelled ? item.cancelled_quantity ?? item.quantity : item.quantity;
                return (
                  <div className={cancelled ? `${styles.submittedModalRow} ${styles.submittedModalRowCancelled}` : styles.submittedModalRow} key={`${item.product_id}-${index}`}>
                    <span>{item.name} {"\u00d7"} {quantity}{cancelled ? " \u0e22\u0e01\u0e40\u0e25\u0e34\u0e01\u0e41\u0e25\u0e49\u0e27" : ""}</span><strong>{cancelled ? "\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01" : money(item.line_total)}</strong>
                  </div>
                );
              })}
            </div>
            <footer className={styles.submittedModalFooter}>
              {restaurantVariants && checkoutDetails ? <>
                <div><span>ยอดรวมก่อนส่วนลด</span><b>{money(checkoutDetails.subtotal)}</b></div>
                <div><span>ส่วนลด</span><b className={styles.discount}>−{money(checkoutDetails.discount)}</b></div>
                {checkoutDetails.tax > 0 ? <div><span>ภาษี</span><b>{money(checkoutDetails.tax)}</b></div> : null}
              </> : null}
              <div className={restaurantVariants ? styles.billTotal : ""}><span>{restaurantVariants ? "ยอดสุทธิ" : "รวมรายการที่ส่งแล้ว"}</span><strong>{money(restaurantVariants && checkoutDetails ? checkoutDetails.total : menu.submitted_summary?.total_amount ?? 0)}</strong></div>
              {restaurantVariants ? <button type="button" onClick={openCheckout} disabled={!canRequestCheckout || linkClosed}>ขอชำระเงิน</button> : null}
              <p>รายการที่ยืนยันแล้วแก้ไขหรือลบจากมือถือไม่ได้ หากต้องการแก้ไขกรุณาเรียกพนักงาน</p>
              <button type="button" onClick={() => setSubmittedOpen(false)}>ปิด</button>
            </footer>
          </section>
        </div>
      ) : null}

      {restaurantVariants && checkoutOpen ? (
        <div className={styles.submittedModalBackdrop} role="presentation" onMouseDown={() => { setCheckoutOpen(false); setCheckoutDetails(null); }}>
          <section className={`${styles.submittedModal} ${styles.checkoutModal}`} role="dialog" aria-modal="true" aria-label="ขอชำระเงิน" onMouseDown={(event) => event.stopPropagation()}>
            <header className={styles.submittedModalHead}><div><strong>ขอชำระเงิน</strong><span>โต๊ะ {displayedTable ?? menu.table_code} · ยังไม่ชำระเงิน</span></div><button type="button" aria-label="ปิด" onClick={() => { setCheckoutOpen(false); setCheckoutDetails(null); }}>×</button></header>
            <div className={styles.paymentContent}>
              <div className={styles.billTotal}><span>ยอดสุทธิ</span><strong>{money(checkoutDetails?.total ?? menu.submitted_summary?.total_amount ?? 0)}</strong></div>
              {cashierCheckoutMethod === "cash" || (cashSelected && cashierCheckoutMethod !== "bank_transfer") ? <>
                <p role="status">ชำระเงินสดกับพนักงานที่เคาน์เตอร์ รอพนักงานยืนยันรับเงิน</p>
                {cashierCheckoutMethod !== "cash" ? <button className={styles.keepShoppingButton} onClick={requestTransfer}>เปลี่ยนเป็นโอนเงิน</button> : null}
              </> : !transferSelected && cashierCheckoutMethod !== "bank_transfer" ? <>
                <button className={styles.chooseButton} onClick={requestTransfer}>โอนเงิน / สแกน QR</button>
                <button className={styles.keepShoppingButton} onClick={requestCash}>ชำระเงินสดกับพนักงาน</button>
              </> : <>
                {checkoutDetails?.qr_url && checkoutDetails.transfer_state === "ready" && cashierCheckoutMethod === "bank_transfer" ?
                  <><img className={styles.paymentQr} src={checkoutDetails.qr_url} referrerPolicy="no-referrer" alt="QR พร้อมเพย์ร้านค้า" onError={() => setCheckoutDetails(null)} />
                    <p>{checkoutDetails.qr_static ? "กรุณากรอกยอดตามบิลและตรวจสอบชื่อผู้รับก่อนโอน" : "สแกน QR และตรวจสอบชื่อผู้รับและยอดก่อนโอน"}</p></>
                  : <p role="status">{checkoutDetails?.transfer_state === "unavailable" ? "QR ชำระเงินไม่พร้อม กรุณาติดต่อพนักงาน" : "รอพนักงานเลือกชำระเงินโอนที่หน้าขาย QR จะแสดงอัตโนมัติ"}</p>}
                <p className={styles.paymentNotice}>การสแกนหรือโอนเงินไม่ถือว่าชำระสำเร็จ พนักงานหน้าขายต้องตรวจสอบและกดยืนยันรับเงินเท่านั้น</p>
              </>}
              {serviceSubmitting === "request_checkout" ? <p role="status">กำลังแจ้งพนักงาน...</p> : checkoutRequested ? <p role="status">แจ้งพนักงานแล้ว</p> : null}
              {canOrder && !serviceSubmitting ? <button className={styles.keepShoppingButton} onClick={() => void submitServiceRequest("request_checkout")}>แจ้งพนักงานอีกครั้ง</button> : null}
            </div>
            <footer className={styles.submittedModalFooter}><button type="button" onClick={() => { setCheckoutOpen(false); setCheckoutDetails(null); }}>ปิด</button></footer>
          </section>
        </div>
      ) : null}

      {ingredientPickerProduct ? (
        <div className={styles.ingredientPickerBackdrop} role="presentation" onMouseDown={closeIngredientPicker}>
          <section className={styles.ingredientPicker} role="dialog" aria-modal="true" aria-label={`เลือกวัตถุดิบ ${ingredientPickerProduct.name}`} onMouseDown={(event) => event.stopPropagation()}>
            <header className={styles.ingredientPickerHead}>
              <div><strong>{restaurantVariants ? "เลือกเส้น / ตัวเลือกอาหาร" : "เลือกท็อปปิ้ง"}</strong><span>{ingredientPickerProduct.name}</span></div>
              <button type="button" onClick={closeIngredientPicker} aria-label="ปิด">×</button>
            </header>
            {restaurantVariants ? <div className={styles.pickerProduct}>{ingredientPickerProduct.image_url || ingredientPickerProduct.thumbnail_url ? <img src={ingredientPickerProduct.image_url || ingredientPickerProduct.thumbnail_url || ""} alt="" /> : null}<div><strong>{ingredientPickerProduct.name}</strong><b>{money(ingredientPickerProduct.price)}</b></div></div> : null}
            <p className={styles.ingredientPickerHint}>{pickerRates ? "เลือกจำนวนเส้นต่อชาม · ส่วนแรกฟรี ส่วนเพิ่มคิดราคาตามร้าน" : Number(ingredientPickerProduct.customer_ingredient_selection_max ?? 0) > 0 ? `เลือกได้สูงสุด ${customerIngredientSelectionMax(ingredientPickerProduct)} อย่าง · ฟรี ไม่เพิ่มราคา` : "เลือกได้ตามต้องการ · ไม่มีการเพิ่มราคาและไม่มีการแก้จำนวนสูตร"}</p>
            <div className={pickerRates ? `${styles.ingredientPickerOptions} ${styles.portionPickerOptions}` : styles.ingredientPickerOptions}>
              {(ingredientPickerProduct.customer_ingredient_options ?? []).map((option) => {
                if(pickerRates){
                  const quantity=ingredientPickerPortions.find(p=>p.ingredient_id===option.ingredient_id)?.quantity??0;
                  const inc=changePos118Portions(pickerRates,ingredientPickerPortions,option.ingredient_id,1);
                  const dec=changePos118Portions(pickerRates,ingredientPickerPortions,option.ingredient_id,-1);
                  return <div className={`${quantity?styles.ingredientPickerOptionSelected:styles.ingredientPickerOption} ${styles.portionPickerOption}`} key={option.ingredient_id}><span>{option.name}</span><div className={styles.stepper}><button type="button" aria-label={"ลด "+option.name} disabled={dec===ingredientPickerPortions} onClick={()=>setIngredientPickerPortions(dec)}>−</button><span>{quantity}</span><button type="button" aria-label={"เพิ่ม "+option.name} disabled={inc===ingredientPickerPortions} onClick={()=>setIngredientPickerPortions(inc)}>+</button></div></div>;
                }
                const checked = ingredientPickerSelection.includes(option.ingredient_id);
                const selectionMax = customerIngredientSelectionMax(ingredientPickerProduct);
                const singleNoodle = restaurantVariants && isPos118ChoiceProduct(ingredientPickerProduct.id) && selectionMax === 1;
                const limitReached = !singleNoodle && selectionMax > 0 && ingredientPickerSelection.length >= selectionMax;
                return (
                  <label className={checked ? styles.ingredientPickerOptionSelected : styles.ingredientPickerOption} key={option.ingredient_id}>
                    <input
                      type={singleNoodle ? "radio" : "checkbox"}
                      name={singleNoodle ? "noodle-choice" : undefined}
                      checked={checked}
                      disabled={!checked && limitReached}
                      onChange={(event) => {
                        setIngredientPickerSelection((current) => {
                          if (!event.target.checked) return current.filter((id) => id !== option.ingredient_id);
                          if (singleNoodle) return [option.ingredient_id];
                          const next = Array.from(new Set([...current, option.ingredient_id]));
                          if (selectionMax > 0 && next.length > selectionMax) {
                            setToast({ kind: "warning", title: `เลือกท็อปปิ้งได้สูงสุด ${selectionMax} อย่าง` });
                            return current;
                          }
                          return next;
                        });
                      }}
                    />
                    <span>{option.name}</span>
                  </label>
                );
              })}
            </div>
            {restaurantVariants ? <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"12px 16px",gap:12}}>
              <strong>จำนวนชาม</strong>
              <div className={styles.stepper}>
                <button type="button" aria-label="ลดจำนวนชาม" disabled={ingredientPickerQuantity <= 1} onClick={() => setIngredientPickerQuantity(n => Math.max(1,n-1))}>−</button>
                <span>{Math.min(ingredientPickerQuantity, pickerRemaining)}</span>
                <button type="button" aria-label="เพิ่มจำนวนชาม" disabled={ingredientPickerQuantity >= pickerRemaining} onClick={() => setIngredientPickerQuantity(n => Math.min(pickerRemaining,n+1))}>+</button>
              </div>
            </div> : null}
            <footer className={styles.ingredientPickerFooter}>
              <button type="button" onClick={closeIngredientPicker}>ยกเลิก</button>
              <button type="button" className={styles.ingredientPickerConfirm} disabled={restaurantVariants && (pickerRemaining < 1 || (pickerRates ? pickerExtra===null : isPos118ChoiceProduct(ingredientPickerProduct.id) && ingredientPickerSelection.length !== 1))} onClick={confirmIngredientPicker}>เพิ่มลงตะกร้า{restaurantVariants ? ` ${money((ingredientPickerProduct.price + (pickerExtra??0)) * Math.min(ingredientPickerQuantity, pickerRemaining))}` : ""}</button>
            </footer>
          </section>
        </div>
      ) : null}

      {submitting ? <div className={styles.processing}><div><span className={styles.spinner} /><strong>กำลังส่งรายการเข้าระบบ POS</strong><p>กรุณาอย่าปิดหน้านี้</p></div></div> : null}
      {serviceSubmitting ? <div className={styles.processing}><div><span className={styles.spinner} /><strong>{serviceSubmitting === "call_staff" ? "กำลังเรียกพนักงาน" : "กำลังแจ้งต้องการชำระบิล"}</strong><p>กรุณารอสักครู่</p></div></div> : null}
    </main>
  );
}
