"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, MouseEvent, useEffect, useMemo, useState } from "react";
import { t, type Language } from "@/lib/i18n";
import { isCustomPosMenuVisible, isPosMenuEnabled, posMenuKeyForRoute } from "@/lib/pos-menu-policy";
import { POS_MENU_LOCK_TITLE_EN, POS_MENU_LOCK_TITLE_TH, featureForPosRoute } from "@/lib/pos-feature-map";

type IconName = "sales" | "list" | "kitchen" | "shift" | "more" | "payment" | "ai" | "bell" | "glasses" | "work_orders" | "finance";
type PosRole = "owner" | "manager" | "staff" | "accountant" | "kitchen";
type MenuKey = "pos_menu_sales" | "pos_menu_sales_list" | "pos_menu_shift";
type MenuDef = {
  key: MenuKey | null;
  labelTh?: string;
  labelEn?: string;
  href: string;
  icon: IconName;
  roles: PosRole[];
  feature: ReturnType<typeof featureForPosRoute> | null;
};

function LockIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>;
}

function MenuIcon({ name }: { name: IconName }) {
  const common = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (name === "sales") return <svg {...common}><rect x="3" y="5" width="18" height="14" rx="2" /><line x1="3" y1="10" x2="21" y2="10" /></svg>;
  if (name === "list") return <svg {...common}><line x1="9" y1="7" x2="20" y2="7" /><line x1="9" y1="12" x2="20" y2="12" /><line x1="9" y1="17" x2="20" y2="17" /><circle cx="5" cy="7" r="1" /><circle cx="5" cy="12" r="1" /><circle cx="5" cy="17" r="1" /></svg>;
  if (name === "kitchen") return <svg {...common}><path d="M4 19h16" /><path d="M6 19v-2a6 6 0 0 1 12 0v2" /><path d="M12 7V4" /><path d="M9 5.5 8 3" /><path d="m15 5.5 1-2.5" /><path d="M5 10h14" /></svg>;
  if (name === "shift") return <svg {...common}><circle cx="12" cy="12" r="8" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="12" x2="15" y2="14" /></svg>;
  if (name === "glasses") return <svg {...common}><circle cx="6.5" cy="14" r="4" /><circle cx="17.5" cy="14" r="4" /><path d="M10.5 14a1.5 1.5 0 0 1 3 0M2 12 3 7h4m10 0h4l1 5" /></svg>;
  if (name === "work_orders") return <svg {...common}><rect x="4" y="4" width="16" height="17" rx="2" /><path d="M8 2h8v4H8zM8 11h8m-8 4h8m-8 4h5" /></svg>;
  if (name === "bell") return <svg {...common}><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>;
  if (name === "more") return <svg {...common}><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></svg>;
  if (name === "finance") return <svg {...common}><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M7 8h10M7 12h4m-4 4h4m3-4h3m-3 4h3" /></svg>;
  if (name === "payment") return <svg {...common}><rect x="3" y="6" width="18" height="12" rx="2" /><line x1="3" y1="10" x2="21" y2="10" /><path d="M7 15h3" /><path d="M15 15h2" /></svg>;
  return <svg {...common}><path d="M12 3l1.2 3.1L16 7.3l-2.8 1.2L12 12l-1.2-3.5L8 7.3l2.8-1.2L12 3Z" /><path d="M5 13l.8 2.2L8 16l-2.2.8L5 19l-.8-2.2L2 16l2.2-.8L5 13Z" /><path d="M18 12l.9 2.4L21 15.3l-2.1.9L18 19l-.9-2.8-2.1-.9 2.1-.9L18 12Z" /></svg>;
}

