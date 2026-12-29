"use client";

import { useEffect } from "react";
import { RW_WINDOWS_SCAN_EVENT, RW_LATE_SUFFIX_MS, RW_SCAN_IDLE_MS, RW_MAX_WAITING_SCANS, rwCheckoutReady } from "@/lib/retail-wholesale/windows-scan-bridge";
import { SUPHALAK_WHOLESALE_OPEN_EVENT, isSuphalakWholesaleShortcut } from "@/lib/retail-wholesale/suphalak-wholesale";
import { openSuphalakWholesaleScanDialog } from "@/components/pos/suphalak-wholesale-scan-dialog";
import { containsThaiProductText, isSuphalakCounterScope } from "@/lib/retail-wholesale/suphalak-counter-scope";
import { focusRetailScanner } from "@/lib/retail-wholesale/scanner-focus";
import { SUPHALAK_SCAN_STOCK_NOTICE_EVENT, SUPHALAK_SCAN_STOCK_QUEUE_EVENT } from "@/lib/retail-wholesale/suphalak-stock-alert";
import { rwKeyboardAction, rwWindowsKeyboardEnabled, type RwKeyboardStage } from "@/lib/retail-wholesale/windows-checkout-keyboard";
import { formatSalesMoney, normalizeSalesCurrency } from "@/lib/pos-money";
import { generalSaleUi, type GeneralSaleLanguage } from "@/lib/pos-general-sale-i18n";
import { POS_MODE_FEATURES } from "@/lib/pos-feature-map";
import { isAuthorizedOpticalRetailMode } from "@/lib/pos-sales-modes";
import { asciiKeyFromScannerCode, validatedGroceryScanQuantity, retailQuantityShortcut, stepRetailScanQuantity, shouldResetRetailScanQuantity } from "@/lib/grocery-scan-input";
import {
  buildGeneralSaleCartTableRows,
  buildGeneralSaleCartTableSignature,
  parseGeneralSaleCartStorage,
  parseGeneralSaleSalesSnapshot
} from "@/lib/pos-general-sale-cart-table";
import {
  GENERAL_SALE_ADD_PRODUCT_EVENT,
  GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT,
  GENERAL_SALE_LAST_SCANNED_EVENT,
  type GeneralSaleLastScannedProduct,
  GENERAL_SALE_CHECKOUT_BASE_MODE,
  GENERAL_SALE_ACTIVATE_BASE_MODE_EVENT,
  OPTICAL_ACTIVATE_BASE_MODE_EVENT,
  OPTICAL_DEACTIVATE_BASE_MODE_EVENT,
  OPTICAL_ACTIVE_ROOT_ATTRIBUTE,
  POS_STARTUP_MODE_REQUEST_EVENT,
  POS_STARTUP_MODE_RESULT_EVENT,
  type PosStartupModeRequest,
  type PosStartupModeResult,
  GENERAL_SALE_LAYOUT_ATTRIBUTE,
  GENERAL_SALE_LAYOUT_STORAGE_KEY,
  GENERAL_SALE_MODE_ID,
  GENERAL_SALE_ROOT_ATTRIBUTE,
  normalizeGeneralSaleScanCode,
  type GeneralSaleAddProductRequest,
  type GeneralSaleAddProductResult,
  type GeneralSaleLookupProduct
} from "@/lib/pos-general-sale-mode";

type Lang = GeneralSaleLanguage;
type PosFeaturesResponse = {
  data?: {
    features?: Record<string, boolean>;
    sales_modes?: { general_sale?: boolean; optical_retail?: boolean };
    is_custom?: boolean;
    retail_wholesale?: boolean;
    tenant_id?: string;
    branch_id?: string;
    is_internal_test_full?: boolean;
  } | null;
};
type ProductLookupResponse = {
  data?: {
    product?: GeneralSaleLookupProduct;
  } | null;
  error?: {
    code?: string;
    message?: string;
  } | null;
};

const MODE_SELECTOR_QUERY = ".posui-mode-selector";
const MODE_SWITCH_BUTTON_QUERY = ".posui-mode-switch-button";
const OPTICAL_HANDLER_READY_ATTRIBUTE = "data-pos-optical-handler-ready";
const MODE_GRID_QUERY = ".posui-mode-selector__grid";
const MODE_ATTRIBUTE = "data-pos-sale-mode";
const MODE_ENHANCED_ATTRIBUTE = "data-pos-mode-preferences-enhanced";
const PRODUCT_GRID_WRAP_QUERY = ".posui-product-grid-wrap";
const GENERAL_SALE_BUTTON_ATTRIBUTE = "data-pos-general-sale-mode-button";
const OPTICAL_BUTTON_ATTRIBUTE = "data-pos-optical-retail-mode-button";
const OPTICAL_MODE_ID = "optical_retail";
const GENERAL_SALE_SCANNER_ATTRIBUTE = "data-pos-general-sale-scanner";
const GENERAL_SALE_TABLE_ATTRIBUTE = "data-pos-general-sale-cart-table";
const GENERAL_SALE_STYLE_ID = "cpipos-general-sale-table-only-style";
const POS_TAKEAWAY_CART_STORAGE_KEY = "pos_sales_cart_v012";
const POS_SALES_SNAPSHOT_STORAGE_KEY = "pos_sales_snapshot_v001";
const CART_MUTATED_EVENT = "cpipos:pos-cart-mutated";
const CART_BRIDGE_TIMEOUT_MS = 1800;
const CART_RENDER_DELAY_MS = 48;
const MAX_QUEUED_SCANS = 25;
const OPTICAL_SCAN_IDLE_MS = 75;
const OPTICAL_MANUAL_IDLE_MS = 260;
const OPTICAL_SCAN_KEY_INTERVAL_MS = 85;
const PRODUCT_LOOKUP_TIMEOUT_MS = 5200;