const MENU_DEFS: MenuDef[] = [
  { key: "pos_menu_sales", href: "/preview/pos", icon: "sales", roles: ["owner", "manager", "staff"], feature: featureForPosRoute("/preview/pos") },
  { key: "pos_menu_sales_list", href: "/preview/pos/sales-list", icon: "list", roles: ["owner", "manager", "staff"], feature: featureForPosRoute("/preview/pos/sales-list") },
  { key: null, labelTh: "ครัว", labelEn: "Kitchen", href: "/preview/pos/kitchen", icon: "kitchen", roles: ["owner", "manager", "staff", "kitchen"], feature: null },
  { key: "pos_menu_shift", href: "/preview/pos/shift", icon: "shift", roles: ["owner", "manager", "staff"], feature: featureForPosRoute("/preview/pos/shift") },
  { key: null, labelTh: "รายจ่ายร้าน", labelEn: "Shop expenses", href: "/preview/pos/shift/expenses", icon: "finance", roles: ["owner", "manager", "staff"], feature: featureForPosRoute("/preview/pos/shift") },
  { key: null, labelTh: "ใบเสร็จย้อนหลัง", labelEn: "Receipts", href: "/preview/pos/receipts", icon: "list", roles: ["staff"], feature: featureForPosRoute("/preview/pos/receipts") },
  { key: null, labelTh: "การเงิน", labelEn: "Finance", href: "/preview/pos/finance", icon: "finance", roles: ["owner"], feature: null },
  { key:null,labelTh:"ลูกค้าแว่นตา",labelEn:"Optical customers",href:"/preview/pos/optical/customers",icon:"glasses",roles:["owner","manager","staff"],feature:null },
  { key:null,labelTh:"ใบสั่งงาน",labelEn:"Work orders",href:"/preview/pos/optical/work-orders",icon:"work_orders",roles:["owner","manager","staff"],feature:null }
];

const MORE_CHILD_ROUTES = [
  "/preview/pos/sales-summary",
  "/preview/pos/receipts",
  "/preview/pos/tables",
  "/preview/pos/kitchen/manage",
  "/preview/pos/stock",
  "/preview/pos/buffet-pricing",
  "/preview/pos/members",
  "/preview/pos/tax-invoices",
  "/preview/pos/product-sales",
  "/preview/pos/ai-documents",
  "/preview/pos/ai-assistant"
];

function resolveMenuRole(role: PosRole | null): PosRole {
  if (!role) return "owner";
  if (role === "accountant") return "accountant";
  return role;
}

function labelFor(item: MenuDef, lang: Language) {
  if (item.key) return t(lang, item.key);
  if(item.href==="/preview/pos/shift/expenses")return lang==="lo"?"ລາຍຈ່າຍຮ້ານ":lang==="en"?"Shop expenses":"รายจ่ายร้าน";
  if(item.href==="/preview/pos/receipts") return lang==="lo"?"ໃບຮັບເງິນຍ້ອນຫຼັງ":lang==="en"?"Receipts":"ใบเสร็จย้อนหลัง";
  if(item.href==="/preview/pos/finance") return lang === "lo" ? "ການເງິນ" : lang === "en" ? "Finance" : "การเงิน";
  if(item.href==="/preview/pos/optical/customers")return lang==="lo"?"ລູກຄ້າແວ່ນຕາ":lang==="en"?"Optical customers":"ลูกค้าแว่นตา";
  if(item.href==="/preview/pos/optical/work-orders")return lang==="lo"?"ໃບສັ່ງງານ":lang==="en"?"Work orders":"ใบสั่งงาน";
  return lang === "lo" ? "ເຮືອນຄົວ" : lang === "th" ? item.labelTh ?? "ครัว" : item.labelEn ?? "Kitchen";
}

function entryClass(args: { active: boolean; locked: boolean; horizontal: boolean; collapsed: boolean; accent?: boolean }) {
  const { active, locked, horizontal, collapsed, accent } = args;
  const layout = horizontal
    ? "shrink-0 justify-center gap-2 px-3"
    : collapsed
      ? "justify-center px-2"
      : "justify-start gap-2 px-2";
  const state = active
    ? accent
      ? "rounded-xl border border-cyan-300/55 bg-[linear-gradient(145deg,rgba(37,99,235,0.72),rgba(6,182,212,0.52))] text-white shadow-[0_10px_24px_rgba(14,116,255,0.3)]"
      : "rounded-xl border border-cyan-300/45 bg-[linear-gradient(145deg,rgba(59,130,246,0.45),rgba(14,165,233,0.35))] text-white shadow-[0_10px_24px_rgba(14,116,255,0.25),inset_0_1px_0_rgba(255,255,255,0.2)]"
    : locked
      ? "rounded-xl text-slate-400/85 hover:bg-white/5 hover:text-slate-200"
      : accent
        ? "rounded-xl text-cyan-100 hover:bg-cyan-400/10 hover:text-white"
        : "rounded-xl text-slate-100/90 hover:bg-white/8 hover:text-white";
  return `group relative inline-flex min-h-[42px] items-center text-[13px] font-semibold leading-tight transition ${layout} ${state}`;
}

export function PosStaffMenu({ lang, collapsed, orientation = "vertical", sessionRole, enabledFeatures, menuPolicy, isCustom = false, opticalMenuAllowed = false, recyclingMenuAllowed = false, financeAllowed = false, huaStaffReceiptAllowed = false, pos118ExpensesAllowed=false, onLockedFeature, onLockedMenu }: {
  lang: Language;
  collapsed: boolean;
  orientation?: "vertical" | "horizontal";
  sessionRole: PosRole | null;
  enabledFeatures: Record<string, boolean> | null;
  menuPolicy: Record<string, boolean>;
  isCustom?: boolean;
  opticalMenuAllowed?:boolean;
  recyclingMenuAllowed?:boolean;
  financeAllowed?:boolean;
  huaStaffReceiptAllowed?:boolean;
  pos118ExpensesAllowed?:boolean;
  onLockedFeature: () => void;
  onLockedMenu: (menuLabel: string) => void;
}) {
  const pathname = usePathname();
  const effectiveRole = resolveMenuRole(sessionRole);
  const menuItems = useMemo(
     () => MENU_DEFS.map((item) => ({ ...item, label:
       item.key === "pos_menu_sales" && recyclingMenuAllowed
         ? (lang === "th" ? "แคชเชียร์" : lang === "lo" ? "ແຄຊຽ" : "Cashier")
         : item.key === "pos_menu_sales_list" && recyclingMenuAllowed
         ? (lang === "th" ? "รายการซื้อ–ขาย" : lang === "lo" ? "ລາຍການຊື້–ຂາຍ" : "Purchases & Sales")
         : labelFor(item, lang)
     })).filter((item) =>
      item.roles.includes(effectiveRole) &&
      (item.href !== "/preview/pos/shift/expenses" || (pos118ExpensesAllowed && sessionRole !== null)) &&
      (item.href !== "/preview/pos/receipts" || (sessionRole === "staff" && isCustom && huaStaffReceiptAllowed)) &&
      (item.href !== "/preview/pos/finance" || (sessionRole === "owner" && financeAllowed)) &&
      (!item.href.startsWith("/preview/pos/optical/") || opticalMenuAllowed) &&
      (!isCustom || isCustomPosMenuVisible(posMenuKeyForRoute(item.href) ?? "", menuPolicy, true))),
    [effectiveRole, sessionRole, lang, isCustom, menuPolicy, opticalMenuAllowed, recyclingMenuAllowed, financeAllowed, huaStaffReceiptAllowed, pos118ExpensesAllowed]
  );
  const isHorizontal = orientation === "horizontal";
  const moreVisible = effectiveRole === "owner" || effectiveRole === "manager";
  const morePolicyLocked = !isPosMenuEnabled("main.more", menuPolicy);
  const isMoreActive = pathname === "/preview/pos/more" || MORE_CHILD_ROUTES.some((route) => pathname === route || pathname.startsWith(route + "/"));
  const billingLabel = lang === "lo" ? "ຊຳລະຄ່າແພັກເກດ" : lang === "th" ? "ชำระแพ็กเกจ" : "Package Payment";
  const billingPolicyLocked = !isPosMenuEnabled("main.package_payment", menuPolicy);
  const [unreadNewsCount, setUnreadNewsCount] = useState(0);
  const [unpaidBillingCount, setUnpaidBillingCount] = useState(0);
  const [pendingServiceRequests, setPendingServiceRequests] = useState<Array<{
    id: string; table_id: string; table_code: string; type: "call_staff" | "request_checkout";
  }>>([]);
  const [serviceInboxOpen, setServiceInboxOpen] = useState(false);
  const [serviceAckBusy, setServiceAckBusy] = useState<string | null>(null);
  const [serviceAckError, setServiceAckError] = useState("");
  const [operationAlerts, setOperationAlerts] = useState({
    sales: { pending_sales: 0, pending_qr_orders: 0, staff_calls: 0, checkout_requests: 0, total: 0 },
    kitchen: { new_dine_in_orders: 0 }
  });
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    async function refreshUnread() {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch("/api/pos/news", { cache: "no-store" });
        const body = await response.json() as { data?: { unread_count?: number } };
        if (!disposed && response.ok) setUnreadNewsCount(Math.max(0, Number(body.data?.unread_count ?? 0)));
      } catch {
        // Navigation remains available even during temporary notification outages.
      } finally { inFlight = false; }
    }
    const handleVisible = () => { if (document.visibilityState === "visible") void refreshUnread(); };
    void refreshUnread();
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") void refreshUnread(); }, 60_000);
    window.addEventListener("focus", refreshUnread);
    window.addEventListener("cpi-news-read", refreshUnread);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshUnread);
      window.removeEventListener("cpi-news-read", refreshUnread);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, []);


  useEffect(() => {
    if (sessionRole !== "owner" && sessionRole !== "manager") {
      setUnpaidBillingCount(0);
      return;
    }
    let disposed = false;
    let inFlight = false;
    let lastFetch = 0;

    async function refreshUnpaidBills() {
      if (disposed || inFlight) return;
      inFlight = true;
      lastFetch = Date.now();
      try {
        const response = await fetch("/api/pos/billing/alert-count", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { data?: { unpaid_count?: number } };
        const next = Number(body.data?.unpaid_count);
        if (!disposed && Number.isFinite(next)) setUnpaidBillingCount(Math.max(0, Math.trunc(next)));
      } catch {
        // Keep the last known number if the billing API is temporarily offline.
      } finally {
        inFlight = false;
      }
    }
    const onFocus = () => { if (Date.now() - lastFetch >= 15_000) void refreshUnpaidBills(); };
    const onVisible = () => { if (document.visibilityState === "visible") onFocus(); };
    void refreshUnpaidBills();
    // Update after settlement through IT without a page reload; no rapid polling.
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshUnpaidBills();
    }, 90_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("cpipos-billing-alert-refresh", refreshUnpaidBills);
    window.addEventListener("cpipos-subscription-runtime-changed", refreshUnpaidBills);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("cpipos-billing-alert-refresh", refreshUnpaidBills);
      window.removeEventListener("cpipos-subscription-runtime-changed", refreshUnpaidBills);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionRole]);


  useEffect(() => {
    if (!["owner", "manager", "staff", "kitchen"].includes(sessionRole ?? "")) return;
    let disposed = false;
    let inFlight = false;
    let lastRefresh = 0;

    async function refreshOperationalAlerts() {
      if (disposed || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      lastRefresh = Date.now();
      try {
        const response = await fetch("/api/pos/alerts/menu", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as {
          data?: {
            sales?: { pending_sales?: number; pending_qr_orders?: number; staff_calls?: number; checkout_requests?: number; total?: number };
            kitchen?: { new_dine_in_orders?: number };
            pending_service_requests?: Array<{ id: string; table_id: string; table_code: string; type: "call_staff" | "request_checkout" }>;
          };
        };
        if (disposed || !body.data) return;
        const safe = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));
        const next = body.data;
        setPendingServiceRequests(next.pending_service_requests ?? []);
        setOperationAlerts({
          sales: {
            pending_sales: safe(next.sales?.pending_sales),
            pending_qr_orders: safe(next.sales?.pending_qr_orders),
            staff_calls: safe(next.sales?.staff_calls),
            checkout_requests: safe(next.sales?.checkout_requests),
            total: safe(next.sales?.total)
          },
          kitchen: { new_dine_in_orders: safe(next.kitchen?.new_dine_in_orders) }
        });
      } catch {
        // A temporary offline POS keeps the last confirmed badges. Never sign out.
      } finally {
        inFlight = false;
      }
    }

    const onFocus = () => {
      if (Date.now() - lastRefresh > 10_000) void refreshOperationalAlerts();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    void refreshOperationalAlerts();
    // One read per visible menu per 30 seconds; no high-rate polling.
    const interval = window.setInterval(() => { void refreshOperationalAlerts(); }, 30_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("cpipos-pos-alerts-refresh", refreshOperationalAlerts);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("cpipos-pos-alerts-refresh", refreshOperationalAlerts);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionRole]);

  async function acknowledgeServiceFromInbox(id: string) {
    if (serviceAckBusy) return;
    setServiceAckBusy(id);
    setServiceAckError("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch("/api/pos/table-qr-activity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_id: id, action: "acknowledge" }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error("ack_failed");
      setPendingServiceRequests((current) => current.filter((row) => row.id !== id));
      window.dispatchEvent(new Event("cpipos-pos-alerts-refresh"));
    } catch {
      setServiceAckError("บันทึกรับทราบไม่สำเร็จ กรุณาลองใหม่ (ระบบยกเลิกคำขอที่ค้างเกิน 10 วินาที)");
    } finally {
      window.clearTimeout(timeout);
      setServiceAckBusy(null);
    }
  }

  function handleNavigate(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (pathname === href) event.preventDefault();
  }

  function renderLock(locked: boolean) {
    if (!locked) return null;
    return <span className={`ml-auto inline-flex text-slate-300 ${collapsed && !isHorizontal ? "absolute right-1 top-1" : ""}`}><LockIcon /></span>;
  }

  return (
    <>
    <nav className={isHorizontal ? "flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-contain" : "grid gap-1"} aria-label={t(lang, "pos_menu_staff_aria")} suppressHydrationWarning>
      {menuItems.map((item) => {
        const active = pathname === item.href;
        const menuLocked = !isPosMenuEnabled(posMenuKeyForRoute(item.href) ?? "", menuPolicy);
        const opticalBasicHistory = isCustom && opticalMenuAllowed && item.href === "/preview/pos/sales-list";
        const featureLocked = !opticalBasicHistory && Boolean(enabledFeatures !== null && item.feature && enabledFeatures?.[item.feature] === false);
        const locked = menuLocked || featureLocked;
        const operationalCount = item.href === "/preview/pos"
          ? operationAlerts.sales.total
          : item.href === "/preview/pos/kitchen"
            ? operationAlerts.kitchen.new_dine_in_orders
            : 0;
        const operationalTitle = item.href === "/preview/pos"
          ? `บิลขายค้าง ${operationAlerts.sales.pending_sales} · QR รอรับ ${operationAlerts.sales.pending_qr_orders} · เรียกพนักงาน ${operationAlerts.sales.staff_calls} · ขอเช็กบิล ${operationAlerts.sales.checkout_requests}`
          : `ออร์เดอร์โต๊ะรอครัวรับ ${operationAlerts.kitchen.new_dine_in_orders}`;
        return (
          <Fragment key={item.href}>
          <Link
            href={item.href}
            aria-current={active?"page":undefined}
            onClick={(event) => menuLocked ? (event.preventDefault(), onLockedMenu(item.label)) : featureLocked ? (event.preventDefault(), onLockedFeature()) : handleNavigate(event, item.href)}
            className={entryClass({ active, locked, horizontal: isHorizontal, collapsed })}
            title={menuLocked ? (lang === "lo" ? "ລັອກໂດຍຝ່າຍ IT" : lang === "th" ? "ล็อกโดยผู้ดูแลระบบ IT" : "Locked by IT") : featureLocked ? (lang === "th" ? POS_MENU_LOCK_TITLE_TH : POS_MENU_LOCK_TITLE_EN) : operationalCount > 0 ? operationalTitle : collapsed && !isHorizontal ? item.label : undefined}
            aria-disabled={locked}
          >
            <span className="inline-flex w-4 justify-center" aria-hidden><MenuIcon name={item.icon} /></span>
            {(!collapsed || isHorizontal) ? <span className="truncate text-[13px]">{item.label}</span> : null}
            {!locked && operationalCount > 0 ? (
              <span
                role="status"
                data-pos-operational-badge="true"
                aria-label={operationalTitle}
                title={operationalTitle}
                className={`inline-flex min-h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold leading-none text-white ${item.href === "/preview/pos" ? "bg-rose-500" : "bg-amber-500"} ${collapsed && !isHorizontal ? "absolute right-1 top-1" : "ml-auto"}`}
              >
                {operationalCount > 99 ? "99+" : operationalCount}
              </span>
            ) : null}
            {renderLock(locked)}
          </Link>
          {item.href === "/preview/pos" && !locked && isCustom && opticalMenuAllowed && isPosMenuEnabled("main.sales_list",menuPolicy) && operationAlerts.sales.pending_sales>0 ? (
            <Link href="/preview/pos/sales-list?pending_bills=1#optical-pending-bills" className="min-h-11 rounded-lg bg-rose-950/35 px-3 py-2 text-xs font-semibold text-rose-100" title="Pending sales" aria-label={lang==="lo"?"ກວດສອບບິນຂາຍຄ້າງ":lang==="en"?"Inspect pending sales":"ตรวจสอบบิลขายค้าง"}>
              {collapsed&&!isHorizontal?"!":lang==="lo"?"ບິນຂາຍຄ້າງ":lang==="en"?"Pending sales":"ตรวจสอบบิลขายค้าง"} {operationAlerts.sales.pending_sales}
            </Link>
          ):null}
          {item.href === "/preview/pos" && !locked && pendingServiceRequests.length > 0 ? (
            <button type="button"
              onClick={() => { setServiceAckError(""); setServiceInboxOpen(true); }}
              className={`rounded-lg px-3 py-1.5 text-left text-xs font-semibold text-amber-200 transition hover:bg-white/10 ${collapsed && !isHorizontal ? "text-center" : "pl-7"}`}
              title="ดูรายการโต๊ะที่เรียกพนักงานและขอเช็กบิล"
              aria-label={`ดูคำขอ QR ที่ต้องรับทราบ ${pendingServiceRequests.length} รายการ`}>
              {collapsed && !isHorizontal ? "🔔" : `คำขอ QR รอรับทราบ ${pendingServiceRequests.length}`}
            </button>
          ) : null}
          </Fragment>
        );
      })}

      <Link
        href="/preview/pos/news"
        onClick={(event) => handleNavigate(event, "/preview/pos/news")}
        className={entryClass({ active: pathname === "/preview/pos/news", locked: false, horizontal: isHorizontal, collapsed })}
        title={collapsed && !isHorizontal ? (lang === "en" ? "Announcements" : lang === "lo" ? "ແຈ້ງຂ່າວສານ" : "แจ้งข่าวสาร") : undefined}
        aria-label={lang === "en" ? "Announcements" : lang === "lo" ? "ແຈ້ງຂ່າວສານ" : "แจ้งข่าวสาร"}
      >
        <span className={`inline-flex w-4 justify-center ${unreadNewsCount > 0 ? "text-amber-300" : "text-slate-300"}`} aria-hidden>
          <MenuIcon name="bell" />
        </span>
        {(!collapsed || isHorizontal) ? <span className="truncate text-[13px]">{lang === "en" ? "Announcements" : lang === "lo" ? "ແຈ້ງຂ່າວສານ" : "แจ้งข่าวสาร"}</span> : null}
        {unreadNewsCount > 0 ? <span aria-label={`${unreadNewsCount} unread announcements`} className="ml-auto rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-950">{unreadNewsCount > 99 ? "99+" : unreadNewsCount}</span> : null}
      </Link>

      {moreVisible && (!isCustom || isCustomPosMenuVisible("main.more", menuPolicy, true)) ? (
        <Link
          href="/preview/pos/more"
          onClick={(event) => morePolicyLocked ? (event.preventDefault(), onLockedMenu(t(lang, "pos_menu_more"))) : handleNavigate(event, "/preview/pos/more")}
          className={entryClass({ active: isMoreActive, locked: morePolicyLocked, horizontal: isHorizontal, collapsed })}
          title={collapsed && !isHorizontal ? t(lang, "pos_menu_more") : morePolicyLocked ? (lang === "lo" ? "ລັອກໂດຍຝ່າຍ IT" : lang === "th" ? "ล็อกโดยผู้ดูแลระบบ IT" : "Locked by IT") : undefined}
          aria-disabled={morePolicyLocked}
        >
          <span className="inline-flex w-4 justify-center" aria-hidden><MenuIcon name="more" /></span>
          {(!collapsed || isHorizontal) ? <span className="truncate text-[13px]">{t(lang, "pos_menu_more")}</span> : null}
          {renderLock(morePolicyLocked)}
        </Link>
      ) : null}

      {(sessionRole === "owner" || sessionRole === "manager") && (!isCustom || isCustomPosMenuVisible("main.package_payment", menuPolicy, true)) ? (
        <Link
          href="/preview/pos/payments/package"
          onClick={(event) => billingPolicyLocked ? (event.preventDefault(), onLockedMenu(billingLabel)) : handleNavigate(event, "/preview/pos/payments/package")}
          className={entryClass({ active: pathname === "/preview/pos/payments/package", locked: billingPolicyLocked, horizontal: isHorizontal, collapsed })}
          title={collapsed && !isHorizontal ? billingLabel : billingPolicyLocked ? (lang === "lo" ? "ລັອກໂດຍຝ່າຍ IT" : lang === "th" ? "ล็อกโดยผู้ดูแลระบบ IT" : "Locked by IT") : undefined}
          aria-disabled={billingPolicyLocked}
        >
          <span className="inline-flex w-4 justify-center" aria-hidden><MenuIcon name="payment" /></span>
          {(!collapsed || isHorizontal) ? <span className="truncate text-[13px]">{billingLabel}</span> : null}
          {unpaidBillingCount > 0 ? (
            <span
              role="status"
              aria-label={`มีบิลค้างชำระ ${unpaidBillingCount} ใบ`}
              title={`มีบิลค้างชำระ ${unpaidBillingCount} ใบ`}
              className={`inline-flex min-h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-extrabold leading-none text-white ${collapsed && !isHorizontal ? "absolute right-1 top-1" : "ml-auto"}`}
            >
              {unpaidBillingCount > 99 ? "99+" : unpaidBillingCount}
            </span>
          ) : null}
          {renderLock(billingPolicyLocked)}
        </Link>
      ) : null}
    </nav>
    {serviceInboxOpen ? (
      <div className="fixed inset-0 z-[450] flex items-center justify-center bg-slate-950/60 p-4"
        role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setServiceInboxOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-label="คำขอเรียกพนักงานจาก QR"
          className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-extrabold">คำขอ QR ที่ยังรอพนักงานรับทราบ</h2>
            <button type="button" onClick={() => setServiceInboxOpen(false)}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm">ปิด</button>
          </div>
          <p className="mt-2 text-xs text-slate-600">คำขอจะหายเมื่อกดรับทราบ ไม่กระทบออร์เดอร์อาหารหรือสถานะบิล</p>
          {serviceAckError ? <p role="alert" className="mt-2 rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{serviceAckError}</p> : null}
          <div className="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto">
            {pendingServiceRequests.length === 0 ? (
              <p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">ไม่มีคำขอเรียกพนักงานค้างอยู่</p>
            ) : pendingServiceRequests.map((item) => (
              <article key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                <div className="min-w-0">
                  <p className="font-bold">{item.type === "call_staff" ? "🔔 เรียกพนักงาน" : "💳 ขอเช็กบิล"}</p>
                  <p className="mt-1 text-sm text-slate-600">{item.table_code}</p>
                </div>
                <button type="button" onClick={() => void acknowledgeServiceFromInbox(item.id)}
                  disabled={serviceAckBusy !== null}
                  className="shrink-0 rounded-xl bg-blue-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
                  {serviceAckBusy === item.id ? "กำลังบันทึก..." : "รับทราบ"}
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>
    ) : null}
    </>
  );
}