function createTextElement(tag: "p" | "span" | "strong" | "small", className: string, text: string) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function createRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `sd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function formatMoney(value: number): string {
  return formatSalesMoney(value, normalizeSalesCurrency(
    document.documentElement.getAttribute("data-pos-store-currency")
  ));
}

function addLookupProductToReactCart(product: GeneralSaleLookupProduct, quantity = 1, rw = false): Promise<GeneralSaleAddProductResult["status"] | "timeout"> {
  return new Promise((resolve) => {
    const requestId = createRequestId();
    let settled = false;

    const finish = (status: GeneralSaleAddProductResult["status"] | "timeout") => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT, onResult as EventListener);
      resolve(status);
    };

    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<GeneralSaleAddProductResult>).detail;
      if (!detail || detail.requestId !== requestId) return;
      finish(detail.status);
    };

    const timeoutId = window.setTimeout(() => finish("timeout"), CART_BRIDGE_TIMEOUT_MS);
    window.addEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT, onResult as EventListener);
    const detail: GeneralSaleAddProductRequest = { requestId, product, quantity };
    window.dispatchEvent(new CustomEvent<GeneralSaleAddProductRequest>(rw ? RW_WINDOWS_SCAN_EVENT : GENERAL_SALE_ADD_PRODUCT_EVENT, { detail }));
    // The RW owner acknowledges synchronously after committing the cart. If
    // absent, fail immediately rather than stalling the queue for 1.8s.
    if (rw && !settled) finish("timeout");
  });
}

function ensureGeneralSaleStyles() {
  if (document.getElementById(GENERAL_SALE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = GENERAL_SALE_STYLE_ID;
  style.textContent = `
    [${GENERAL_SALE_TABLE_ATTRIBUTE}="1"] { display: none; }
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] .posui-category-col,
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] .posui-topbar-category-slot,
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] ${PRODUCT_GRID_WRAP_QUERY} { display: none !important; }
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] .posui-cart-col .posui-cart-items,
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] .posui-cart-col .posui-cart-empty { display: none !important; }
    html[${GENERAL_SALE_ROOT_ATTRIBUTE}="${GENERAL_SALE_MODE_ID}"] [${GENERAL_SALE_TABLE_ATTRIBUTE}="1"] { display: grid; }
    .cpipos-sd-table { min-width: 0; gap: 10px; border: 1px solid #dbe7e3; border-radius: 14px; background: #fff; overflow: hidden; }
    .cpipos-sd-table__summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; background: #f0fdf4; border-bottom: 1px solid #d1fae5; }
    .cpipos-sd-table__summary p { margin: 0; color: #065f46; font-size: 13px; font-weight: 800; }
    .cpipos-sd-table__summary strong { color: #ea580c; font-size: 18px; font-weight: 900; }
    .cpipos-sd-table__scroll { width: 100%; overflow: auto; max-height: min(58vh, 620px); overscroll-behavior: contain; }
    .cpipos-sd-table table { width: 100%; min-width: 1150px; border-collapse: collapse; table-layout: fixed; }
    .cpipos-sd-table th { position: sticky; top: 0; z-index: 1; padding: 10px 8px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; color: #334155; font-size: 12px; font-weight: 900; text-align: left; }
    .cpipos-sd-table td { padding: 10px 8px; border-bottom: 1px solid #eef2f7; color: #0f172a; font-size: 13px; vertical-align: middle; }
    .cpipos-sd-table tbody tr:last-child td { border-bottom: 0; }
    .cpipos-sd-table__index { width: 50px; text-align: center !important; }
    .cpipos-sd-table__sku { width: 230px; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 800; overflow-wrap: anywhere; word-break: break-word; white-space: normal; }
    .cpipos-sd-table__category { width: 145px; min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
    .cpipos-sd-table__name { width: auto; min-width: 220px; font-weight: 800; }
    .cpipos-sd-table__name small { display: block; margin-top: 3px; color: #64748b; font-weight: 600; }
    .cpipos-sd-table__qty { width: 150px; }
    .cpipos-sd-table__money { width: 125px; text-align: right !important; font-variant-numeric: tabular-nums; }
    .cpipos-sd-table__actions { width: 70px; text-align: center !important; }
    .cpipos-sd-qty { display: inline-grid; grid-template-columns: 34px minmax(42px, auto) 34px; align-items: center; border: 1px solid #cbd5e1; border-radius: 9px; overflow: hidden; background: #fff; }
    .cpipos-sd-qty button { width: 34px; height: 32px; border: 0; background: #f8fafc; color: #0f172a; font-size: 18px; font-weight: 900; cursor: pointer; }
    .cpipos-sd-qty span { padding: 0 8px; text-align: center; font-weight: 900; font-variant-numeric: tabular-nums; }
    .cpipos-sd-delete { width: 34px; height: 32px; border: 1px solid #fecaca; border-radius: 8px; background: #fff7f7; color: #dc2626; font-weight: 900; cursor: pointer; }
    .cpipos-sd-scan-quantity { display: flex; align-items: center; gap: 6px; }
    .cpipos-sd-scan-quantity input { width: 76px; min-width: 0; appearance: textfield; -moz-appearance: textfield; }
    .cpipos-sd-scan-quantity input::-webkit-inner-spin-button, .cpipos-sd-scan-quantity input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    .cpipos-sd-scan-step { display: inline-flex; align-items: center; justify-content: center; width: 46px; min-height: 44px; border: 1px solid #cbd5e1; border-radius: 9px; background: #fff; color: #0f172a; font-size: 24px; line-height: 1; font-weight: 800; cursor: pointer; touch-action: manipulation; }
    .cpipos-sd-scan-step[data-delta="1"] { color: #047857; border-color: #86efac; background: #f0fdf4; }
    .cpipos-sd-scan-step:active { transform: translateY(1px); }
    .cpipos-sd-scan-step:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    .cpipos-sd-table__empty { padding: 54px 20px; color: #64748b; font-size: 14px; font-weight: 800; text-align: center; }
    [${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"] [data-tone="error"] { color: #dc2626; }
    [${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"] [data-tone="success"] { color: #047857; }
    [${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"] [data-tone="pending"] { color: #0369a1; }

    /* Optical card layout responds to the actual CART WIDTH, not window pixels.
       On tablets the payment sidebar can leave <700px for the cart even when
       the app window is 1200px wide. Other POS modes do not use this query. */
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table {
      container-type: inline-size;
      container-name: optical-cart;
    }
    /* Only CUSTOM Optical. Restaurant/retail tables retain their original structure. */
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__scroll {
      /* Keep all five Optical columns visible at once; scrolling remains vertical. */
      width: 100%; min-width: 0; overflow-x: hidden; overflow-y: auto;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table table {
      width: 100%; min-width: 0; max-width: 100%; table-layout: fixed;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table th,
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table td {
      min-width: 0; max-width: 100%; box-sizing: border-box; overflow-wrap: anywhere;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__money {
      white-space: nowrap; overflow: hidden; text-overflow: clip;
      font-variant-numeric: tabular-nums;
    }
    /* Fixed-size quantity control frees space for name and original-price accuracy.
       Optical only: ordinary POS and other CUSTOM carts must not change. */
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__name { width: auto; min-width: 0; overflow-wrap: anywhere; }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__name strong {
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
      line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; line-height: 1.35;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__qty { width: 104px; }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__money { width: clamp(74px, 15%, 110px); }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__actions { width: 40px; }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-qty {
      width: 104px; max-width: 100%;
      grid-template-columns: 34px minmax(28px, 1fr) 34px;
      border-radius: 8px;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-qty button {
      width: 34px; height: 32px; min-width: 0; font-size: 16px;
      touch-action: manipulation;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-qty span {
      min-width: 0; padding: 0 2px; font-size: 12px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-qty button:focus-visible,
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-delete:focus-visible {
      outline: 2px solid #2563eb; outline-offset: 2px;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__scroll { max-height: min(54vh, 520px); }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table th,
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table td { padding: 8px 4px; font-size: clamp(10px, .96vw, 13px); }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__summary { padding: 9px 11px; gap: 6px; }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-body { grid-template-columns: minmax(0, 1fr) clamp(235px, 26vw, 288px); gap: 8px; }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-catalog-col,
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cart-col { min-width: 0; }
    /* At under 820px of USABLE CART SPACE each item becomes a 2-line card.
       Product / Qty / Unit price / Total / Delete are all shown. This avoids
       clipping monetary values and is safer than hiding horizontal overflow. */
    @container optical-cart (max-width: 820px) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__scroll {
        overflow-x: hidden;
        overflow-y: auto;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table table,
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody {
        display: block; width: 100%; min-width: 0; max-width: 100%;
        box-sizing: border-box; table-layout: auto;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table thead,
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table colgroup {
        display: none;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody {
        padding: 6px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody tr {
        display: grid; min-width: 0;
        grid-template-columns: 104px minmax(0, 1fr) minmax(0, 1fr) 40px;
        grid-template-areas: "name name name remove" "qty unit total total";
        gap: 5px 8px;
        align-items: center;
        padding: 8px;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        background: #fff;
        margin-bottom: 6px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody tr:last-child {
        margin-bottom: 0;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody td {
        display: block; width: auto !important; max-width: none; min-width: 0;
        padding: 0 !important; border: 0;
        overflow: visible; font-size: 12px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-table__name {
        grid-area: name; font-size: 12px; line-height: 1.4;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-table__qty {
        grid-area: qty;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody td:nth-child(3) {
        grid-area: unit; text-align: right !important;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody td:nth-child(4) {
        grid-area: total; text-align: right !important;
        color: #0f766e; font-weight: 800;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-table__money {
        white-space: normal; overflow: visible;
        word-break: normal; overflow-wrap: anywhere;
        font-variant-numeric: tabular-nums;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-table__money::before {
        content: attr(data-optical-money-label);
        display: block;
        margin-bottom: 1px;
        color: #64748b;
        font-size: 10px;
        font-weight: 500;
        line-height: 1.2;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-table__actions {
        grid-area: remove; text-align: right !important;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-qty {
        width: 100px;
        grid-template-columns: 32px minmax(24px, 1fr) 32px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody .cpipos-sd-qty button {
        width: 32px; height: 32px;
      }
    }
    /* Very narrow cart widths (e.g. window snapping / small WebViews) keep
       all monetary values in a separate row rather than squashing text. */
    @container optical-cart (max-width: 365px) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody tr {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 40px;
        grid-template-areas:
          "name name remove"
          "qty qty qty"
          "unit total total";
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table tbody td:nth-child(3) {
        text-align: left !important;
      }
    }

    /* Optical review/cash modals must remain reachable above the software keyboard
       on compact 8.5-inch landscape tablets; payment logic is unchanged. */
    @media (max-height: 760px) and (orientation: landscape) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-payment-modal-backdrop { padding: 6px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-payment-modal--cash,
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-payment-modal--review-bill {
        max-height: calc(100dvh - 12px); overflow-y: auto; overscroll-behavior: contain;
        padding: 10px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cash-layout {
        grid-template-columns: minmax(0, 1fr) minmax(175px, 215px); gap: 8px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cash-keypad__key { min-height: 40px; font-size: 20px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cash-keypad__grid { gap: 5px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-payment-modal--review-bill .posui-payment-modal__items { max-height: 28vh; overflow-y: auto; }
    }
    /* Compact landscape tablet: checkout stays reachable without scrolling through
       secondary actions. Only Optical CUSTOM gets this reordered presentation. */
    @media (max-height: 650px) and (orientation: landscape) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cart-panel__header { min-height: 42px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-payment-panel"] {
        display: flex !important; flex-direction: column; gap: 5px !important;
        padding: 5px !important; max-height: 100%; overflow-y: auto;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-payment-panel"] > div:first-child p {
        padding: 6px 8px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-primary-actions"] {
        order: 1; gap: 5px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-primary-actions"] button {
        min-height: 42px; padding: 6px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-bill-actions"] {
        order: 2; gap: 5px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-pending-actions"] {
        order: 3; gap: 5px;
      }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-bill-actions"] button,
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] [data-testid="pos-optical-pending-actions"] button {
        min-height: 44px; padding: 5px; font-size: 11px;
      }
    }
    @media (max-width: 1080px) and (orientation: landscape) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-body { grid-template-columns: minmax(0, 1fr) 240px; gap: 6px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__name { width: auto; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__qty { width: 104px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__money { width: clamp(74px, 15%, 96px); }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__actions { width: 40px; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table th,
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table td { padding: 7px 3px; font-size: 11px; }
    }
    @media (max-width: 740px), (max-width: 980px) and (orientation: portrait) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-body { display: flex; flex-direction: column; overflow-y: auto; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .posui-cart-col { height: auto; min-height: fit-content; flex: none; }
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__scroll { max-height: 48vh; }
    }
    @media (max-width: 900px) {
      .cpipos-sd-table__summary { align-items: flex-start; flex-direction: column; }
    }
    /* Optical only: allow horizontal access to long product details. */
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__scroll {
      overflow-x: auto !important; scroll-behavior: smooth; overscroll-behavior-x: contain;
    }
    html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table__name .cpipos-sd-table__optical-sku {
      display: block; margin-top: 4px; font-size: 11px;
      color: #065f46; font-weight: 700; overflow-wrap: anywhere; user-select: text;
    }
    @container optical-cart (min-width: 821px) {
      html[${OPTICAL_ACTIVE_ROOT_ATTRIBUTE}="1"] .cpipos-sd-table table { min-width: 890px; max-width: none; }
    }
  `;
  document.head.appendChild(style);
}

export function PosGeneralSaleTableController({ lang = "th" }: { lang?: Lang }) {
  useEffect(() => {
    let destroyed = false;
    let accessResolved = false;
    let accessSequence = 0;
    let latestSelector: HTMLElement | null = null;
    let generalSaleAllowed = false;
    let retailWholesale = false;
    let rwKeyboardGrantCurrent = false;
    let suphalakCounter = false;
    let wholesaleUiEnabled = false;
    let closeWholesaleDialog: (()=>void)|null = null;
    let openWholesaleDialog: (()=>void)|null = null;
    const onWholesaleOpen = () => openWholesaleDialog?.();
    const generalModeLabel = () => retailWholesale ? (lang === "th" ? "ค้าปลีก–ค้าส่ง (RW)" : lang === "lo" ? "ຂາຍຍ່ອຍ–ຂາຍສົ່ງ (RW)" : "Retail & Wholesale (RW)") : generalSaleUi[lang].generalMode;
    let opticalAllowed = false;
    let generalSaleActive = false;
    let opticalActive = false;
    let pendingStartupMode: PosStartupModeRequest | null = null;
    let processingStartupRequestId: string | null = null;
    let pendingStartupRetryCount = 0;
    let pendingStartupRetryTimer: number | null = null;
    let scannerPanel: HTMLElement | null = null;
    let scannerInput: HTMLInputElement | null = null;
    let rwNameMode = false;
    let rwNameRequest: AbortController | null = null;
    let scannerSubmit: HTMLButtonElement | null = null;
    let scannerStatus: HTMLElement | null = null;
    let scannerNeedsInitialFocus = false;
    let tableHost: HTMLElement | null = null;
    let tableRenderTimer: number | null = null;
    let reconcileFrame: number | null = null;
    let lastTableSignature = "";
    let scanBusy = false;
    let opticalAutoScanTimer: number | null = null;
    let opticalBillScanTimer: number | null = null;
    let opticalLastKeyAt = 0;
    let opticalFastKeyCount = 0;
    let opticalPastedCode = false;
    let groceryScanTimer: number | null = null;
    let groceryLastKeyAt = 0;
    let groceryFastKeyCount = 0;
    let rwLetterTimer: number | null = null;
    let rwCheckoutQuietUntil = 0;
    const clearRwLetterTimer = () => {
      if (rwLetterTimer !== null) window.clearTimeout(rwLetterTimer);
      rwLetterTimer = null;
    };
    let quantityRevision = 0;
    const scanQueue: Array<{ code: string; quantity: number; quantityRevision: number }> = [];
    let stockScanPaused = false;
    let stockScanResumeRequested = false;
    const lookupProductsById = new Map<string, GeneralSaleLookupProduct>();
    const copy = generalSaleUi[lang];

    const rwWindowsScannerMode = () => !destroyed && rwWindowsKeyboardEnabled({
      authorized: accessResolved && generalSaleAllowed && retailWholesale,
      active: generalSaleActive, optical: opticalActive,
      reactMode: document.querySelector(".posui-sales-topbar")?.getAttribute("data-pos-react-sales-mode") ?? null,
      visible: document.visibilityState === "visible", platform: navigator.platform, userAgent: navigator.userAgent
    });
    const rwWindowsShortcutsEnabled = () => rwKeyboardGrantCurrent && rwWindowsScannerMode();
    const rwCashNoticeSelector = 'div.fixed.inset-0[class~="z-[220]"]';
    const isRwCashNotice = (node:HTMLElement) => node.matches(rwCashNoticeSelector) &&
      /^(แจ้งเตือนการชำระเงิน|Payment notice)$/i.test(node.querySelector("h3")?.textContent?.trim()??"");
    const visibleRwDialogs = () => Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open], .posui-mode-selector-backdrop, [data-testid="pos-startup-mode-gate"], '+rwCashNoticeSelector))
      .filter(node => node.getClientRects().length > 0 && (!node.matches(rwCashNoticeSelector) || isRwCashNotice(node)));
    const clickRwButton = (button: HTMLButtonElement | null | undefined) => {
      if (!button || button.disabled || button.getAttribute("aria-disabled") === "true" || button.getClientRects().length === 0) return;
      button.click();
    };
    const rwSalesActionButton = (action: string) => {
      const group = document.querySelector('[data-testid="pos-grocery-bill-actions"]');
      const labels = {hold:["พักบิล","Hold bill"],held:["บิลพัก","Held bills"],member:["สมาชิก","Member"],discount:["ส่วนลด","Discount"],drawer:["เปิดลิ้นชัก","Open drawer"]};
      if (!(action in labels)) return null;
      const names = labels[action as keyof typeof labels];
      const buttons = Array.from(group?.querySelectorAll<HTMLButtonElement>("button") ?? [])
        .filter(button => names.includes(button.querySelector("span:last-child")?.textContent?.trim() ?? ""));
      return buttons.length === 1 ? buttons[0] : null;
    };
    // Only known dismiss controls; never click an arbitrary primary/cancel-sale button.
    const rwPopupCloseButton = (dialog: HTMLElement) => {
      const selectors = [".posui-btn--review-close", ".posui-transfer-modal__close",
        ".posui-mode-selector__close", ".posui-held-modal__header > button",
        ".posui-pin-modal__close", ".posui-cart-drawer__header > button",
        ".posui-menu-manager__header > button",
        ".posui-stock-alert__actions > button"];
      for (const selector of selectors) {
        const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>(selector)).filter(b=>b.getClientRects().length>0);
        if (buttons.length === 1) return buttons[0];
        if (buttons.length > 1) return null;
      }
      // Ordinary payment/receipt/member headers can have multiple actions;
      // only a uniquely identified close label is safe, never confirm/apply.
      const dismiss = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).filter(b=>
        b.getClientRects().length>0 && /^(ปิด|ปิดหน้าต่าง|ปิด POP UP|Close|ປິດ|x|×)$/i.test(b.textContent?.trim()??""));
      if (dismiss.length === 1) return dismiss[0];
      if (isRwCashNotice(dialog)) {
        const ok = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).filter(b=>
          b.getClientRects().length>0 && /^(ตกลง|OK)$/i.test(b.textContent?.trim()??""));
        if (ok.length === 1) return ok[0];
      }
      return null;
    };
    let rwShiftTarget: { modal: HTMLElement; code: string } | null = null;
    const resetRwShift = () => { rwShiftTarget = null; };
    const onRwCheckoutKey = (event: KeyboardEvent) => {
      clearRwLetterTimer();
      if (event.key !== "Shift" || event.ctrlKey || event.altKey || event.metaKey) resetRwShift();
      // G is reserved for wholesale only on the exact entitled counter.
      // An isolated letter opens the scanner; a following HID character
      // cancels the timer so G-prefixed SKU bursts are preserved.
      if (suphalakCounter && wholesaleUiEnabled && rwKeyboardGrantCurrent &&
          generalSaleActive && !opticalActive && !event.defaultPrevented &&
          isSuphalakWholesaleShortcut(event,rwWindowsScannerMode())) {
        const field = scannerInput;
        const active = document.activeElement;
        const wholesaleButton = () => document.querySelector<HTMLButtonElement>('[data-testid="pos-suphalak-wholesale-scan"]');
        const eligible = () => !destroyed && document.visibilityState === "visible" &&
          suphalakCounter && wholesaleUiEnabled && rwKeyboardGrantCurrent && generalSaleActive && !opticalActive &&
          !rwNameMode && !closeWholesaleDialog && !visibleRwDialogs().length &&
          !scanBusy && !scanQueue.length && groceryScanTimer === null &&
          Boolean(field?.isConnected && wholesaleButton()?.isConnected && !wholesaleButton()?.disabled && wholesaleButton()?.getClientRects().length);
        if (!field || !eligible() || field.value.trim() || event.repeat) return;
        if (active === field) {
          const expected = asciiKeyFromScannerCode(event.code,event.key,event.shiftKey) ?? event.key;
          rwLetterTimer = window.setTimeout(() => {
            rwLetterTimer = null;
            if (!eligible() || document.activeElement !== field || field.value !== expected) return;
            field.value = "";
            groceryFastKeyCount = 0;
            clickRwButton(wholesaleButton());
          },180);
        } else if (active === document.body || active === document.documentElement || active?.closest('[data-testid="pos-grocery-bill-actions"]')) {
          event.preventDefault(); event.stopPropagation();
          clickRwButton(wholesaleButton());
        }
        return; // Do not invoke the legacy G = held-bill shortcut in this scope.
      }
      if (!rwWindowsShortcutsEnabled() || event.defaultPrevented) { resetRwShift(); return; }
      const dialogs = visibleRwDialogs();
      if (event.key === "Escape" && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && dialogs.length) {
        // Never close an underlying window while a PIN/other overlay is on top.
        const hit = document.elementFromPoint(window.innerWidth / 2,window.innerHeight / 2);
        const top = hit ? dialogs.filter(node=>node.contains(hit)).at(-1) : null;
        const close = top && rwPopupCloseButton(top);
        if (close) {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) { clickRwButton(close); scannerNeedsInitialFocus = true; }
        }
        return;
      }
      if (dialogs.length > 1) return; // PIN, errors and other overlays retain their own keyboard behavior.
      const dialog = dialogs[0];
      const active = document.activeElement;
      if (dialog) {
        const modal = dialog.querySelector<HTMLElement>(".posui-payment-modal");
        const stage: RwKeyboardStage | null = modal?.classList.contains("posui-payment-modal--review-bill") ? "review"
          : modal?.classList.contains("posui-payment-modal--cash") && !modal.classList.contains("posui-discount-popup") && modal.querySelector(".posui-btn--cash-confirm") ? "cash"
          : modal?.classList.contains("posui-payment-modal--transfer-qr-only") ? "transfer" : null;
        if (!stage || !modal) return;
        const action = rwKeyboardAction(stage, event);
        if (!action) return;
        // Enter must activate an explicitly focused control, not silently confirm payment.
        // Global confirm is available only from neutral focus (e.g. the modal itself).
        if (action.type === "confirm" && active?.closest("button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[contenteditable]:not([contenteditable=false])")) return;
        // Never hijack typed references, PINs, file inputs or other forms.
        if (active?.matches("input,textarea,select,[contenteditable]:not([contenteditable=false])") && active !== scannerInput && action.type !== "close") return;
        if (action.type === "notice") {
          // Only a standalone Shift press/release prints; Shift+Tab or
          // Shift+any other key never triggers a notice.
          if (!event.repeat) rwShiftTarget = { modal, code: event.code };
          return;
        }
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        let button: HTMLButtonElement | null | undefined;
        if (action.type === "digit") button = Array.from(modal.querySelectorAll<HTMLButtonElement>(".posui-cash-keypad__key")).find(key => key.textContent?.trim() === action.value);
        else if (action.type === "clear" || action.type === "delete") button = modal.querySelectorAll<HTMLButtonElement>(".posui-cash-keypad__foot .posui-cash-keypad__cmd")[action.type === "clear" ? 0 : 1];
        else if (action.type === "close") button = modal.querySelector<HTMLButtonElement>(stage === "review" ? ".posui-btn--review-close" : stage === "cash" ? ".posui-payment-modal__header button" : ".posui-transfer-modal__close");
        else if (action.type === "cancel") button = modal.querySelector<HTMLButtonElement>(stage === "review" ? ".posui-btn--review-cancel" : ".posui-btn--cash-cancel");
        else if (action.type === "cash") button = modal.querySelector<HTMLButtonElement>(".posui-btn--review-cash");
        else if (action.type === "transfer") button = modal.querySelector<HTMLButtonElement>(".posui-btn--review-transfer");
        else if (action.type === "confirm") button = modal.querySelector<HTMLButtonElement>(stage === "transfer" ? ".posui-btn--transfer-confirm" : ".posui-btn--cash-confirm");
        clickRwButton(button);
        return;
      }
      if (rwNameMode && active === scannerInput) return;
      const action = rwKeyboardAction("sales", event);
      if (!action) return;
      // Enter activates the focused sales control normally. Only the scanner
      // or neutral page focus may invoke the global checkout shortcut.
      if (action.type === "checkout" && active !== scannerInput && active?.closest("button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[contenteditable]:not([contenteditable=false])")) return;
      // A solitary shortcut letter is deferred briefly in the focused scanner:
      // an incoming second character or HID terminator cancels it and preserves the SKU.
      // Never route an Enter suffix to checkout while a scan is pending or settling.
      if (!scannerInput?.isConnected || (active !== scannerInput && active !== document.body && active !== document.documentElement && !active?.closest("[data-testid=\"pos-grocery-bill-actions\"]"))) return;
      if (scannerInput.value.trim()) return;
      if (action.type !== "checkout" && active === scannerInput) {
        if (event.repeat || scanBusy || scanQueue.length || groceryScanTimer !== null) return;
        const field = scannerInput;
        const expected = asciiKeyFromScannerCode(event.code,event.key,event.shiftKey) ?? event.key;
        if (expected.length !== 1) return;
        rwLetterTimer = window.setTimeout(() => {
          rwLetterTimer = null;
          if (!rwWindowsShortcutsEnabled() || visibleRwDialogs().length || document.activeElement !== field ||
              !field.isConnected || field.value !== expected || scanBusy || scanQueue.length || groceryScanTimer !== null) return;
          const button = rwSalesActionButton(action.type);
          if (!button || button.disabled || button.getAttribute("aria-disabled")==="true" || !button.getClientRects().length) return;
          field.value = "";
          groceryFastKeyCount = 0;
          clickRwButton(button);
          scannerNeedsInitialFocus = true;
        }, 180);
        return;
      }
      event.preventDefault(); event.stopPropagation();
      if (event.repeat || scanBusy || scanQueue.length > 0 || groceryScanTimer !== null) return;
      if (action.type === "checkout") {
        // Normal scanner suffix was consumed with its SKU; only a possible
        // late suffix after idle auto-submit needs the short guard.
        if (!rwCheckoutReady({busy:scanBusy,queued:scanQueue.length,pendingScan:groceryScanTimer!==null,
          lateSuffixUntil:rwCheckoutQuietUntil,now:window.performance.now(),failed:scannerStatus?.dataset.tone==="error"})) return;
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".posui-cart-panel .posui-btn--checkout")).filter(button => button.getClientRects().length > 0);
        if (buttons.length === 1) clickRwButton(buttons[0]);
        return;
      }
      clickRwButton(rwSalesActionButton(action.type));
    };

    const onRwCheckoutKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Shift") return;
      const target = rwShiftTarget;
      resetRwShift();
      if (!target || target.code !== event.code || !rwWindowsShortcutsEnabled() || event.defaultPrevented ||
          event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing) return;
      const dialogs = visibleRwDialogs();
      if (dialogs.length !== 1 || !target.modal.isConnected || !dialogs[0].contains(target.modal)) return;
      event.preventDefault(); event.stopPropagation();
      clickRwButton(target.modal.querySelector<HTMLButtonElement>(".posui-btn--payment-notice"));
    };

    ensureGeneralSaleStyles();
    try {
      window.localStorage.setItem(GENERAL_SALE_LAYOUT_STORAGE_KEY, "table");
    } catch {
      // Layout persistence is optional.
    }

    const setRootMode = (active: boolean) => {
      if (active) {
        document.documentElement.setAttribute(GENERAL_SALE_ROOT_ATTRIBUTE, GENERAL_SALE_MODE_ID);
        document.documentElement.setAttribute(GENERAL_SALE_LAYOUT_ATTRIBUTE, "table");
        if (opticalActive) document.documentElement.setAttribute(OPTICAL_ACTIVE_ROOT_ATTRIBUTE, "1");
        else document.documentElement.removeAttribute(OPTICAL_ACTIVE_ROOT_ATTRIBUTE);
      } else {
        if (document.documentElement.getAttribute(GENERAL_SALE_ROOT_ATTRIBUTE) === GENERAL_SALE_MODE_ID) {
          document.documentElement.removeAttribute(GENERAL_SALE_ROOT_ATTRIBUTE);
        }
        document.documentElement.removeAttribute(GENERAL_SALE_LAYOUT_ATTRIBUTE);
        document.documentElement.removeAttribute(OPTICAL_ACTIVE_ROOT_ATTRIBUTE);
      }
    };

    const setModeVisualState = () => {
      const selector = document.querySelector<HTMLElement>(MODE_SELECTOR_QUERY);
      const generalSaleButton = selector?.querySelector<HTMLButtonElement>(`[${GENERAL_SALE_BUTTON_ATTRIBUTE}="1"]`) ?? null;
      const opticalButton = selector?.querySelector<HTMLButtonElement>(`[${OPTICAL_BUTTON_ATTRIBUTE}="1"]`) ?? null;
      opticalButton?.classList.toggle("is-active", generalSaleActive && opticalActive);
      const homeButton = selector?.querySelector<HTMLElement>(`[${MODE_ATTRIBUTE}="${GENERAL_SALE_CHECKOUT_BASE_MODE}"]`) ?? null;
      generalSaleButton?.classList.toggle("is-active", generalSaleActive && !opticalActive);
      if (generalSaleActive) homeButton?.classList.remove("is-active");
    };

    const removeTable = () => {
      if (tableRenderTimer !== null) {
        window.clearTimeout(tableRenderTimer);
        tableRenderTimer = null;
      }
      tableHost?.remove();
      tableHost = null;
      lastTableSignature = "";
      document.querySelectorAll<HTMLElement>(`[${GENERAL_SALE_TABLE_ATTRIBUTE}="1"]`).forEach((node) => node.remove());
    };

    const cancelPausedStockScans = () => {
      if (!stockScanPaused) return;
      stockScanPaused = false;
      stockScanResumeRequested = false;
      const count = scanQueue.length;
      scanQueue.length = 0;
      if (count && scannerStatus) {
        scannerStatus.textContent = lang === "th" ? `ยังไม่ได้เพิ่มสินค้า ${count} รายการที่รอสแกน กรุณาสแกนใหม่` : `${count} queued scans were not added. Scan them again.`;
        scannerStatus.dataset.tone = "error";
      }
    };

    const removeScanner = () => {
      cancelPausedStockScans();
      openWholesaleDialog = null;
      closeWholesaleDialog?.();
      closeWholesaleDialog = null;
      rwNameRequest?.abort();
      rwNameRequest = null;
      rwNameMode = false;
      if (opticalAutoScanTimer !== null) {
        window.clearTimeout(opticalAutoScanTimer);
        opticalAutoScanTimer = null;
      }
      opticalFastKeyCount = 0;
      opticalPastedCode = false;
      if (groceryScanTimer !== null) window.clearTimeout(groceryScanTimer);
      groceryScanTimer = null;
      groceryFastKeyCount = 0;
      clearRwLetterTimer();
      rwCheckoutQuietUntil = 0;
      if (opticalBillScanTimer !== null) {
        window.clearTimeout(opticalBillScanTimer);
        opticalBillScanTimer = null;
      }
      if (scannerPanel) quantityRevision++;
      scannerPanel?.remove();
      scannerPanel = null;
      scannerNeedsInitialFocus = false;
      scannerInput = null;
      scannerSubmit = null;
      scannerStatus = null;
      document.querySelectorAll<HTMLElement>(`[${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"]`).forEach((node) => node.remove());
    };

    const deactivateGeneralSale = () => {
      if (opticalActive) {
        window.dispatchEvent(new Event(OPTICAL_DEACTIVATE_BASE_MODE_EVENT));
      }
      generalSaleActive = false;
      opticalActive = false;
      setRootMode(false);
      setModeVisualState();
      removeTable();
      removeScanner();
    };

    const removeGeneralSaleButton = () => {
      document.querySelectorAll<HTMLElement>(`[${GENERAL_SALE_BUTTON_ATTRIBUTE}="1"], [${OPTICAL_BUTTON_ATTRIBUTE}="1"]`).forEach((node) => node.remove());
    };

    const ensureTableHost = () => {
      if ((!generalSaleAllowed && !opticalAllowed) || !generalSaleActive) {
        removeTable();
        return null;
      }
      if (tableHost?.isConnected) return tableHost;
      const existing = document.querySelector<HTMLElement>(`[${GENERAL_SALE_TABLE_ATTRIBUTE}="1"]`);
      if (existing) {
        tableHost = existing;
        return tableHost;
      }
      const gridWrap = document.querySelector<HTMLElement>(PRODUCT_GRID_WRAP_QUERY);
      if (!gridWrap?.parentElement) return null;
      const host = document.createElement("section");
      host.setAttribute(GENERAL_SALE_TABLE_ATTRIBUTE, "1");
      host.className = "cpipos-sd-table";
      host.setAttribute("aria-label", copy.tableAria);
      gridWrap.parentElement.insertBefore(host, gridWrap);
      tableHost = host;
      return host;
    };

    const invokeCartAction = (rowIndex: number, action: "decrease" | "increase" | "delete") => {
      const cartNodes = Array.from(document.querySelectorAll<HTMLElement>(".posui-cart-col .posui-cart-item"));
      const cartNode = cartNodes[rowIndex];
      if (!cartNode) return;
      let target: HTMLButtonElement | null = null;
      if (action === "decrease") target = cartNode.querySelector<HTMLButtonElement>('.posui-qty-row button[aria-label^="Decrease "]');
      if (action === "increase") target = cartNode.querySelector<HTMLButtonElement>('.posui-qty-row button[aria-label^="Increase "]');
      if (action === "delete") target = cartNode.querySelector<HTMLButtonElement>(".posui-cart-action--delete");
      target?.click();
    };

    const renderTable = () => {
      tableRenderTimer = null;
      if (destroyed || !generalSaleActive) return;
      const host = ensureTableHost();
      if (!host) return;

      let cartText: string | null = null;
      let snapshotText: string | null = null;
      try {
        cartText = window.localStorage.getItem(POS_TAKEAWAY_CART_STORAGE_KEY);
        snapshotText = window.localStorage.getItem(POS_SALES_SNAPSHOT_STORAGE_KEY);
      } catch {
        // Storage can be unavailable in hardened/private WebViews.
      }

      const rows = buildGeneralSaleCartTableRows({
        cart: parseGeneralSaleCartStorage(cartText),
        snapshotProducts: parseGeneralSaleSalesSnapshot(snapshotText),
        lookupProducts: lookupProductsById.values()
      });
      // A late server-approved currency response must re-render the same cart
      // rather than leaving its previous THB formatted amount on screen.
      const signature = `${lang}:${opticalActive?"optical":"general"}:${document.documentElement.getAttribute("data-pos-store-currency") ?? "THB"}:${buildGeneralSaleCartTableSignature(rows)}`;
      if (signature === lastTableSignature && host.childElementCount > 0) return;
      lastTableSignature = signature;

      const summary = document.createElement("header");
      summary.className = "cpipos-sd-table__summary";
      const count = rows.reduce((sum, row) => sum + row.quantity, 0);
      const total = rows.reduce((sum, row) => sum + row.lineTotal, 0);
      summary.append(
        createTextElement("p", "", `${copy.tableTitle} · ${count} ${copy.units} · ${rows.length} ${copy.lines}`),
        createTextElement("strong", "", formatMoney(total))
      );

      const scroll = document.createElement("div");
      scroll.className = "cpipos-sd-table__scroll";
      if (rows.length === 0) {
        const empty = document.createElement("div");
        empty.className = "cpipos-sd-table__empty";
        empty.textContent = copy.empty;
        scroll.appendChild(empty);
      } else {
        const table = document.createElement("table");
        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");
        const headers = opticalActive ? copy.headers.slice(3) : copy.headers;
        const fullClasses = ["cpipos-sd-table__index", "cpipos-sd-table__sku", "cpipos-sd-table__category", "cpipos-sd-table__name", "cpipos-sd-table__qty", "cpipos-sd-table__money", "cpipos-sd-table__money", "cpipos-sd-table__actions"];
        const classes = opticalActive ? fullClasses.slice(3) : fullClasses;
        headers.forEach((label, index) => {
          const th = document.createElement("th");
          th.className = classes[index];
          th.textContent = label;
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);

        // Fixed column geometry avoids min-content growth from Lao labels,
        // long optical product names and six-digit LAK prices.
        {
          const colgroup = document.createElement("colgroup");
          // The regular grocery table needs explicit column geometry too:
          // long auto-generated SKU codes must not paint over Category.
          const columnClasses = opticalActive
            ? fullClasses.slice(3)
            : fullClasses;
          for (const cls of columnClasses) {
            const col = document.createElement("col");
            col.className = cls;
            colgroup.appendChild(col);
          }
          table.appendChild(colgroup);
        }
        const tbody = document.createElement("tbody");
        rows.forEach((row, index) => {
          const tr = document.createElement("tr");
          const indexCell = document.createElement("td");
          indexCell.className = "cpipos-sd-table__index";
          indexCell.textContent = String(index + 1);
          const skuCell = document.createElement("td");
          skuCell.className = "cpipos-sd-table__sku";
          skuCell.textContent = row.sku;
          skuCell.title = row.sku; // Full identifier remains available on hover.
          const categoryCell = document.createElement("td");
          categoryCell.className = "cpipos-sd-table__category";
          categoryCell.textContent = row.category;
          const nameCell = document.createElement("td");
          nameCell.className = "cpipos-sd-table__name";
          const productName = createTextElement("strong", "", row.name);
          if (opticalActive) {
            // Preserve the exact product name for pointer hover while keeping
            // every row at two lines on narrow landscape POS screens.
            productName.title = row.name;
          }
          nameCell.appendChild(productName);
          if (opticalActive) nameCell.appendChild(createTextElement("small","cpipos-sd-table__optical-sku",
            "SKU / รหัสสินค้า: "+(row.sku||"—")));
          if (!opticalActive && row.notes) nameCell.appendChild(createTextElement("small", "", row.notes));
          const qtyCell = document.createElement("td");
          qtyCell.className = "cpipos-sd-table__qty";
          const qty = document.createElement("div");
          qty.className = "cpipos-sd-qty";
          const decrease = document.createElement("button");
          decrease.type = "button";
          decrease.textContent = "−";
          decrease.dataset.sdAction = "decrease";
          decrease.dataset.sdIndex = String(index);
          decrease.setAttribute("aria-label", `${copy.decrease} ${row.name}`);
          const qtyValue = createTextElement("span", "", String(row.quantity));
          const increase = document.createElement("button");
          increase.type = "button";
          increase.textContent = "+";
          increase.dataset.sdAction = "increase";
          increase.dataset.sdIndex = String(index);
          increase.setAttribute("aria-label", `${copy.increase} ${row.name}`);
          qty.append(decrease, qtyValue, increase);
          qtyCell.appendChild(qty);
          const unitPriceCell = document.createElement("td");
          unitPriceCell.className = "cpipos-sd-table__money";
          unitPriceCell.textContent = formatMoney(row.unitPrice);
          if (opticalActive) {
            unitPriceCell.dataset.opticalMoneyLabel = copy.headers[5];
            unitPriceCell.setAttribute("aria-label", `${copy.headers[5]} ${unitPriceCell.textContent}`);
          }
          const totalCell = document.createElement("td");
          totalCell.className = "cpipos-sd-table__money";
          totalCell.textContent = formatMoney(row.lineTotal);
          if (opticalActive) {
            totalCell.dataset.opticalMoneyLabel = copy.headers[6];
            totalCell.setAttribute("aria-label", `${copy.headers[6]} ${totalCell.textContent}`);
          }
          const actionCell = document.createElement("td");
          actionCell.className = "cpipos-sd-table__actions";
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "cpipos-sd-delete";
          remove.textContent = "×";
          remove.dataset.sdAction = "delete";
          remove.dataset.sdIndex = String(index);
          remove.setAttribute("aria-label", `${copy.remove} ${row.name}`);
          actionCell.appendChild(remove);
          if (opticalActive) tr.append(nameCell, qtyCell, unitPriceCell, totalCell, actionCell);
          else tr.append(indexCell, skuCell, categoryCell, nameCell, qtyCell, unitPriceCell, totalCell, actionCell);
          tbody.appendChild(tr);
        });
        table.append(thead, tbody);
        scroll.appendChild(table);
      }
      host.replaceChildren(summary,scroll);
    };

    const scheduleTableRender = (delayMs = CART_RENDER_DELAY_MS) => {
      if (!generalSaleActive) return;
      if (pendingStartupRetryTimer !== null) window.clearTimeout(pendingStartupRetryTimer);
      if (tableRenderTimer !== null) window.clearTimeout(tableRenderTimer);
      tableRenderTimer = window.setTimeout(renderTable, delayMs);
    };

    const submitScan = async (rawCode: string, status: HTMLElement, input: HTMLInputElement, submit: HTMLButtonElement, requestedQuantity?: number, requestedQuantityRevision?: number, rwIdleBurst = false, expectedProductId?: string) => {
      const amountInput = scannerPanel?.querySelector<HTMLInputElement>('[data-pos-grocery-scan-quantity="1"]');
      const acceptedQuantityRevision = requestedQuantityRevision ?? quantityRevision;
      const quantity = opticalActive ? 1 : (requestedQuantity ?? validatedGroceryScanQuantity(amountInput?.value ?? "1"));
      if (quantity === null || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9999) {
        status.textContent = lang === "th" ? "จำนวนต้องเป็นเลขจำนวนเต็ม 1–9999" : "Quantity must be a whole number from 1 to 9999";
        status.dataset.tone = "error";
        amountInput?.focus();
        return;
      }
      // A queued scan must not clear the next barcode being typed.
      const fromRetailQueue = !opticalActive && requestedQuantity !== undefined;
      const rwScan = rwWindowsScannerMode();
      if (!fromRetailQueue && groceryScanTimer !== null) {
        window.clearTimeout(groceryScanTimer);
        groceryScanTimer = null;
      }
      const originalSku = rawCode.trim();
      const scanCode = normalizeGeneralSaleScanCode(originalSku);
      if (!scanCode) {
        status.textContent = copy.missingSku;
        status.dataset.tone = "error";
        input.focus();
        return;
      }
      if (!fromRetailQueue) input.value = "";
      if (!fromRetailQueue && rwWindowsScannerMode()) {
        clearRwLetterTimer();
        rwCheckoutQuietUntil = rwIdleBurst ? window.performance.now() + RW_LATE_SUFFIX_MS : 0;
      }
      opticalPastedCode = false;
      if (!opticalActive) focusRetailScanner(document, input);
      if (scanBusy || stockScanPaused) {
        if (scanQueue.length >= (rwWindowsScannerMode() ? RW_MAX_WAITING_SCANS : MAX_QUEUED_SCANS)) {
          status.textContent = copy.queueFull;
          status.dataset.tone = "error";
          return;
        }
        scanQueue.push({ code: originalSku, quantity, quantityRevision: acceptedQuantityRevision });
        status.textContent = lang === "lo" ? `ເພີ່ມ ${scanCode} ເຂົ້າຄິວແລ້ວ · ລໍຖ້າ ${scanQueue.length} ລາຍການ` : lang === "th" ? `รับรหัส ${scanCode} เข้าคิวแล้ว · รอ ${scanQueue.length} รายการ` : `Queued ${scanCode} · ${scanQueue.length} waiting`;
        status.dataset.tone = "pending";
        return;
      }

      scanBusy = true;
      submit.disabled = true;
      submit.textContent = copy.adding;
      status.textContent = lang === "lo" ? `ກຳລັງຄົ້ນຫາ SKU: ${scanCode}` : lang === "th" ? `กำลังค้นหา SKU: ${scanCode}` : `Looking up SKU: ${scanCode}`;
      status.dataset.tone = "pending";
      const lookupStartedAt = window.performance.now();
      const controller = new AbortController();
      const lookupTimeout = window.setTimeout(() => controller.abort(), PRODUCT_LOOKUP_TIMEOUT_MS);
      try {
        // One exact SKU lookup per completed scan; never on each keystroke.
        const response = await fetch(`/api/pos/products/lookup?sku=${encodeURIComponent(originalSku)}`, {
          cache: "no-store",
          credentials: "include",
          signal: controller.signal
        });
        const body = (await response.json().catch(() => null)) as ProductLookupResponse | null;
        if (!response.ok || body?.error || !body?.data?.product) {
          const code = body?.error?.code ?? "product_lookup_failed";
          status.textContent = code === "product_not_found"
            ? (lang === "lo" ? `ບໍ່ພົບສິນຄ້າ SKU: ${scanCode}` : lang === "th" ? `ไม่พบสินค้า SKU: ${scanCode}` : `SKU not found: ${scanCode}`)
            : body?.error?.message || (copy.lookupFailed);
          status.dataset.tone = "error";
          return;
        }
        const product = body.data.product;
        if (expectedProductId && product.id !== expectedProductId) {
          status.textContent = lang === "th" ? "ข้อมูลสินค้ามีการเปลี่ยนแปลง กรุณาค้นหาใหม่" : "Product changed. Search again.";
          status.dataset.tone = "error";
          return;
        }
        lookupProductsById.set(product.id, product);
        if (product.is_active === false || product.is_out_of_stock === true) {
          if (suphalakCounter && rwKeyboardGrantCurrent && generalSaleActive && !opticalActive &&
              product.is_active !== false && product.is_out_of_stock === true &&
              !window.dispatchEvent(new CustomEvent(SUPHALAK_SCAN_STOCK_NOTICE_EVENT, {
                cancelable: true, detail: { productName: product.name || scanCode }
              }))) {
            status.textContent = "";
            delete status.dataset.tone;
            return;
          }
          status.textContent = lang === "lo" ? `ສິນຄ້າ ${product.name || scanCode} ບໍ່ພ້ອມຂາຍ/ໝົດສະຕັອກ` : lang === "th" ? `สินค้า ${product.name || scanCode} ไม่พร้อมขาย/หมดสต๊อก` : `${product.name || scanCode} is unavailable or out of stock.`;
          status.dataset.tone = "error";
          return;
        }
        if (rwScan && (!rwWindowsShortcutsEnabled() || input !== scannerInput || !input.isConnected || visibleRwDialogs().length)) {
          status.textContent = copy.addFailed;
          status.dataset.tone = "error";
          return;
        }
        const bridgeStatus = rwScan
          ? await addLookupProductToReactCart(product, quantity, true)
          : await addLookupProductToReactCart(product, quantity);
        if (destroyed || !generalSaleActive) return;
        if (bridgeStatus !== "added") {
          status.textContent = copy.addFailed;
          status.dataset.tone = "error";
          return;
        }
        status.textContent = lang === "lo" ? `ເພີ່ມ ${product.name} (${scanCode}) ໃນຕາຕະລາງແລ້ວ` : lang === "th" ? `เพิ่ม ${product.name} (${scanCode}) ลงตารางแล้ว` : `Added ${product.name} (${scanCode}) to the table.`;
        status.dataset.tone = "success";
        if (!opticalActive) {
          // Tell the cashier preview which product *actually* entered the cart.
          // Failed lookups and rejected stock additions never change its image.
          window.dispatchEvent(new CustomEvent<GeneralSaleLastScannedProduct>(
            GENERAL_SALE_LAST_SCANNED_EVENT,
            { detail: { id: product.id, sku: product.sku, name: product.name } }
          ));
          // A delayed lookup must not erase a quantity selected for the next scan.
          if (amountInput?.isConnected && shouldResetRetailScanQuantity(acceptedQuantityRevision, quantityRevision)) {
            amountInput.value = "1";
            quantityRevision++;
          }
        }
        status.dataset.scanElapsedMs = String(Math.round(window.performance.now() - lookupStartedAt));
        scheduleTableRender(0);
      } catch {
        status.textContent = copy.networkFailed;
        status.dataset.tone = "error";
      } finally {
        if (lookupTimeout !== null) window.clearTimeout(lookupTimeout);
        scanBusy = false;
        submit.disabled = false;
        submit.textContent = copy.add;
        if (opticalActive) {
          if (document.activeElement === input || document.activeElement === document.body) input.focus();
        } else if (!destroyed && generalSaleActive && generalSaleAllowed) {
          focusRetailScanner(document, scannerInput);
        }
        if (stockScanPaused) {
          resumePausedStockScans();
        } else {
          const nextCode = scanQueue.shift();
          if (nextCode && !destroyed && generalSaleActive) {
            if (opticalActive) window.setTimeout(() => void submitScan(nextCode.code, status, input, submit, nextCode.quantity), 0);
            else if (generalSaleAllowed && scannerInput && scannerStatus && scannerSubmit) {
              void submitScan(nextCode.code, scannerStatus, scannerInput, scannerSubmit, nextCode.quantity, nextCode.quantityRevision);
            }
          }
        }
      }
    };

    // The modal is a presentation-only pause. Continue only scans already queued
    // for the same verified counter, after the cashier explicitly dismisses it.
    const resumePausedStockScans = () => {
      if (!stockScanPaused || !stockScanResumeRequested || scanBusy) return;
      if (destroyed || !suphalakCounter || !rwKeyboardGrantCurrent || !generalSaleAllowed ||
          !generalSaleActive || opticalActive || document.visibilityState !== "visible" ||
          visibleRwDialogs().length || !scannerInput?.isConnected || !scannerStatus || !scannerSubmit) {
        cancelPausedStockScans();
        return;
      }
      stockScanPaused = false;
      stockScanResumeRequested = false;
      const next = scanQueue.shift();
      if (next) void submitScan(next.code, scannerStatus, scannerInput, scannerSubmit, next.quantity, next.quantityRevision);
    };
    const onStockScanQueue = (event: Event) => {
      const state = (event as CustomEvent<{ state?: string }>).detail?.state;
      if (state === "cancel") { cancelPausedStockScans(); return; }
      if (destroyed || !suphalakCounter || !generalSaleActive || opticalActive) return;
      if (state === "pause") {
        stockScanPaused = true;
        stockScanResumeRequested = false;
      } else if (state === "resume" && stockScanPaused) {
        stockScanResumeRequested = true;
        resumePausedStockScans();
      }
    };

    const ensureScanner = () => {
      if ((!generalSaleAllowed && !opticalAllowed) || !generalSaleActive) {
        removeScanner();
        return;
      }
      if (scannerPanel?.isConnected) return;
      const existing = document.querySelector<HTMLElement>(`[${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"]`);
      if (existing) {
        scannerPanel = existing;
        scannerInput = existing.querySelector<HTMLInputElement>('input[data-pos-general-sale-sku="1"]') ?? existing.querySelector<HTMLInputElement>("form input");
        scannerSubmit = existing.querySelector<HTMLButtonElement>('button[type="submit"]');
        scannerStatus = existing.querySelector<HTMLElement>('[aria-live="polite"]');
        return;
      }
      const gridWrap = document.querySelector<HTMLElement>(PRODUCT_GRID_WRAP_QUERY);
      if (!gridWrap?.parentElement) return;

      const panel = document.createElement("section");
      panel.setAttribute(GENERAL_SALE_SCANNER_ATTRIBUTE, "1");
      panel.className = opticalActive
        ? "rounded-xl border border-emerald-100 bg-white p-3"
        : "grid gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3";
      panel.setAttribute("aria-label", opticalActive ? copy.opticalScannerAria : copy.groceryScannerAria);

      const row = document.createElement("div");
      row.className = opticalActive ? "grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "grid gap-2";
      const productGroup = document.createElement("div");
      productGroup.className = "min-w-0";
      const form = document.createElement("form");
      form.className = opticalActive ? "flex max-w-[440px] items-center gap-2" : "flex flex-wrap items-end gap-2";
      let adjustScanQuantity: ((delta: -1 | 1) => void) | null = null;
      if (!opticalActive) {
        const quantityLabel = document.createElement("div");
        quantityLabel.className = "grid shrink-0 gap-1 text-xs font-bold text-emerald-900";
        const caption = document.createElement("label");
        caption.textContent = lang === "en" ? "Quantity" : lang === "lo" ? "ຈຳນວນ" : "จำนวน";
        caption.setAttribute("for", "cpipos-retail-scan-quantity");
        const quantityControls = document.createElement("div");
        quantityControls.className = "cpipos-sd-scan-quantity";
        const qtyInput = document.createElement("input");
        qtyInput.id = "cpipos-retail-scan-quantity";
        qtyInput.type = "number";
        qtyInput.min = "1";
        qtyInput.max = "9999";
        qtyInput.step = "1";
        qtyInput.value = "1";
        qtyInput.inputMode = "numeric";
        qtyInput.dataset.posGroceryScanQuantity = "1";
        qtyInput.className = "posui-payment-modal__input text-center font-extrabold tabular-nums";
        qtyInput.setAttribute("aria-label", lang === "th" ? "จำนวนสินค้าที่จะสแกน" : lang === "lo" ? "ຈຳນວນສິນຄ້າທີ່ຈະສະແກນ" : "Quantity for next scan");
        qtyInput.addEventListener("input", () => { quantityRevision++; });
        adjustScanQuantity = (delta) => {
          qtyInput.value = String(stepRetailScanQuantity(qtyInput.value, delta));
          quantityRevision++;
        };
        qtyInput.addEventListener("keydown", (event) => {
          const delta = retailQuantityShortcut(event, "");
          if (delta !== null) {
            event.preventDefault();
            event.stopPropagation();
            adjustScanQuantity?.(delta);
          } else if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            focusRetailScanner(document, scannerInput, qtyInput);
          }
        });
        const makeStep = (delta: -1 | 1) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "cpipos-sd-scan-step";
          button.dataset.delta = String(delta);
          button.textContent = delta === 1 ? "+" : "−";
          const label = delta === 1
            ? (lang === "th" ? "เพิ่มจำนวน" : lang === "lo" ? "ເພີ່ມຈຳນວນ" : "Increase quantity")
            : (lang === "th" ? "ลดจำนวน" : lang === "lo" ? "ຫຼຸດຈຳນວນ" : "Decrease quantity");
          button.setAttribute("aria-label", label);
          button.setAttribute("title", label);
          button.addEventListener("click", () => {
            adjustScanQuantity?.(delta);
            focusRetailScanner(document, scannerInput, document.activeElement === qtyInput ? qtyInput : button);
          });
          return button;
        };
        quantityControls.append(qtyInput, makeStep(-1), makeStep(1));
        quantityLabel.append(caption, quantityControls);
        form.appendChild(quantityLabel);
      }
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.lang = "en";
      input.setAttribute("autocapitalize", "characters");
      input.maxLength = 128;
      input.className = "posui-payment-modal__input min-w-0 flex-1";
      input.placeholder = opticalActive ? copy.opticalPlaceholder : copy.groceryPlaceholder;
      if (!opticalActive && rwWindowsScannerMode()) input.placeholder = lang === "th" ? "ยิงบาร์โค้ดอัตโนมัติ / กรอก SKU" : lang === "lo" ? "ສະແກນບາໂຄດ / SKU" : "Scan barcode automatically / enter SKU";
      input.setAttribute("aria-label", copy.skuAria);
      input.setAttribute("data-pos-general-sale-sku", "1");
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.className = "posui-btn posui-btn--primary shrink-0";
      submit.textContent = copy.add;
      const status = document.createElement("small");
      status.className = "block min-h-4 pt-1 text-xs font-bold text-slate-600";
      status.setAttribute("aria-live", "polite");
      if (!opticalActive) input.classList.add("min-w-[150px]", "flex-[1_1_210px]");
      form.append(input, submit);
      if (!opticalActive) submit.classList.add("sr-only", "focus:not-sr-only");
      // Keep the original HID field and its numeric mapping as the default.
      // Name mode is explicit: no physical-key remapping, idle scan or
      // global checkout from the text field, and no automatic cart addition.
      const nameResults = document.createElement("div");
      nameResults.className = "mt-2 grid max-h-56 gap-1 overflow-y-auto";
      nameResults.hidden = true;
      const nameToggle = document.createElement("button");
      nameToggle.type = "button";
      nameToggle.className = "posui-btn shrink-0";
      nameToggle.textContent = lang === "th" ? "ค้นหาชื่อสินค้า" : "Search by name";
      nameToggle.setAttribute("aria-pressed", "false");
      if (!opticalActive && suphalakCounter) {
        input.placeholder = lang === "th" ? "ยิงบาร์โค้ด / SKU หรือค้นหาชื่อสินค้า" : "Scan barcode / SKU or search by name";
        input.lang = lang;
        input.setAttribute("autocapitalize", "none");
      }
      const scanPlaceholder = input.placeholder;
      const resetNameResults = () => {
        rwNameRequest?.abort();
        rwNameRequest = null;
        nameResults.replaceChildren();
        nameResults.hidden = true;
      };
      const setNameMode = (enabled: boolean, preserveValue = false) => {
        resetNameResults();
        clearRwLetterTimer();
        if (groceryScanTimer !== null) window.clearTimeout(groceryScanTimer);
        groceryScanTimer = null;
        groceryFastKeyCount = 0;
        rwNameMode = enabled;
        if (!preserveValue) input.value = "";
        input.lang = enabled || suphalakCounter ? lang : "en";
        input.setAttribute("autocapitalize", enabled || suphalakCounter ? "none" : "characters");
        input.placeholder = enabled ? (lang === "th" ? "พิมพ์ชื่อสินค้าไทย / อังกฤษ" : "Type product name") : scanPlaceholder;
        input.setAttribute("aria-label", enabled ? (lang === "th" ? "ค้นหาชื่อสินค้า" : "Search by name") : copy.skuAria);
        nameToggle.textContent = enabled ? (lang === "th" ? "กลับไปยิงบาร์โค้ด" : "Back to barcode") : (lang === "th" ? "ค้นหาชื่อสินค้า" : "Search by name");
        nameToggle.setAttribute("aria-pressed", String(enabled));
        submit.textContent = enabled ? (lang === "th" ? "ค้นหา" : "Search") : copy.add;
        submit.classList.toggle("sr-only", !enabled);
        submit.classList.toggle("focus:not-sr-only", !enabled);
        status.textContent = "";
        input.focus();
      };
      if (!opticalActive && retailWholesale) {
        if (suphalakCounter && wholesaleUiEnabled) {
          openWholesaleDialog = () => {
            const authorized = () => !destroyed && generalSaleActive && !opticalActive && suphalakCounter && wholesaleUiEnabled && rwKeyboardGrantCurrent;
            if (!authorized()) return;
            if (scanBusy || scanQueue.length || groceryScanTimer !== null || closeWholesaleDialog || visibleRwDialogs().length || input.value.trim()) {
              status.textContent = lang === "th" ? "กรุณาจบรายการค้นหาเดิมก่อนเปิดขายส่ง" : "Finish the current scan before opening wholesale.";
              return;
            }
            const button = document.querySelector<HTMLButtonElement>('[data-testid="pos-suphalak-wholesale-scan"]');
            if (!button || button.disabled || rwNameMode) return;
            closeWholesaleDialog = openSuphalakWholesaleScanDialog({
              th:lang==="th",authorized,
              onAdded: product => {
                lookupProductsById.set(product.id,product);
                window.dispatchEvent(new CustomEvent<GeneralSaleLastScannedProduct>(GENERAL_SALE_LAST_SCANNED_EVENT,
                  {detail:{id:product.id,sku:product.sku,name:product.name}}));
              },
              onClose:()=>{
                closeWholesaleDialog=null;
                rwCheckoutQuietUntil=window.performance.now()+RW_LATE_SUFFIX_MS;
                focusRetailScanner(document,input);
              }
            });
          };
        }
        form.append(nameToggle);
        nameToggle.addEventListener("click", () => {
          if (scanBusy || scanQueue.length || groceryScanTimer !== null || (!rwNameMode && !rwKeyboardGrantCurrent)) return;
          setNameMode(!rwNameMode);
        });
      }
      const searchName = async () => {
        resetNameResults();
        const query = input.value.trim();
        if (query.length < 2 || query.length > 80) {
          status.textContent = lang === "th" ? "กรอกชื่อสินค้า 2–80 ตัวอักษร" : "Enter 2–80 characters.";
          return;
        }
        if (!rwKeyboardGrantCurrent) return;
        const controller = new AbortController();
        rwNameRequest = controller;
        const timeout = window.setTimeout(() => controller.abort(), PRODUCT_LOOKUP_TIMEOUT_MS);
        status.textContent = lang === "th" ? "กำลังค้นหาชื่อสินค้า..." : "Searching products...";
        try {
          const response = await fetch(`/api/pos/products/rw-name-search?q=${encodeURIComponent(query)}`, {
            credentials: "same-origin", cache: "no-store", signal: controller.signal
          });
          const body = await response.json() as { data?: { products: Array<{ id: string; sku: string; name: string }>; more: boolean } };
          if (rwNameRequest !== controller || !rwNameMode || !rwKeyboardGrantCurrent || !input.isConnected || input.value.trim() !== query) return;
          if (!response.ok || !body.data) throw new Error("name_search_failed");
          status.textContent = body.data.products.length ? (lang === "th" ? "เลือกสินค้าที่ต้องการขาย" : "Select a product") : (lang === "th" ? "ไม่พบสินค้า" : "No products found");
          for (const product of body.data.products) {
            if (!product.id || !product.sku) continue;
            const choice = document.createElement("button");
            choice.type = "button";
            choice.className = "rounded-lg border bg-white p-2 text-left text-sm";
            choice.textContent = `${product.name} · ${product.sku}`;
            choice.addEventListener("click", () => {
              if (!rwNameMode || !rwKeyboardGrantCurrent || scanBusy || scanQueue.length || !input.isConnected || input.value.trim() !== query || visibleRwDialogs().length) return;
              setNameMode(false);
              // Revalidate against the same exact scanner lookup, including
              // branch, availability and identity before adding to the cart.
              void submitScan(product.sku, status, input, submit, undefined, undefined, false, product.id);
            });
            nameResults.append(choice);
          }
          if (body.data.more) status.textContent += lang === "th" ? " · ระบุชื่อให้ละเอียดขึ้น" : " · Refine the search";
          nameResults.hidden = !nameResults.childElementCount;
        } catch {
          if (rwNameRequest === controller && input.isConnected) status.textContent = lang === "th" ? "ค้นหาไม่สำเร็จ กรุณาลองใหม่" : "Search failed. Try again.";
        } finally {
          window.clearTimeout(timeout);
          if (rwNameRequest === controller) rwNameRequest = null;
        }
      };
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (rwNameMode) { void searchName(); return; }
        if (opticalAutoScanTimer !== null) {
          window.clearTimeout(opticalAutoScanTimer);
          opticalAutoScanTimer = null;
        }
        const value = input.value.trim();
        opticalFastKeyCount = 0;
        opticalPastedCode = false;
        // HID scanners may append Enter after the idle timer already submitted.
        // Ignore empty trailing Enter instead of flashing a false "missing SKU".
        if (!value) return;
        void submitScan(value, status, input, submit);
      });
      if (!opticalActive) {
        // Keyboard-wedge scanners on a Thai host layout still send physical
        // KeyA/KeyB/Digit0 codes. Translate only inside this ASCII barcode field.
        input.addEventListener("keydown", (event) => {
          if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
          if (rwNameMode) {
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); if (!event.repeat) void searchName(); }
            return;
          }
          if (event.key === "Escape" && rwWindowsShortcutsEnabled() && !input.value.trim() && !scanBusy && scanQueue.length === 0) {
            event.preventDefault(); event.stopPropagation(); input.blur(); return;
          }
          // Quantity shortcuts belong only to an empty barcode field, so
          // embedded + / - characters in a SKU remain intact.
          const delta = retailQuantityShortcut(event, input.value);
          if (delta !== null) {
            event.preventDefault();
            event.stopPropagation();
            adjustScanQuantity?.(delta);
            return;
          }
          // Handle scanner Enter even while the submit button is disabled.
          if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey &&
              groceryFastKeyCount >= 5 && input.value.trim().length >= 4)) {
            event.preventDefault();
            event.stopPropagation();
            groceryFastKeyCount = 0;
            const code = input.value.trim();
            if (code && !event.repeat) void submitScan(code, status, input, submit);
            return;
          }
          // Tablet / soft-keyboard Thai input is text, not a physical Windows
          // scanner key. Preserve Windows Thai-layout HID recovery; its explicit
          // name button uses the same field with all remapping disabled.
          if (suphalakCounter && rwKeyboardGrantCurrent && !rwWindowsScannerMode() && containsThaiProductText(event.key)) return;
          if (event.key.length !== 1) return;
          const now = window.performance.now();
          groceryFastKeyCount = now - groceryLastKeyAt <= OPTICAL_SCAN_KEY_INTERVAL_MS ? groceryFastKeyCount + 1 : 1;
          groceryLastKeyAt = now;
          const mapped = asciiKeyFromScannerCode(event.code, event.key, event.shiftKey);
          if (!mapped) return;
          event.preventDefault();
          event.stopPropagation();
          const cursor = input.selectionStart ?? input.value.length;
          const end = input.selectionEnd ?? cursor;
          input.setRangeText(mapped, cursor, end, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        input.addEventListener("keyup", (event) => {
          if (event.key === "Enter") event.stopPropagation();
        });
        input.addEventListener("input", (event) => {
          if (rwNameMode) { resetNameResults(); status.textContent = ""; return; }
          if (suphalakCounter && rwKeyboardGrantCurrent && containsThaiProductText(input.value)) {
            if (event instanceof InputEvent && event.isComposing) return;
            // The input event also catches Thai paste and soft-keyboard composition.
            // Do not submit a text search until the operator confirms it.
            setNameMode(true, true);
            return;
          }
          if (rwLetterTimer !== null && input.value.length !== 1) clearRwLetterTimer();
          if (groceryScanTimer !== null) window.clearTimeout(groceryScanTimer);
          groceryScanTimer = null;
          const raw = input.value.trim();
          const paste = event instanceof InputEvent &&
            (event.inputType === "insertFromPaste" || (event.data?.length ?? 0) >= 4);
          // Restore automatic HID burst submission for authorized RW Windows,
          // including scanners with no suffix. Ordinary SD behavior is unchanged.
          const rw = rwWindowsScannerMode();
          if (!raw || raw.length < 4 || (!paste && (rw ? groceryFastKeyCount < 4 : groceryFastKeyCount < 5))) return;
          // Single lookup after a completed scan burst (or paste), never one
          // request per character. A manual SKU remains Enter-to-confirm.
          groceryScanTimer = window.setTimeout(() => {
            groceryScanTimer = null;
            if (destroyed || opticalActive || !generalSaleActive || input.value.trim() !== raw) return;
            if (rw && (!rwWindowsShortcutsEnabled() || visibleRwDialogs().length)) return;
            groceryFastKeyCount = 0;
            void submitScan(raw, status, input, submit, undefined, undefined, rw && !paste);
          }, paste ? 0 : rw ? RW_SCAN_IDLE_MS : OPTICAL_SCAN_IDLE_MS);
        });
        input.addEventListener("compositionend", () => {
          if (suphalakCounter && rwKeyboardGrantCurrent && !rwNameMode && containsThaiProductText(input.value)) setNameMode(true, true);
        });
        input.addEventListener("blur", () => {
          clearRwLetterTimer();
          if (groceryScanTimer !== null) window.clearTimeout(groceryScanTimer);
          groceryScanTimer = null;
          groceryFastKeyCount = 0;
        });
      }
      if (opticalActive) {
        // Automatic after barcode/paste/typing settles, including scanners
        // without an Enter suffix. No per-keystroke backend requests.
        input.addEventListener("keydown", (event) => {
          if (event.key.length !== 1) return;
          const now = window.performance.now();
          opticalFastKeyCount = now - opticalLastKeyAt <= OPTICAL_SCAN_KEY_INTERVAL_MS ? opticalFastKeyCount + 1 : 1;
          opticalLastKeyAt = now;
        });
        input.addEventListener("input", (event) => {
          if (opticalAutoScanTimer !== null) window.clearTimeout(opticalAutoScanTimer);
          opticalAutoScanTimer = null;
          const raw = input.value.trim();
          const code = normalizeGeneralSaleScanCode(raw);
          const paste = event instanceof InputEvent
            && (event.inputType === "insertFromPaste" || (event.data?.length ?? 0) >= 4);
          // Evaluate only a COMPLETED input burst/idle. Some Bluetooth scanners
          // type slowly or omit Enter; a prefixed SKU such as QA-LAK-FRAME-001
          // normalizes to short numeric digits ("001") and must still work.
          // Keep this behavior strictly inside the IT-authorized Optical mode.
          if (!code || raw.length < 3) return;
          opticalPastedCode = opticalPastedCode || paste;
          // Give immediate feedback even before the network lookup starts.
          status.textContent = lang === "lo" ? "ກຳລັງອ່ານບາໂຄດ..." : lang === "th" ? "กำลังอ่านบาร์โค้ด..." : "Reading barcode...";
          status.dataset.tone = "pending";
          const delay = opticalPastedCode ? 0 : opticalFastKeyCount >= 5 ? OPTICAL_SCAN_IDLE_MS : OPTICAL_MANUAL_IDLE_MS;
          opticalAutoScanTimer = window.setTimeout(() => {
            opticalAutoScanTimer = null;
            if (destroyed || !opticalActive || !opticalAllowed || !generalSaleActive || input.value.trim() !== raw) return;
            opticalFastKeyCount = 0;
            opticalPastedCode = false;
            void submitScan(raw, status, input, submit);
          }, delay);
        });
        input.addEventListener("blur", () => {
          if (opticalAutoScanTimer !== null) window.clearTimeout(opticalAutoScanTimer);
          opticalAutoScanTimer = null;
          // A scanner ending with Tab moves focus immediately. A completed fast
          // HID burst/paste must be committed before the field is left.
          // Incomplete manual typing is never added automatically on blur.
          const value = input.value.trim();
          const ready = opticalPastedCode || opticalFastKeyCount >= 5;
          opticalFastKeyCount = 0;
          opticalPastedCode = false;
          if (ready && value.length >= 3 && normalizeGeneralSaleScanCode(value) && !destroyed && opticalActive && opticalAllowed && generalSaleActive) {
            void submitScan(value, status, input, submit);
          }
        });
      }
      productGroup.append(form, status);
      if (!opticalActive && retailWholesale) productGroup.append(nameResults);
      row.appendChild(productGroup);

      if (opticalActive) {
        const billGroup = document.createElement("div");
        billGroup.className = "min-w-0";
        const billForm = document.createElement("form");
        billForm.className = "flex items-center gap-2";
        const billInput = document.createElement("input");
        billInput.type = "text";
        billInput.inputMode = "text";
        billInput.autocomplete = "off";
        billInput.spellcheck = false;
        billInput.maxLength = 256;
        billInput.className = "posui-payment-modal__input min-w-0 flex-1";
        billInput.placeholder = copy.billPlaceholder;
        billInput.setAttribute("aria-label", copy.billAria);
        const billSubmit = document.createElement("button");
        billSubmit.type = "submit";
        billSubmit.className = "posui-btn shrink-0";
        billSubmit.textContent = copy.billSearch;
        const billStatus = document.createElement("small");
        billStatus.className = "block min-h-4 pt-1 text-xs font-semibold text-amber-800";
        billStatus.setAttribute("aria-live", "polite");
        billForm.append(billInput, billSubmit);
        let lastBillKeyAt = 0;
        let billBurst = 0;
        billInput.addEventListener("keydown", (event) => {
          if (event.key.length !== 1) return;
          const now = window.performance.now();
          billBurst = now - lastBillKeyAt <= OPTICAL_SCAN_KEY_INTERVAL_MS ? billBurst + 1 : 1;
          lastBillKeyAt = now;
        });
        billInput.addEventListener("input", (event) => {
          if (opticalBillScanTimer !== null) window.clearTimeout(opticalBillScanTimer);
          opticalBillScanTimer = null;
          const reference = billInput.value.trim();
          const paste = event instanceof InputEvent
            && (event.inputType === "insertFromPaste" || (event.data?.length ?? 0) >= 4);
          if (reference.length < (paste ? 4 : 6) || (!paste && billBurst < 5)) return;
          opticalBillScanTimer = window.setTimeout(() => {
            opticalBillScanTimer = null;
            if (destroyed || !opticalActive || !generalSaleActive || billInput.value.trim() !== reference) return;
            billBurst = 0;
            // Request is intentionally read-only until ledger-backed retrieval
            // can prohibit paid/void invoices and duplicate bill settlement.
            billForm.requestSubmit();
          }, OPTICAL_SCAN_IDLE_MS);
        });
        billInput.addEventListener("blur", () => {
          if (opticalBillScanTimer !== null) window.clearTimeout(opticalBillScanTimer);
          opticalBillScanTimer = null;
        });
        billForm.addEventListener("submit", (event) => {
          event.preventDefault();
          if (opticalBillScanTimer !== null) window.clearTimeout(opticalBillScanTimer);
          opticalBillScanTimer = null;
          if (!billInput.value.trim()) {
            billStatus.textContent = copy.billRequired;
            return;
          }
          const reference=billInput.value.trim();
          billSubmit.disabled=true;
          billStatus.textContent=lang==="th"?"กำลังเรียกใบสั่งงาน...":"Loading Optical order...";
          void fetch(`/api/pos/optical/work-orders/recall?code=${encodeURIComponent(reference)}`,{
            cache:"no-store",credentials:"same-origin"
          }).then(async response=>{
            const payload=await response.json().catch(()=>null) as {
              data?:{bill:{id:string;status:string;due_at:string|null;currency_code:string;total_amount:number;paid_total:number};
                lines:Array<{sku_snapshot:string;description_snapshot:string;quantity:number;line_total:number}>;remaining_amount:number};
              error?:{message?:string}
            }|null;
            if(!response.ok||!payload?.data)throw new Error(payload?.error?.message||"ไม่พบใบสั่งงานที่รับเงินค้างชำระ");
            if(destroyed||!opticalActive)return;
            billInput.value="";
            billStatus.textContent=lang==="th"?"พบใบสั่งงานแล้ว กรุณาตรวจสอบยอดค้างชำระ":"Order found. Check the remaining balance.";
            billStatus.dataset.tone="success";
            window.dispatchEvent(new CustomEvent("cpipos:optical-pickup-recalled",{detail:payload.data}));
          }).catch(error=>{
            if(destroyed)return;
            billStatus.textContent=error instanceof Error?error.message:copy.billDisabled;
            billStatus.dataset.tone="error";
          }).finally(()=>{billSubmit.disabled=false;});
        });
        billGroup.append(billForm, billStatus);
        row.appendChild(billGroup);
      }
      panel.appendChild(row);
      gridWrap.parentElement.insertBefore(panel, gridWrap);
      scannerPanel = panel;
      scannerInput = input;
      scannerSubmit = submit;
      scannerStatus = status;
      ensureTableHost();
      scheduleTableRender(0);
      if (opticalActive) window.setTimeout(() => input.focus(), 0);
      else scannerNeedsInitialFocus = true;
    };

    const enhanceSelector = () => {
      if (!accessResolved || (!generalSaleAllowed && !opticalAllowed)) {
        deactivateGeneralSale();
        removeGeneralSaleButton();
        return;
      }
      const selector = document.querySelector<HTMLElement>(MODE_SELECTOR_QUERY);
      if (!selector || selector.getAttribute(MODE_ENHANCED_ATTRIBUTE) !== "1") return;
      const grid = selector.querySelector<HTMLElement>(MODE_GRID_QUERY);
      if (!grid) return;
      let generalSaleButton = grid.querySelector<HTMLButtonElement>(`[${GENERAL_SALE_BUTTON_ATTRIBUTE}="1"]`);
      if (!generalSaleButton && generalSaleAllowed) {
        generalSaleButton = document.createElement("button");
        generalSaleButton.type = "button";
        generalSaleButton.className = "posui-mode-option";
        generalSaleButton.setAttribute(MODE_ATTRIBUTE, GENERAL_SALE_MODE_ID);
        generalSaleButton.setAttribute(GENERAL_SALE_BUTTON_ATTRIBUTE, "1");
        generalSaleButton.style.order = "99";
        const icon = createTextElement("span", "posui-mode-option__icon", "▦");
        icon.setAttribute("aria-hidden", "true");
        const copy = document.createElement("span");
        copy.className = "posui-mode-option__copy";
        copy.append(
          createTextElement("strong", "", generalModeLabel()),
          createTextElement("small", "", generalSaleUi[lang].generalModeHint)
        );
        const check = createTextElement("span", "posui-mode-option__check", "✓");
        check.setAttribute("aria-hidden", "true");
        generalSaleButton.append(icon, copy, check);
        generalSaleButton.addEventListener("click", () => {
          if (!generalSaleAllowed) return;
          // The SD mode is independently authorized. Never click the public
          // Home card: it may be hidden by a CUSTOM contract.
          window.dispatchEvent(new Event(GENERAL_SALE_ACTIVATE_BASE_MODE_EVENT));
          if (opticalActive) window.dispatchEvent(new Event(OPTICAL_DEACTIVATE_BASE_MODE_EVENT));
          generalSaleActive = true;
          opticalActive = false;
          removeScanner();
          removeTable();
          setRootMode(true);
          window.setTimeout(() => {
            if (destroyed || !generalSaleActive) return;
            setModeVisualState();
            ensureScanner();
            scheduleTableRender(0);
          }, 0);
        });
        grid.appendChild(generalSaleButton);
      }
      if (!generalSaleAllowed) generalSaleButton?.remove();
      else {
        const label = generalSaleButton?.querySelector("strong");
        if (label && label.textContent !== generalModeLabel()) label.textContent = generalModeLabel();
      }

      let opticalButton = grid.querySelector<HTMLButtonElement>(`[${OPTICAL_BUTTON_ATTRIBUTE}="1"]`);
      if (!opticalAllowed) {
        opticalButton?.remove();
      } else if (!opticalButton) {
        opticalButton = document.createElement("button");
        opticalButton.type = "button";
        opticalButton.className = "posui-mode-option";
        opticalButton.setAttribute(MODE_ATTRIBUTE, OPTICAL_MODE_ID);
        opticalButton.setAttribute(OPTICAL_BUTTON_ATTRIBUTE, "1");
        opticalButton.style.order = "100";
        opticalButton.style.borderColor = "#6ee7b7";
        const label = document.createElement("span");
        label.className = "posui-mode-option__copy";
        label.append(
          createTextElement("strong", "", generalSaleUi[lang].opticalMode),
          createTextElement("small", "", generalSaleUi[lang].opticalModeHint)
        );
        opticalButton.append(
          createTextElement("span", "posui-mode-option__icon", "◉"),
          label,
          createTextElement("span", "posui-mode-option__check", "✓")
        );
        opticalButton.addEventListener("click", () => {
          if (!opticalAllowed) return;
          // Optical retains the existing POS checkout pipeline even when
          // IT has disabled the public takeaway button. No synthetic click.
          window.dispatchEvent(new Event(OPTICAL_ACTIVATE_BASE_MODE_EVENT));
          generalSaleActive = true;
          opticalActive = true;
          removeScanner();
          removeTable();
          setRootMode(true);
          window.setTimeout(() => {
            if (destroyed || !opticalAllowed || !generalSaleActive || !opticalActive) return;
            setModeVisualState();
            ensureScanner();
            ensureTableHost();
            scheduleTableRender(0);
          }, 0);
        });
        grid.appendChild(opticalButton);
      }
      setModeVisualState();
    };

    const applyRetailStartup = (request: PosStartupModeRequest) => {
      if (request.mode !== OPTICAL_MODE_ID && request.mode !== GENERAL_SALE_MODE_ID) return;
      if (processingStartupRequestId === request.requestId) return;
      // POS sales is dynamically imported after session validation. Its
      // Optical activation listener is registered after React mounts the
      // sales screen, not when the IT feature request first resolves.
      if (document.documentElement.getAttribute(OPTICAL_HANDLER_READY_ATTRIBUTE) !== "1") {
        pendingStartupMode = request;
        return;
      }
      processingStartupRequestId = request.requestId;
      const allowed = request.mode === OPTICAL_MODE_ID ? opticalAllowed : generalSaleAllowed;
      if (allowed) {
        if (request.mode === OPTICAL_MODE_ID) {
          // The underlying order type can stay takeaway, but the visible UI
          // must start in Optical without opening the modal or clicking home.
          window.dispatchEvent(new Event(OPTICAL_ACTIVATE_BASE_MODE_EVENT));
          generalSaleActive = true;
          opticalActive = true;
        } else {
          // Standalone general sale must not depend on the Home/takeaway card.
          window.dispatchEvent(new Event(GENERAL_SALE_ACTIVATE_BASE_MODE_EVENT));
          if (opticalActive) window.dispatchEvent(new Event(OPTICAL_DEACTIVATE_BASE_MODE_EVENT));
          generalSaleActive = true;
          opticalActive = false;
        }
        removeScanner();
        removeTable();
        setRootMode(true);
        setModeVisualState();
        ensureScanner();
        ensureTableHost();
        scheduleTableRender(0);
      }
      // Do not remove the startup loading screen before the React Optical
      // header has actually committed. Otherwise a frame of the old home UI
      // can flash between the event and the component's next render.
      const reportWhenRendered = (attempt: number) => {
        if (destroyed) return;
        const correctMode = request.mode === OPTICAL_MODE_ID
          ? opticalActive && Boolean(document.querySelector('[data-testid="pos-active-optical-mode"]'))
          : generalSaleActive && !opticalActive
            && document.documentElement.getAttribute(GENERAL_SALE_ROOT_ATTRIBUTE) === GENERAL_SALE_MODE_ID;
        // The sales module registers its Optical listener in a React effect.
        // During shift entry, subsequent hydration/reconciliation can briefly
        // detach that effect between the readiness probe and our first event.
        // A startup request is already authenticated and the cashier is gated;
        // re-issue ONLY the Optical UI activation if no Optical header appeared.
        // Do not re-submit an order, alter the bill, or call a payment API.
        if (allowed && !correctMode && request.mode === OPTICAL_MODE_ID
          && (attempt === 30 || attempt === 75 || attempt === 130)
          && document.documentElement.getAttribute(OPTICAL_HANDLER_READY_ATTRIBUTE) === "1") {
          window.dispatchEvent(new Event(OPTICAL_ACTIVATE_BASE_MODE_EVENT));
          ensureScanner();
          ensureTableHost();
        }
        if (allowed && !correctMode && attempt < 450) {
          window.setTimeout(() => reportWhenRendered(attempt + 1), 40);
          return;
        }
        const result: PosStartupModeResult = {
          requestId: request.requestId,
          mode: request.mode,
          activated: allowed && correctMode
        };
        window.dispatchEvent(new CustomEvent(POS_STARTUP_MODE_RESULT_EVENT, { detail: result }));
      };
      reportWhenRendered(0);
    };

    const onStartupMode = (event: Event) => {
      const request = (event as CustomEvent<PosStartupModeRequest>).detail;
      if (!request?.requestId || (request.mode !== OPTICAL_MODE_ID && request.mode !== GENERAL_SALE_MODE_ID)) return;
      if (request.requestId === processingStartupRequestId || request.requestId === pendingStartupMode?.requestId) return;
      // Wait for, or retry, the controller's own authenticated fresh grant.
      // This covers an early temporary feature-fetch failure without reading
      // browser cache or opening a disallowed sales mode.
      const allowed = request.mode === OPTICAL_MODE_ID ? opticalAllowed : generalSaleAllowed;
      if (!accessResolved || !allowed) {
        pendingStartupMode = request;
        if (accessResolved) {
          // Invalidate the previously denied snapshot before the deferred
          // renderer runs; it must await the fresh IT state instead of
          // rejecting a newly enabled Optical entitlement too early.
          accessResolved = false;
          void loadAccess();
        }
        return;
      }
      applyRetailStartup(request);
    };

    const onTableClick = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>(`[${GENERAL_SALE_TABLE_ATTRIBUTE}="1"] button[data-sd-action][data-sd-index]`);
      if (!button) return;
      const index = Number(button.dataset.sdIndex ?? "-1");
      const action = button.dataset.sdAction;
      if (!Number.isInteger(index) || index < 0) return;
      if (action !== "decrease" && action !== "increase" && action !== "delete") return;
      invokeCartAction(index, action);
      scheduleTableRender(0);
      if (opticalActive) window.setTimeout(() => scannerInput?.focus(), 0);
      else focusRetailScanner(document, scannerInput, button);
    };

    const reconcile = () => {
      if (destroyed) return;
      const selector = document.querySelector<HTMLElement>(MODE_SELECTOR_QUERY);
      if (selector !== latestSelector) {
        latestSelector = selector;
        // A sales-mode dialog may open long after the first POS page load.
        // Re-fetch the authoritative IT toggles every time this dialog opens.
        if (selector) void loadAccess();
      }
      enhanceSelector();
      // The React sales topbar is the source of truth for the committed mode.
      // This legacy scanner/table adapter follows it, after verifying the IT
      // allowlist; it no longer determines whether POS startup may complete.
      const reactMode = document.querySelector<HTMLElement>(".posui-sales-topbar")
        ?.getAttribute("data-pos-react-sales-mode");
      if (accessResolved && reactMode === OPTICAL_MODE_ID && opticalAllowed) {
        generalSaleActive = true;
        opticalActive = true;
      } else if (accessResolved && reactMode === GENERAL_SALE_MODE_ID && generalSaleAllowed) {
        generalSaleActive = true;
        opticalActive = false;
      } else if (reactMode && generalSaleActive
        && reactMode !== OPTICAL_MODE_ID && reactMode !== GENERAL_SALE_MODE_ID) {
        deactivateGeneralSale();
      }
      // When POS has mounted after the entitlement request, activate exactly
      // once with the already checked grant. No public takeaway mode is needed.
      if (pendingStartupMode && accessResolved && document.documentElement.getAttribute(OPTICAL_HANDLER_READY_ATTRIBUTE) === "1") {
        const request = pendingStartupMode;
        pendingStartupMode = null;
        applyRetailStartup(request);
      }
      if (!generalSaleActive) return;
      // Keep an underlying scanner from receiving keys while the RW payment
      // dialog is open. Never steal focus from PIN, reference or other inputs.
      if (rwWindowsShortcutsEnabled()) {
        const dialogs = visibleRwDialogs();
        const active = document.activeElement;
        if (dialogs.length === 1 && (active === scannerInput || active === document.body || active === document.documentElement)) {
          const modal = dialogs[0].querySelector<HTMLElement>(".posui-payment-modal--review-bill, .posui-payment-modal--cash:not(.posui-discount-popup):has(.posui-btn--cash-confirm), .posui-payment-modal--transfer-qr-only");
          if (modal) { modal.tabIndex = -1; modal.focus({ preventScroll: true }); scannerNeedsInitialFocus = true; }
        }
      }
      setRootMode(true);
      setModeVisualState();
      ensureScanner();
      ensureTableHost();
      if (scannerNeedsInitialFocus && !opticalActive &&
          focusRetailScanner(document, scannerInput)) scannerNeedsInitialFocus = false;
    };

    const scheduleReconcile = () => {
      if (destroyed || reconcileFrame !== null) return;
      reconcileFrame = window.requestAnimationFrame(() => {
        reconcileFrame = null;
        reconcile();
      });
    };

    const isInternalMutation = (mutation: MutationRecord) => {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      return Boolean(target?.closest(`[${GENERAL_SALE_SCANNER_ATTRIBUTE}="1"], [${GENERAL_SALE_TABLE_ATTRIBUTE}="1"]`));
    };

    async function loadAccess() {
      const sequence = ++accessSequence;
      // Fail closed for new RW shortcuts while refreshing the server grant.
      // Do not change the existing RW label or scanner policy during refresh.
      rwKeyboardGrantCurrent = false;
      let shouldRetryPending = false;
      try {
        const response = await fetch("/api/pos/features?refresh=1", {
          cache: "no-store",
          credentials: "same-origin"
        });
        const body = (await response.json().catch(() => null)) as PosFeaturesResponse | null;
        if (destroyed || sequence !== accessSequence) return;
        if (!response.ok || !body?.data) throw new Error("pos_feature_snapshot_unavailable");
        pendingStartupRetryCount = 0;
        window.dispatchEvent(new CustomEvent("cpipos:pos-feature-policy-updated", { detail: body.data }));
        generalSaleAllowed = Boolean(body?.data?.features?.core_pos_sales === true
          && body?.data?.features?.[POS_MODE_FEATURES.general_sale] === true
          && body?.data?.sales_modes?.general_sale === true);
        retailWholesale = generalSaleAllowed && body.data.is_custom === true && body.data.retail_wholesale === true;
        rwKeyboardGrantCurrent = retailWholesale;
        const nextSuphalakCounter = retailWholesale && isSuphalakCounterScope(body.data.tenant_id, body.data.branch_id);
        const nextWholesaleUi = nextSuphalakCounter && body.data.features?.suphalak_wholesale_checkout === true;
        if (!nextSuphalakCounter) cancelPausedStockScans();
        if (suphalakCounter !== nextSuphalakCounter || wholesaleUiEnabled !== nextWholesaleUi) {
          suphalakCounter = nextSuphalakCounter;
          wholesaleUiEnabled = nextWholesaleUi;
          if (!wholesaleUiEnabled) {closeWholesaleDialog?.();closeWholesaleDialog=null;}
          // Rebuild the scoped controls after a verified feature-snapshot change.
          if (scannerPanel && !scanBusy && scanQueue.length === 0) removeScanner();
        }
        // Optical is independently enabled by IT for this CUSTOM tenant.
        // The ordinary takeaway feature is not a prerequisite for entering its UI.
        opticalAllowed = isAuthorizedOpticalRetailMode(body.data);
        // When IT removes a grant while a retail mode is active, close the
        // extra scanner UI without modifying any existing bill/cart data.
        if (generalSaleActive && (opticalActive ? !opticalAllowed : !generalSaleAllowed)) {
          deactivateGeneralSale();
        }
      } catch {
        if (destroyed || sequence !== accessSequence) return;
        // A temporary Supabase/network failure must not be reported as a
        // revoked IT Optical grant. Retry only a pending startup, at most twice.
        shouldRetryPending = pendingStartupMode !== null && pendingStartupRetryCount < 2;
        if (!shouldRetryPending) {
          generalSaleAllowed = false;
          opticalAllowed = false;
          if (generalSaleActive) deactivateGeneralSale();
        }
      } finally {
        if (!destroyed && sequence === accessSequence) {
          if (shouldRetryPending) {
            accessResolved = false;
            pendingStartupRetryCount += 1;
            if (pendingStartupRetryTimer !== null) window.clearTimeout(pendingStartupRetryTimer);
            pendingStartupRetryTimer = window.setTimeout(() => {
              pendingStartupRetryTimer = null;
              if (!destroyed) void loadAccess();
            }, pendingStartupRetryCount * 400);
          } else {
            accessResolved = true;
            const startup = pendingStartupMode;
            pendingStartupMode = null;
            if (startup) applyRetailStartup(startup);
            scheduleReconcile();
          }
        }
      }
    }

    const onCartMutated = () => scheduleTableRender(0);
    const onCurrencyUpdated = () => scheduleTableRender(0);
    const onStorage = (event: StorageEvent) => {
      if (event.key === POS_TAKEAWAY_CART_STORAGE_KEY || event.key === POS_SALES_SNAPSHOT_STORAGE_KEY) scheduleTableRender(0);
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      scheduleReconcile();
      if (latestSelector) void loadAccess();
    };
    const onFocus = () => {
      if (latestSelector) void loadAccess();
    };
    // Refresh on modal opening, tab activation and focus rather than polling
    // Supabase every few seconds on tablets left open throughout the day.

    document.addEventListener("click", onTableClick, true);
    document.addEventListener("keydown", onRwCheckoutKey, true);
    document.addEventListener("keyup", onRwCheckoutKeyUp, true);
    window.addEventListener("blur", resetRwShift);
    window.addEventListener(SUPHALAK_WHOLESALE_OPEN_EVENT, onWholesaleOpen);
    window.addEventListener(SUPHALAK_SCAN_STOCK_QUEUE_EVENT, onStockScanQueue);
    window.addEventListener(POS_STARTUP_MODE_REQUEST_EVENT, onStartupMode as EventListener);
    window.addEventListener("cpipos:optical-handler-ready", scheduleReconcile);
    window.addEventListener(CART_MUTATED_EVENT, onCartMutated);
    window.addEventListener("cpipos:store-currency-updated", onCurrencyUpdated);
    const currencyObserver = new MutationObserver(() => scheduleTableRender(0));
    currencyObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-pos-store-currency"] });
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    const observer = new MutationObserver((mutations) => {
      if (document.visibilityState !== "visible") return;
      if (mutations.length > 0 && mutations.every(isInternalMutation)) return;
      scheduleReconcile();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-pos-react-sales-mode"] });
    void loadAccess();
    scheduleReconcile();

    return () => {
      destroyed = true;
      if (tableRenderTimer !== null) window.clearTimeout(tableRenderTimer);
      if (reconcileFrame !== null) window.cancelAnimationFrame(reconcileFrame);
      observer.disconnect();
      currencyObserver.disconnect();
      document.removeEventListener("click", onTableClick, true);
      document.removeEventListener("keydown", onRwCheckoutKey, true);
      document.removeEventListener("keyup", onRwCheckoutKeyUp, true);
      window.removeEventListener("blur", resetRwShift);
      window.removeEventListener(SUPHALAK_WHOLESALE_OPEN_EVENT, onWholesaleOpen);
      window.removeEventListener(SUPHALAK_SCAN_STOCK_QUEUE_EVENT, onStockScanQueue);
      resetRwShift();
      window.removeEventListener(POS_STARTUP_MODE_REQUEST_EVENT, onStartupMode as EventListener);
      window.removeEventListener("cpipos:optical-handler-ready", scheduleReconcile);
      window.removeEventListener(CART_MUTATED_EVENT, onCartMutated);
      window.removeEventListener("cpipos:store-currency-updated", onCurrencyUpdated);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      accessSequence += 1;
      deactivateGeneralSale();
      removeGeneralSaleButton();
      document.getElementById(GENERAL_SALE_STYLE_ID)?.remove();
      scanQueue.length = 0;
      lookupProductsById.clear();
      void scannerSubmit;
      void scannerStatus;
    };
  }, [lang]);

  return null;
}
