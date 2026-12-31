"use client";

import Image from "next/image";
import { CustomAgreementAcceptance } from "./custom-agreement-acceptance";
import type {Language} from "@/lib/i18n";
import {loUi} from "@/lib/lao-pos-ui";
import { PosSupportChat } from "@/components/pos-preview/pos-support-chat";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PosSubscriptionCenterData } from "@/lib/services/pos-subscription-center-service";
import { getPreparedCustomPaymentAmount } from "@/lib/prepared-custom-payment";

type Tab = "overview" | "packages" | "renew" | "notice" | "ai" | "history" | "documents";
type Envelope<T> = { data?: T; error?: { code?: string; message?: string } };
type IconName = "payment" | "refresh" | "store" | "calendar" | "chart" | "bank" | "copy" |
  "crown" | "file" | "check" | "support" | "upload" | "send" | "clock" | "mail" | "phone" |
  "history" | "wallet" | "info";

const LABELS: Record<string, string> = {
  active: "ใช้งานอยู่", trial: "ทดลองใช้งาน", suspended: "ระงับบริการ",
  expired: "หมดอายุ", locked: "ถูกล็อกบริการ", cancelled: "ยกเลิกสัญญา",
  no_contract: "ยังไม่มีสัญญา", pending: "รอตรวจสอบ", under_review: "กำลังตรวจสอบ",
  approved: "อนุมัติแล้ว", rejected: "ปฏิเสธ", cancelled_request: "ยกเลิก"
};

const ICONS: Record<IconName, ReactNode> = {
  payment: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M7 15h4" /></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.5 9A7.5 7.5 0 0 1 18.6 7L20 12M4 12l1.4 5A7.5 7.5 0 0 0 18.5 15" /></>,
  store: <><path d="M3 10h18l-2-6H5l-2 6ZM5 10v10h14V10M9 20v-6h6v6" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 10h18" /></>,
  chart: <><path d="M4 20V11l5-4 4 4 7-7M9 20v-9M14 20v-6M20 20v-9" /></>,
  bank: <><path d="m3 9 9-6 9 6H3ZM5 10v9M10 10v9M14 10v9M19 10v9M3 21h18" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  crown: <><path d="m2 8 5 4 5-8 5 8 5-4-2 12H4L2 8Z" /></>,
  file: <><path d="M6 2h8l5 5v14H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM14 2v6h5M8 13h8M8 17h8" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m7 12 3 3 7-7" /></>,
  support: <><path d="M4 14v-2a8 8 0 1 1 16 0v2M4 13H2v5h5v-5H4Zm16 0h2v5h-5v-5h3ZM20 18c0 3-3 4-8 4" /></>,
  upload: <><path d="M12 16V4m-5 5 5-5 5 5M4 17v3h16v-3" /></>,
  send: <><path d="m22 2-7 20-4-9-9-4 20-7ZM11 13 22 2" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l4 2" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 7 9-7" /></>,
  phone: <><path d="M7 3H4l-1 5c1 6 7 12 13 13l5-1v-3l-5-3-3 3a16 16 0 0 1-6-6l3-3-3-5Z" /></>,
  history: <><path d="M3 11a9 9 0 1 1 2 6M3 4v7h7M12 7v6l4 2" /></>,
  wallet: <><rect x="3" y="6" width="18" height="15" rx="2" /><path d="M3 10h18M7 6V3h11M16 15h2" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7h.01" /></>
};

function Icon({ name, size = 20, className = "" }: { name: IconName; size?: number; className?: string }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className={"shrink-0 " + className}>{ICONS[name]}</svg>;
}

const box = "min-w-0 rounded-2xl border border-[#e2e9f6] bg-white shadow-[0_5px_20px_rgba(23,50,95,0.05)]";
const field = "mt-1.5 block w-full min-w-0 rounded-xl border border-[#d7e2f4] bg-white px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-500";

function formatMoney(number: number | null, currency = "THB") {
  return number == null ? "ยังไม่กำหนดราคา" :
    new Intl.NumberFormat("th-TH", { style: "currency", currency }).format(number);
}
function formatDate(value: string | null, lang:Language="th") {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Intl.DateTimeFormat(lang==="lo"?"lo-LA":"th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" })
    .format(new Date(value));
}
function billingDueLabel(value: string | null | undefined) {
  const labels: Record<string,string> = {
    open: "รอชำระ",
    due: "ถึงกำหนดชำระ",
    overdue: "เกินกำหนดชำระ",
    upcoming: "ยังไม่ถึงกำหนด",
    pending: "รอดำเนินการ",
    under_review: "รอตรวจสอบการชำระ",
    provisional_review: "เปิดใช้งานชั่วคราว · IT ตรวจสอบ",
    support_required: "ติดต่อ Support",
    trial: "ทดลองใช้งาน",
    trial_due: "Trial ใกล้หมด · รอชำระเพื่อใช้งานต่อ",
    prepaid: "ชำระล่วงหน้าแล้ว",
    not_payable: "ไม่เรียกเก็บ"
  };
  const normalized = String(value ?? "");
  return labels[normalized] || normalized || "—";
}
function limitText(value: number | null | undefined, suffix = "") {
  return value == null ? "ตามสัญญา" : `${new Intl.NumberFormat("th-TH").format(value)}${suffix}`;
}
function salesModeText(row: PosSubscriptionCenterData["packages"][number]) {
  if (row.contact_sales || row.sales_mode_limit == null) return "กำหนดตามสัญญา";
  return row.sales_mode_limit >= 5 ? "ครบ 5 โหมด" : `สูงสุด ${row.sales_mode_limit} โหมด`;
}
function aiText(row: PosSubscriptionCenterData["packages"][number]) {
  if (row.contact_sales) return "กำหนดตามสัญญา";
  if (row.ai_included) return row.ai_monthly_requests ? `รวม ${new Intl.NumberFormat("th-TH").format(row.ai_monthly_requests)} ครั้ง/เดือน` : "รวม CpiPOS AI";
  if (row.ai_addon_available) return `Add-on ${formatMoney(row.ai_addon_monthly_price)}/เดือน`;
  return "ไม่รวม";
}
function ToneIcon({ icon, tone = "blue", size = 22 }: {
  icon: IconName; tone?: "blue" | "green" | "purple" | "orange"; size?: number;
}) {
  const tones = { blue: "bg-blue-50 text-blue-600", green: "bg-emerald-50 text-emerald-600",
    purple: "bg-violet-50 text-violet-600", orange: "bg-orange-50 text-orange-600" };
  return <span className={"inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl " + tones[tone]}>
    <Icon name={icon} size={size} /></span>;
}
function StepLabel({ number, children }: { number: number; children: ReactNode }) {
  return <span className="flex items-center gap-2 text-[13px] font-bold text-slate-700">
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e9f2ff] text-sm font-black text-blue-700">
      {number}
    </span>{children}
  </span>;
}
function SummaryCard({ label, value, detail, icon, tone }: {
  label: string; value: ReactNode; detail?: string; icon: IconName;
  tone: "blue" | "green" | "purple" | "orange";
}) {
  return <article className={box + " flex h-full min-h-[104px] items-start gap-3 px-4 py-4 sm:px-5"}>
    <ToneIcon icon={icon} tone={tone} />
    <div className="min-w-0 pt-0.5">
      <p className="text-xs font-semibold text-[#71809b]">{label}</p>
      <div className="mt-1 break-words text-[19px] font-extrabold leading-snug text-[#14213c]">{value}</div>
      {detail ? <p className="mt-1 text-xs leading-5 text-[#647491]">{detail}</p> : null}
    </div>
  </article>;
}

const tabs: Array<{ key: Tab; label: string; icon: IconName }> = [
  { key: "overview", label: "ภาพรวม", icon: "chart" },
  { key: "packages", label: "เลือก / อัปเกรดแพ็กเกจ", icon: "crown" },
  { key: "renew", label: "ต่ออายุ / เปลี่ยนแพ็กเกจ", icon: "wallet" },
  { key: "notice", label: "แจ้งชำระเงิน", icon: "payment" },
  { key: "ai", label: "ซื้อ CpiPOS AI เพิ่ม", icon: "crown" },
  { key: "history", label: "ประวัติ", icon: "history" },
  { key: "documents", label: "เอกสาร", icon: "file" }
];

export function PosSubscriptionCenter({ initial, isOwner, showContactActions = true, lang = "th" }: {
  initial: PosSubscriptionCenterData;
  isOwner: boolean;
  showContactActions?: boolean;
  lang?:Language;
}) {
  const [snapshot, setSnapshot] = useState(initial);
  const [agreementOpen, setAgreementOpen] = useState(false);
  const ui=(value:string)=>loUi(lang,value);
  const initialPending = initial.requests.find((row) => ["pending", "under_review"].includes(row.status));
  const [tab, setTab] = useState<Tab>("overview");
  const [selectedPackage, setSelectedPackage] = useState(initialPending?.package_id ||
    initial.contract.package_id || initial.packages[0]?.id || "");
  const [interval, setInterval] = useState(initialPending?.billing_interval === "yearly" ||
    (!initialPending && initial.contract.billing_interval === "yearly") ? "yearly" : "monthly");
  const [note, setNote] = useState("");
  const [slip, setSlip] = useState<File | null>(null);
  const [lineOpen, setLineOpen] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  const [billingCyclesOpen, setBillingCyclesOpen] = useState(false);
  const [aiCheckoutOpen, setAiCheckoutOpen] = useState(false);
  const [infoPopup, setInfoPopup] = useState<"bank" | "line" | "support" | null>(null);
  const [successPopup, setSuccessPopup] = useState("");
  const [successPopupTitle, setSuccessPopupTitle] = useState("ส่งข้อมูลสำเร็จ");
  const [successPopupAction, setSuccessPopupAction] = useState<"close" | "notice" | "history" | "overview">("close");
  const [successPopupButton, setSuccessPopupButton] = useState("รับทราบ");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const requestKey = useRef<string | null>(null);
  const deepLinkHandledRef = useRef(false);

  const pending = snapshot.requests.find((row) => ["pending", "under_review"].includes(row.status));
  const lastRequest = snapshot.requests[0];
  const demo = snapshot.contract.is_internal_demo;
  const billingDue = snapshot.billing_due;
  const supportRequired = Boolean(billingDue?.support_required || billingDue?.status === "support_required");
  const selfServiceAllowed = billingDue?.self_service_payment_allowed !== false && !supportRequired;
  const hasBank = Boolean(snapshot.issuer.account_number || snapshot.issuer.promptpay_id);
  const isCurrentCustomPreparedPayment = Boolean(pending && pending.package_code === "custom" &&
    pending.kind === "payment_notice" && pending.created_by_it &&
    snapshot.contract.package_code === "custom" && pending.package_id === snapshot.contract.package_id);
  const preparedCustomPaymentAmount = isCurrentCustomPreparedPayment
    ? getPreparedCustomPaymentAmount(pending, billingDue, snapshot.contract.package_id) : null;
  const pendingCanAcceptPayment = Boolean(pending && !pending.has_evidence &&
    (pending.kind === "renewal_intent" || (pending.kind === "payment_notice" && pending.created_by_it)) &&
    (!isCurrentCustomPreparedPayment || preparedCustomPaymentAmount !== null));
  // A pre-existing renewal awaiting its slip is already part of the current
  // billing cycle. The open request disables NEW self-service payments, but must
  // not disable its own evidence-upload form. The API enforces the exact request ID.
  const completingPendingPayment = tab === "notice" && pendingCanAcceptPayment && !supportRequired;
  const canSubmit = isOwner && !demo && !busy &&
    (selfServiceAllowed || completingPendingPayment) &&
    (!pending || completingPendingPayment);
  const packageRow = useMemo(() =>
    snapshot.packages.find((row) => row.id === selectedPackage), [selectedPackage, snapshot.packages]);
  const currentPackageRow = useMemo(() =>
    snapshot.packages.find((row) => row.id === snapshot.contract.package_id) ?? null,
    [snapshot.packages, snapshot.contract.package_id]);
  const aiAddonAvailable = Boolean(currentPackageRow?.ai_addon_available && currentPackageRow?.ai_addon_monthly_price);
  const aiAddonDue = currentPackageRow?.ai_addon_monthly_price ?? null;
  const aiPurchaseReady = Boolean(aiAddonAvailable && aiAddonDue);
  const aiCheckoutActive = tab === "ai" && aiPurchaseReady && aiCheckoutOpen;
  const isCustomSelection = Boolean(packageRow?.contact_sales || packageRow?.quota_mode === "custom" || packageRow?.code === "custom");
  const isPendingCustomQuote = pending?.kind === "custom_quote_request";
  const cycleLabel = ui(snapshot.contract.billing_interval === "yearly" ? "รายปี" : "รายเดือน");
  const due = tab === "notice" && isCurrentCustomPreparedPayment ? preparedCustomPaymentAmount :
    packageRow?.id === snapshot.contract.package_id && interval === snapshot.contract.billing_interval
    ? snapshot.contract.amount_per_cycle
    : interval === "yearly" ? packageRow?.yearly_price ?? null : packageRow?.monthly_price ?? null;
  const displayCyclePrice = snapshot.contract.amount_per_cycle ?? preparedCustomPaymentAmount;
  const priceLabel = demo ? ui("ยกเว้นการเรียกเก็บ") :
    snapshot.contract.package_code === "custom" && displayCyclePrice === null
      ? ui("ตามสัญญา") : formatMoney(displayCyclePrice, snapshot.contract.currency);
  const expiryLabel = demo ? ui("ไม่กำหนดวันหมดอายุ") : formatDate(snapshot.contract.expires_at,lang);
  const dayCount = demo ? ui("บัญชีภายใน") : snapshot.contract.days_remaining === null ? ui("ยังไม่กำหนด") :
    snapshot.contract.days_remaining < 0 ? "เกิน " + Math.abs(snapshot.contract.days_remaining) + " วัน" :
    snapshot.contract.days_remaining + " วัน";
  const customAgreementAvailable = !demo && snapshot.contract.package_code === "custom";
  const approvedCustomRequest = pending?.created_by_it && pending.package_code === "custom" ? pending : null;
  const agreementPrice = approvedCustomRequest?.expected_amount ?? snapshot.contract.amount_per_cycle;
  const agreementInterval = approvedCustomRequest?.billing_interval ?? snapshot.contract.billing_interval;
  const agreementClauses = [
    "ระยะเวลาสัญญา 12 เดือน นับจากวันที่รับชำระค่าบริการรอบแรกสำเร็จตามหลักฐานที่บริษัทตรวจสอบ ไม่เริ่มนับใหม่ทุกเดือน",
    "ชำระค่าบริการตามรอบและอัตราที่ IT อนุมัติ ผ่าน CpiPOS หรือ LINE ทางการ โดยใช้บัญชีบริษัทหรือบัญชีฉุกเฉินที่ประกาศรับรองเท่านั้น",
    "ผู้ให้บริการจัดให้มีช่องทางดูแลและ Support ตลอด 24 ชั่วโมง ทุกวัน",
    "ลูกค้าได้รับสิทธิใช้ซอฟต์แวร์ตามสัญญา ไม่ได้รับกรรมสิทธิ์หรือซอร์สโค้ด มีสิทธิขอสำเนาข้อมูลที่บันทึกในระบบ",
    "ผู้ให้บริการดูแลความปลอดภัยและสำรองข้อมูล หากเกิดเหตุโจรกรรมหรือโจมตีระบบจะดำเนินการกู้คืนข้อมูลเท่าที่ทำได้ ส่วนความเสียหายจากช่องโหว่ฝั่งลูกค้าอยู่ภายใต้ความรับผิดตามสาเหตุและกฎหมาย",
    "เมื่อสิ้นสุดระยะเวลาบริการที่ชำระเงินแล้วและไม่มีการต่ออายุ บริษัทให้ระยะผ่อนผัน 2 เดือนปฏิทินนับจากวันหมดอายุแพ็กเกจตามสิทธิและสถานะที่ระบบกำหนด หากยังไม่ต่ออายุเมื่อครบระยะผ่อนผัน ระบบจะระงับสิทธิการใช้งานและเก็บรักษาข้อมูลเพิ่มเติมอีก 30 วัน เพื่อให้ลูกค้าติดต่อขอรับข้อมูลที่มีอยู่หรือดำเนินการต่ออายุ เมื่อครบกำหนดดังกล่าว ระบบจะส่งรายการให้ฝ่าย IT ตรวจสอบก่อนดำเนินการตามนโยบายการเก็บรักษาและลบข้อมูล รวมถึงข้อกำหนดทางกฎหมาย โดยไม่ถือว่าเป็นการลบข้อมูลอัตโนมัติทันทีเมื่อครบกำหนด",
    "สัญญาจริงต้องมีหลักฐานการยอมรับทางอิเล็กทรอนิกส์และการรับชำระที่ตรวจสอบแล้ว ไม่ต้องมีลายเซ็นลูกค้าบนกระดาษ"
  ];
  const agreementDetails = [
    ["ผู้ให้บริการ", snapshot.issuer.name],
    ["ผู้รับบริการ", snapshot.store.name],
    ["ที่อยู่", snapshot.store.company_address || "ยังไม่ได้ระบุในข้อมูลร้านค้า"],
    ["รหัสร้าน", snapshot.store.code],
    ["แพ็กเกจ", "CUSTOM"],
    ["ค่าบริการ", formatMoney(agreementPrice, snapshot.contract.currency)],
    ["รอบชำระ", agreementInterval === "yearly" ? "รายปี" : "รายเดือน"]
  ];
  function printAgreementDraft() {
    const popup = window.open("", "_blank");
    if (!popup) { setError("กรุณาอนุญาตหน้าต่างใหม่เพื่อพิมพ์เอกสาร"); return; }
    popup.opener = null;
    const doc = popup.document;
    doc.title = "CpiPOS CUSTOM - ร่างสัญญา";
    doc.documentElement.lang = "th";
    const style = doc.createElement("style");
    style.textContent = "@page{size:A4;margin:18mm}body{font-family:Tahoma,sans-serif;color:#172d49;font-size:13px;line-height:1.65}h1{font-size:21px}h2{font-size:16px}li{margin-bottom:8px}p{margin:5px 0}header{border-bottom:2px solid #175b9b;padding-bottom:12px}footer{margin-top:28px}";
    doc.head.append(style);
    const append = (tag: string, content: string, parent: HTMLElement = doc.body) => {
      const node = doc.createElement(tag);
      node.textContent = content;
      parent.append(node);
      return node;
    };
    const logo = doc.createElement("img");
    logo.alt = "CpiPOS";
    logo.style.width = "128px";
    logo.style.height = "auto";
    doc.body.append(logo);
    append("h1", "CpiPOS CUSTOM | ร่างสัญญาให้บริการ");
    append("p", "ฉบับร่างเพื่อพิจารณาเท่านั้น — ยังไม่ใช่หลักฐานสัญญาที่มีผล");
    agreementDetails.forEach(([label, value]) => append("p", label + ": " + value));
    append("h2", "เงื่อนไขมาตรฐาน");
    const list = append("ol", "");
    agreementClauses.forEach(clause => append("li", clause, list));
    append("footer", "ลงนามกรรมการผู้มีอำนาจ: ________________________");
    const print = () => { popup.focus(); popup.print(); };
    logo.addEventListener("load", print, { once: true });
    logo.addEventListener("error", print, { once: true });
    logo.src = new URL("/brand/cpipos-logo.png", window.location.origin).href;
  }
  const statusLabel = demo ? ui("บัญชีทดสอบภายใน") :
    ui(LABELS[snapshot.contract.status] || snapshot.contract.status);

  function changed() {
    requestKey.current = null;
    setError("");
    setMessage("");
  }
  function selectTab(next: Tab) { setTab(next); setError(""); }
  function openTab(next: Tab) {
    if (next === "ai") setAiCheckoutOpen(false);
    if (next === "notice" && pendingCanAcceptPayment && pending) {
      setSelectedPackage(pending.package_id || "");
      setInterval(pending.billing_interval === "yearly" ? "yearly" : "monthly");
    }
    selectTab(next);
    setPopupOpen(true);
    setInfoPopup(null);
  }
  function choosePackage(row: PosSubscriptionCenterData["packages"][number]) {
    if (!isOwner || demo || pending) return;
    setSelectedPackage(row.id);
    setInterval("monthly");
    changed();
    setTab("renew");
  }
  function closePopup() {
    setPopupOpen(false);
    setBillingCyclesOpen(false);
    setAiCheckoutOpen(false);
    setInfoPopup(null);
    setError("");
  }

  function showResultPopup(input: {
    title: string;
    message: string;
    action?: "close" | "notice" | "history" | "overview";
    button?: string;
  }) {
    setSuccessPopupTitle(input.title);
    setSuccessPopup(input.message);
    setSuccessPopupAction(input.action ?? "close");
    setSuccessPopupButton(input.button ?? "รับทราบ");
  }

  function continueFromResultPopup() {
    const action = successPopupAction;
    setSuccessPopup("");
    if (action === "notice") {
      selectTab("notice");
      setPopupOpen(true);
      return;
    }
    if (action === "history") {
      selectTab("history");
      setPopupOpen(true);
      return;
    }
    if (action === "overview") {
      selectTab("overview");
    }
  }

  const reload = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch("/api/pos/billing/overview", { cache: "no-store" });
      const json = await response.json() as Envelope<PosSubscriptionCenterData>;
      if (!response.ok || !json.data) throw new Error(json.error?.message || "โหลดข้อมูลไม่สำเร็จ");
      setSnapshot(json.data);
      window.dispatchEvent(new Event("cpipos-billing-alert-refresh"));
      const open = json.data.requests.find((row) => ["pending", "under_review"].includes(row.status));
      if (open) {
        setSelectedPackage(open.package_id || "");
        setInterval(open.billing_interval === "yearly" ? "yearly" : "monthly");
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "โหลดข้อมูลไม่สำเร็จ"); }
    finally { setRefreshing(false); }
  }, []);

  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "ai-addon") {
        deepLinkHandledRef.current = true;
        setTab("ai");
        setPopupOpen(true);
      } else if (params.get("mode") === "payment-notice" && isOwner && !demo &&
          pendingCanAcceptPayment && !supportRequired && pending) {
        deepLinkHandledRef.current = true;
        setSelectedPackage(pending.package_id || "");
        setInterval(pending.billing_interval === "yearly" ? "yearly" : "monthly");
        setTab("notice");
        setPopupOpen(true);
      }
    } catch {
      // Optional deep-link only.
    }
  }, [aiAddonDue, isOwner, demo, pendingCanAcceptPayment, supportRequired, pending]);

  useEffect(() => {
    const onRuntimeChanged = () => { void reload(); };
    window.addEventListener("cpipos-subscription-runtime-changed", onRuntimeChanged);
    return () => window.removeEventListener("cpipos-subscription-runtime-changed", onRuntimeChanged);
  }, [reload]);

  async function submit(kind: "renewal_intent" | "payment_notice" | "custom_quote_request" | "ai_addon_payment") {
    const targetPackage = kind === "ai_addon_payment" ? currentPackageRow : packageRow;
    if (!canSubmit || !targetPackage) return;
    const paymentKind = kind === "payment_notice" || kind === "ai_addon_payment";
    if (kind === "ai_addon_payment" && (!aiAddonAvailable || !aiAddonDue)) {
      setError("แพ็กเกจปัจจุบันยังไม่มี AI Add-on ที่ฝ่าย IT เปิดขาย");
      return;
    }
    if (paymentKind) {
      if (!hasBank || !slip) { setError("โปรดตรวจสอบบัญชีรับเงินและแนบสลิปก่อนส่ง"); return; }
      if (!["image/jpeg", "image/png", "image/webp"].includes(slip.type)) {
        setError("รองรับสลิป JPG, PNG และ WebP เท่านั้น"); return;
      }
      if (slip.size > 4 * 1024 * 1024) { setError("สลิปต้องมีขนาดไม่เกิน 4 MB"); return; }
    }
    if (!requestKey.current) {
      requestKey.current = kind === "payment_notice" && pendingCanAcceptPayment && pending
        ? pending.id : crypto.randomUUID();
    }
    setBusy(true); setError(""); setMessage("");
    const form = new FormData();
    form.set("request_key", requestKey.current);
    form.set("kind", kind);
    form.set("package_id", targetPackage.id);
    form.set("billing_interval", kind === "ai_addon_payment" || kind === "custom_quote_request" ? "monthly" : interval);
    form.set("note", kind === "custom_quote_request" ? "" : note);
    if (paymentKind && slip) form.set("slip", slip);
    try {
      const response = await fetch("/api/pos/billing/requests", { method: "POST", body: form });
      const json = await response.json() as Envelope<{
        id: string;
        status: string;
        already_submitted: boolean;
        provisional_access_granted?: boolean;
        slip_scan?: {
          status: "verified" | "needs_review" | "error";
          parsed: { amount: number | null; payer_name: string | null; transfer_datetime: string | null; reference_no: string | null };
          checks: { passed: boolean; issues: string[] };
        } | null;
      }>;
      if (!response.ok || !json.data) throw new Error(json.error?.message || "ส่งคำขอไม่สำเร็จ");
      requestKey.current = null;
      if (kind === "ai_addon_payment") {
        setMessage("บันทึกการชำระ CpiPOS AI Add-on แล้ว รอ IT ตรวจสอบเงินเข้า");
        setAiCheckoutOpen(false);
        setPopupOpen(false);
        selectTab("history");
        showResultPopup({
          title: "ส่งหลักฐาน CpiPOS AI Add-on สำเร็จ",
          message: json.data.slip_scan?.status === "verified"
            ? "ระบบรับหลักฐานการโอนเรียบร้อยแล้ว ขั้นตอนต่อไปฝ่าย IT จะตรวจสอบเงินเข้าบัญชีบริษัท เมื่ออนุมัติแล้วโควตา AI Add-on จะเพิ่มให้ในรอบเดือนปัจจุบัน"
            : "ระบบรับหลักฐานการโอนเรียบร้อยแล้ว รายการถูกส่งให้ฝ่าย IT ตรวจสอบเพิ่มเติม เมื่อยืนยันเงินเข้าเรียบร้อยแล้วโควตา AI Add-on จะถูกเพิ่มให้ในรอบเดือนปัจจุบัน",
          action: "history",
          button: "ดูสถานะการชำระ"
        });
      } else if (kind === "payment_notice") {
        setMessage(json.data.provisional_access_granted
          ? "ตรวจสลิปผ่านแล้ว · เปิด POS ใช้งานได้ทันทีระหว่างรอ IT ยืนยันเงินเข้าจริง"
          : "รับสลิปแล้ว · รอ IT ตรวจสอบรายละเอียดเพิ่มเติม");
        setPopupOpen(false);
        selectTab("history");
        showResultPopup({
          title: json.data.provisional_access_granted
            ? "เปิดใช้งาน POS สำเร็จ · รอ IT ตรวจสอบ"
            : "ส่งหลักฐานการชำระเงินสำเร็จ",
          message: json.data.provisional_access_granted
            ? "ตรวจวันที่ ยอดเงิน บัญชีผู้รับและข้อมูลสลิปเบื้องต้นผ่านแล้ว สามารถใช้งาน POS ได้ทันที ฝ่าย IT ยังจะตรวจเงินเข้าจริงภายหลัง และหาก IT ไม่อนุมัติ ระบบจะล็อกจนกว่า IT จะแก้ไขให้"
            : "ระบบรับสลิปแล้ว แต่ยังไม่เปิด POS อัตโนมัติ เนื่องจากข้อมูลสลิปหรือรอบบิลต้องตรวจสอบเพิ่ม กรุณาติดต่อ Support และรอ IT ตรวจสอบ",
          action: "history",
          button: "ดูสถานะการชำระ"
        });
      } else if (kind === "custom_quote_request") {
        setMessage("ส่งคำขอ CUSTOM แล้ว รอทีม IT ติดต่อกลับ");
        setPopupOpen(false);
        selectTab("overview");
        showResultPopup({
          title: "ส่งคำขอ CUSTOM สำเร็จ",
          message: "ฝ่าย IT ได้รับคำขอแล้ว ขั้นตอนต่อไปทีมงานจะติดต่อเพื่อตกลงราคา จำนวนสาขา เครื่อง ผู้ใช้งาน โควตา และสิทธิ์ ก่อนจัดทำรายการชำระเงิน",
          action: "overview",
          button: "รับทราบ"
        });
      } else {
        setMessage("ส่งคำขอต่ออายุแล้ว ขั้นต่อไปกรุณาแจ้งชำระเงินและแนบสลิป");
        setPopupOpen(false);
        showResultPopup({
          title: "ส่งคำขอต่ออายุสำเร็จ",
          message: "ระบบบันทึกแพ็กเกจและรอบชำระที่เลือกแล้ว ขั้นตอนต่อไปคือแจ้งชำระเงินและแนบหลักฐานการโอนในคำขอเดิม",
          action: "notice",
          button: "ไปแจ้งชำระเงิน"
        });
      }
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ส่งคำขอไม่สำเร็จ"); }
    finally { setBusy(false); }
  }

  async function copyAccount() {
    try {
      await navigator.clipboard.writeText(snapshot.issuer.account_number);
      setCopyStatus("คัดลอกแล้ว");
    } catch {
      setCopyStatus("ไม่สามารถคัดลอกได้ กรุณาคัดลอกเลขบัญชีด้วยตนเอง");
    }
  }

  return <section className="h-full w-full overflow-y-auto bg-[#f7faff] px-3 pb-10 pt-5 sm:px-5 xl:px-7">
    <div className="mx-auto max-w-[1540px] space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4 pb-1">
        <div className="flex min-w-0 items-center gap-3">
          <ToneIcon icon="payment" size={26} />
          <div className="min-w-0">
            <h1 className="text-[23px] font-black leading-tight tracking-tight text-[#10213d] sm:text-[28px]">
              แพ็กเกจและการชำระเงิน
            </h1>
            <p className="mt-1 text-[13px] text-[#687992]">
              ตรวจสอบแพ็กเกจ ต่ออายุ และแจ้งชำระเงินสำหรับร้านของคุณ
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {customAgreementAvailable ? <button type="button" onClick={() => setAgreementOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-2.5 text-sm font-bold text-blue-700">
            <Icon name="file" size={16}/> ร่างสัญญา CUSTOM
          </button> : null}
          <button type="button" disabled={refreshing} onClick={() => void reload()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#d9e4f7] bg-white px-4 py-2.5 text-sm font-bold text-blue-700 shadow-sm transition hover:bg-blue-50 disabled:opacity-50">
            <Icon name="refresh" size={16} />{refreshing ? "กำลังรีเฟรช..." : "รีเฟรชข้อมูล"}
          </button>
        </div>
      </header>

      {error ? <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p> : null}
      {message ? <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p> : null}

      <div className={billingDue && snapshot.promotion ? "grid items-stretch gap-4 xl:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)]" : "grid gap-4"}>
      {billingDue ? <section
        aria-label={ui("สถานะรอบชำระปัจจุบัน")}
        className={"flex h-full min-w-0 flex-col justify-center rounded-2xl border p-4 text-sm shadow-sm " +
          (supportRequired ? "border-rose-200 bg-rose-50 text-rose-900" :
            billingDue.provisional_access_active ? "border-amber-200 bg-amber-50 text-amber-900" :
            billingDue.payable_now ? "border-blue-200 bg-blue-50 text-blue-900" :
            "border-slate-200 bg-white text-slate-700")}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-black">สถานะรอบชำระ · {ui(billingDueLabel(billingDue.status))}</p>
            <p className="mt-1 text-xs leading-5">
              {billingDue.provisional_access_active
                ? "ระบบเปิดใช้งานชั่วคราวระหว่างรอฝ่าย IT ตรวจสอบยอดเงินจริง"
                : supportRequired
                  ? "รอบนี้ปิดการชำระด้วยตนเองแล้ว กรุณาติดต่อ Support เพื่อให้ฝ่าย IT ตรวจสอบ"
                  : billingDue.payable_now
                    ? "ยอดที่ต้องชำระอ้างอิงจากรอบสิทธิ์ปัจจุบัน ไม่ใช้ประวัติ Settlement เก่า"
                    : "สถานะนี้คำนวณจากรอบสิทธิ์แพ็กเกจปัจจุบันของร้าน"}
            </p>
          </div>
          <div className="text-right text-xs leading-5">
            <p><strong>{ui("กำหนดชำระ:")}</strong> {formatDate(billingDue.due_at,lang)}</p>
            <p><strong>{ui("ยอดคงค้าง:")}</strong> {formatMoney(Number(billingDue.outstanding ?? billingDue.amount_due ?? 0), billingDue.currency || "THB")}</p>
            {billingDue.provisional_access_expires_at ? <p><strong>{ui("เปิดชั่วคราวถึง:")}</strong> {formatDate(billingDue.provisional_access_expires_at,lang)}</p> : null}
          </div>
        </div>
      </section> : null}

      {snapshot.promotion ? <section
        aria-label={ui("แจ้งสิทธิส่วนลดแพ็กเกจ")}
        role="status"
        className="flex h-full min-w-0 flex-col justify-between rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-blue-50 p-4 text-sm text-slate-800 shadow-sm"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1">
            <strong className="text-base font-black text-emerald-800">🎁 ยินดีด้วย! ร้านของคุณได้รับสิทธิส่วนลดแพ็กเกจ {snapshot.promotion.percent}%</strong>
            <p className="mt-1 font-semibold">{snapshot.promotion.title}</p>
            <p className="mt-1 text-xs text-slate-600">ใช้ได้กับรอบบิลที่เริ่มระหว่าง {snapshot.promotion.valid_from} ถึง {snapshot.promotion.valid_until} ตามเงื่อนไขการให้สิทธิของ CpiPOS</p>
          </div>
          <div className="w-full shrink-0 rounded-xl border border-emerald-100 bg-white px-4 py-3 text-left shadow-sm sm:w-[174px] sm:text-right">
            <p className="text-xs text-slate-500">ค่าบริการตามเงื่อนไขส่วนลด</p>
            <p className="text-xs text-slate-500 line-through">{formatMoney(snapshot.promotion.regular_amount,snapshot.contract.currency)}</p>
            <strong className="text-xl font-black text-emerald-700">{formatMoney(snapshot.promotion.discounted_amount,snapshot.contract.currency)}</strong>
            <p className="text-xs text-emerald-700">ประหยัด {formatMoney(snapshot.promotion.discount_amount,snapshot.contract.currency)} ต่อรอบ</p>
          </div>
        </div>
        {snapshot.promotion.applies_to_current_due
          ? snapshot.promotion.reflected_in_current_due
            ? <p className="mt-2 rounded-lg bg-emerald-100 p-2 text-xs font-bold text-emerald-900">ส่วนลดถูกนำไปคำนวณในรอบบิลที่แสดงแล้ว ตรวจสอบยอดคงค้างด้านบนก่อนชำระ</p>
            : <p className="mt-2 rounded-lg bg-amber-100 p-2 text-xs text-amber-900">สิทธิได้รับอนุมัติแล้ว แต่ยอดรอบบิลปัจจุบันยังไม่ปรับ กรุณาติดต่อฝ่ายบริการก่อนชำระเงิน</p>
          : <p className="mt-2 rounded-lg bg-blue-100 p-2 text-xs text-blue-900">สิทธิจะเริ่มมีผลเมื่อรอบบิลเข้าช่วงโปรโมชั่น ยอดที่ต้องชำระปัจจุบันยังคงอ้างอิงจากรอบบิลจริงด้านบน</p>}
      </section> : null}
      </div>

      <section aria-label="การดำเนินการเกี่ยวกับแพ็กเกจ" className={box + " p-3 sm:p-4"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
          {[
            ["history","ประวัติการชำระแพ็กเกจ","history"],
            ["documents","เอกสารแพ็กเกจ","file"]
          ].map(([key,label,icon]) => <button type="button" key={key}
            onClick={() => openTab(key as Tab)}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-blue-100 bg-blue-50 px-3.5 py-2.5 text-sm font-bold text-blue-700 transition hover:bg-blue-100">
            <Icon name={icon as IconName} size={16}/>{label}
          </button>)}
          {showContactActions ? <>
            <button type="button" onClick={() => { setInfoPopup("line"); setPopupOpen(true); setLineOpen(true); }}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-bold text-emerald-700 hover:bg-emerald-100">
              LINE · QR ติดต่อบริษัท
            </button>
            <button type="button" onClick={() => { setInfoPopup("support"); setPopupOpen(true); }}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-violet-200 bg-violet-50 px-3.5 py-2.5 text-sm font-bold text-violet-700 hover:bg-violet-100">
              <Icon name="support" size={16}/>ติดต่อสอบถาม / แจ้งปัญหา
            </button>
          </> : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 lg:ml-auto">
          <button type="button" disabled={!isOwner || demo} onClick={() => openTab("ai")}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-violet-200 bg-violet-50 px-4 py-2.5 text-sm font-black text-violet-700 shadow-sm transition hover:bg-violet-100 disabled:opacity-50">
            <Icon name="crown" size={16}/>ซื้อ CpiPOS AI เพิ่ม
          </button>
          <button type="button" disabled={!isOwner || demo} onClick={() => openTab("packages")}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-blue-200 bg-white px-4 py-2.5 text-sm font-black text-blue-700 shadow-sm transition hover:bg-blue-50 disabled:opacity-50">
            <Icon name="crown" size={16}/>เลือก / อัปเกรดแพ็กเกจ
          </button>
          <button type="button" disabled={!isOwner || demo} onClick={() => openTab("renew")}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white shadow-sm disabled:opacity-50">
            <Icon name="wallet" size={16}/>ต่ออายุแพ็กเกจ
          </button>
          <button type="button" disabled={!isOwner || demo} onClick={() => openTab("notice")}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-black text-white shadow-sm disabled:opacity-50">
            <Icon name="payment" size={16}/>แจ้งชำระเงิน
          </button>
          </div>
        </div>
      </section>

      <section aria-label={ui("ข้อมูลแพ็กเกจปัจจุบัน")}
        className="grid gap-0 overflow-hidden rounded-2xl border border-[#cadffc] bg-[linear-gradient(115deg,#ebf5ff_0%,#f2f8ff_65%,#e8f4ff_100%)] shadow-[0_5px_20px_rgba(24,80,170,0.04)] sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex min-w-0 items-center gap-4 px-5 py-5">
          <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[19px] bg-gradient-to-br from-[#3185fb] to-[#1355da] text-white shadow-lg shadow-blue-100">
            <Icon name="store" size={29} />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-500">{ui("รหัสร้าน")}</p>
            <p className="break-words text-xl font-extrabold text-[#122642]">{snapshot.store.code}</p>
            <p className="mt-1 text-xs text-slate-500">{ui("ชื่อร้าน")}</p>
            <p className="break-words text-sm font-bold text-[#122642]">{snapshot.store.name}</p>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-3 border-t border-[#d5e5fa] px-5 py-5 sm:border-l sm:border-t-0">
          <ToneIcon icon="chart" tone="green" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-500">{ui("แพ็กเกจปัจจุบัน")}</p>
            <p className="break-words text-xl font-black text-[#132641]">{snapshot.contract.package_name}</p>
            <span className="mt-1 inline-flex rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-slate-600">
              {demo ? "บัญชีทดสอบ / ติดต่อ IT" : cycleLabel}
            </span>
          </div>
        </div>
        <div className="flex min-w-0 flex-col justify-center border-t border-[#d5e5fa] px-5 py-5 xl:border-l xl:border-t-0">
          <p className="text-xs font-semibold text-slate-500">{ui("สถานะการใช้งาน")}</p>
          <p className={"mt-1 flex items-center gap-2 text-xl font-extrabold " +
            (["active", "trial"].includes(snapshot.contract.status) || demo ? "text-emerald-600" : "text-amber-700")}>
            <span className="h-2.5 w-2.5 rounded-full bg-current" />{statusLabel}
          </p>
          <p className="mt-1 text-xs text-slate-500">{demo ? "ไม่คิดค่าบริการบัญชีภายใน" :
            snapshot.contract.status === "active" ? "ใช้งานได้ปกติ" : "ตรวจสอบสถานะก่อนทำรายการ"}</p>
        </div>
        <div className="flex min-w-0 flex-col justify-center gap-2 border-t border-[#d5e5fa] px-5 py-5 sm:border-l xl:border-t-0">
          <div className="flex items-start gap-2"><Icon name="calendar" size={17} className="mt-0.5 text-blue-600" />
            <div><p className="text-xs text-slate-500">{ui("วันที่เริ่มใช้งาน")}</p>
              <p className="text-sm font-extrabold text-[#152542]">{formatDate(snapshot.contract.started_at,lang)}</p>
            </div>
          </div>
          <div className="flex items-start gap-2"><Icon name="calendar" size={17} className="mt-0.5 text-blue-600" />
            <div><p className="text-xs text-slate-500">{ui("วันหมดอายุ")}</p>
              <p className="text-sm font-extrabold text-[#152542]">{expiryLabel}</p>
            </div>
          </div>
        </div>
      </section>

      <section aria-label={ui("สรุปข้อมูลแพ็กเกจ")} className="grid auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard icon="calendar" tone="green" label={ui("วันคงเหลือ")} value={dayCount}
          detail={demo ? "ไม่เรียกเก็บแพ็กเกจบัญชีภายใน" :
            snapshot.contract.expires_at ? "ถึงวันที่ " + expiryLabel : "รอข้อมูลวันหมดอายุจาก IT"} />
        <SummaryCard icon="wallet" tone="purple" label={ui("ค่าบริการต่อรอบ")} value={priceLabel}
          detail={demo ? "แพ็กเกจ CUSTOM ภายใน" : "รอบชำระ" + cycleLabel} />
        <SummaryCard icon="crown" tone="blue" label={ui("สิทธิ์การใช้งาน")} value={
          <span className="text-base">{demo ? "ไม่จำกัด" : "สาขา / เครื่อง / ผู้ใช้"}</span>}
          detail={demo ? "สาขา / เครื่อง / ผู้ใช้งาน" :
            [snapshot.contract.max_branches, snapshot.contract.max_devices, snapshot.contract.max_users]
              .map((n) => n === null ? "ไม่จำกัด" : String(n)).join(" / ")} />
        <SummaryCard icon="file" tone="orange" label={ui("สถานะคำขอ")}
          value={<span className="text-[17px]">{pending ? LABELS[pending.status] || pending.status :
            lastRequest ? LABELS[lastRequest.status] || lastRequest.status : "ไม่มีคำขอรอดำเนินการ"}</span>}
          detail={pending ? pending.kind === "renewal_intent" ? "รอการแจ้งชำระหรือ IT ตรวจสอบ" :
            "รอ IT ยืนยันยอดรับเงินจริง" :
            lastRequest ? "รายการล่าสุด " + formatDate(lastRequest.submitted_at,lang) : "ยังไม่มีรายการแจ้งชำระ"} />
      </section>

      {pending ? <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <Icon name="info" size={19} className="mt-0.5" />
        <div>
          <p className="font-semibold">{isPendingCustomQuote
            ? "คำขอ CUSTOM อยู่ระหว่างดำเนินการ"
            : `มีคำขอแพ็กเกจรอตรวจสอบ (${ui(LABELS[pending.status] || pending.status)})`}</p>
          <p className="mt-0.5">{isPendingCustomQuote
            ? "ทีม IT จะติดต่อเพื่อตกลงราคา โควตา และสิทธิ์ เมื่ออนุมัติแล้วรายการชำระจะปรากฏในระบบ"
            : pendingCanAcceptPayment
              ? pending.created_by_it
                ? "ฝ่าย IT เตรียมยอดชำระแล้ว เปิดเมนู “แจ้งชำระเงิน” เพื่อแนบสลิปในรายการเดิมได้"
                : "สามารถแจ้งชำระโดยแนบสลิปในคำขอเดิมได้"
              : isCurrentCustomPreparedPayment && !pending.has_evidence
                 ? "ยังตรวจสอบยอดชำระของรายการนี้ไม่ได้ กรุณารีเฟรชหรือติดต่อฝ่าย IT ก่อนโอนเงิน"
                 : "ส่งคำขอใหม่ได้หลังตรวจสอบรายการเดิมเสร็จ"}</p>
           {isOwner && !demo && !supportRequired && pendingCanAcceptPayment && isCurrentCustomPreparedPayment ?
             <button type="button" onClick={() => openTab("notice")}
               className="mt-3 rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white">
               {ui("ชำระรายการเดิม")} · {formatMoney(preparedCustomPaymentAmount)}
             </button> : null}
        </div>
      </div> : null}

      {popupOpen ? <div className="fixed inset-0 z-[420] flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-[2px]"
        onMouseDown={(event) => { if (event.target === event.currentTarget) closePopup(); }}>
        <section role="dialog" aria-modal="true"
          className="flex max-h-[94vh] w-full max-w-[1220px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-[#f7faff] shadow-2xl">
          <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
            <div><strong className="text-base text-slate-900">
              {infoPopup === "bank" ? "บัญชีรับชำระของบริษัท" :
               infoPopup === "line" ? "QR LINE ติดต่อบริษัท" :
               infoPopup === "support" ? "ติดต่อสอบถาม / แจ้งปัญหา" :
               tabs.find((item)=>item.key===tab)?.label || "แพ็กเกจและการชำระเงิน"}
            </strong><p className="text-xs text-slate-500">{ui("ข้อมูลแพ็กเกจและการชำระเงินของร้าน")}</p></div>
            <button type="button" onClick={closePopup} className="h-9 w-9 rounded-full border border-slate-200 bg-white text-xl text-slate-500">×</button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5">
      <div className="grid min-w-0 items-start gap-4">
        {!infoPopup ? <main className="min-w-0 space-y-3">
          <nav aria-label={ui("เมนูแพ็กเกจ")} className="hidden min-w-0 gap-1 overflow-x-auto border-b border-[#dce5f2]">
            {tabs.map((item) => <button type="button" key={item.key}
              aria-current={tab === item.key ? "page" : undefined}
              onClick={() => selectTab(item.key)}
              className={"inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-[3px] px-3 py-3 text-[13px] font-bold transition " +
                (tab === item.key ? "border-blue-600 text-blue-700" :
                  "border-transparent text-slate-600 hover:bg-blue-50 hover:text-blue-700")}>
              <Icon name={item.icon} size={17} />{ui(item.label)}
            </button>)}
          </nav>

          {tab === "overview" ? <section className={box + " space-y-4 p-5"}>
            <div className="flex items-center gap-3"><ToneIcon icon="chart" />
              <div><h2 className="text-lg font-extrabold text-slate-900">{ui("ภาพรวมการใช้งาน")}</h2>
                <p className="text-xs text-slate-500">{ui("แพ็กเกจของร้านและสถานะที่บันทึกในฐานข้อมูลกลาง")}</p></div>
            </div>
            <div className="grid gap-3 rounded-xl bg-[#f4f8ff] p-4 sm:grid-cols-2">
              {[
                ["รหัสร้าน", snapshot.store.code], ["ชื่อร้าน", snapshot.store.name],
                ["แพ็กเกจ", snapshot.contract.package_name], ["รอบชำระ", cycleLabel],
                ["สถานะบริการ", statusLabel], ["วันหมดอายุ", expiryLabel]
              ].map(([label, value]) => <div key={label}>
                <p className="text-xs text-slate-500">{label}</p>
                <p className="break-words text-sm font-bold text-slate-900">{value}</p>
              </div>)}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!isOwner || demo} onClick={() => selectTab("packages")}
                className="rounded-xl border border-blue-200 bg-white px-5 py-3 text-sm font-bold text-blue-700 disabled:opacity-50">
                ดูและเลือกแพ็กเกจ</button>
              <button type="button" disabled={!isOwner || demo} onClick={() => selectTab("renew")}
                className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-bold text-white disabled:opacity-50">
                ต่ออายุแพ็กเกจ</button>
              <button type="button" disabled={!isOwner || demo} onClick={() => selectTab("notice")}
                className="rounded-xl border border-blue-200 bg-white px-5 py-3 text-sm font-bold text-blue-700 disabled:opacity-50">
                แจ้งชำระเงิน</button>
            </div>
          </section> : null}

          {tab === "packages" ? <section className={box + " space-y-4 p-4 sm:p-5"}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <ToneIcon icon="crown" tone="purple" />
                <div>
                  <h2 className="text-lg font-extrabold text-[#152541]">{ui("เลือก / อัปเกรดแพ็กเกจ")}</h2>
                  <p className="text-xs leading-5 text-slate-500">{ui("เปรียบเทียบ Starter, Growth, Business และ CUSTOM")}</p>
                </div>
              </div>
              <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">
                แพ็กเกจปัจจุบัน · {snapshot.contract.package_name}
              </span>
            </div>
            {!isOwner ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{ui("เฉพาะเจ้าของร้านเท่านั้นที่ส่งคำขอเปลี่ยนแพ็กเกจได้")}</p> : null}
            {demo ? <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{ui("บัญชีทดสอบภายในให้ IT เป็นผู้จัดการแพ็กเกจ")}</p> : null}
            {pending ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{ui("มีคำขอแพ็กเกจที่กำลังดำเนินการอยู่ กรุณารอให้รายการเดิมเสร็จก่อนเลือกแพ็กเกจใหม่")}</p> : null}
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
              <table className="w-full min-w-[980px] border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50">
                    <th className="w-[190px] border-b border-r border-slate-200 px-4 py-4 text-left text-xs font-black uppercase tracking-wide text-slate-500">{ui("สิทธิ์ / แพ็กเกจ")}</th>
                    {snapshot.packages.map((row) => {
                      const current = row.id === snapshot.contract.package_id;
                      const premium = row.code === "business";
                      return <th key={row.id} className={`min-w-[195px] border-b border-slate-200 px-4 py-4 text-center align-top ${premium ? "bg-blue-50/70" : "bg-white"}`}>
                        <div className="flex flex-col items-center gap-1">
                          <span className="text-base font-black text-slate-950">{row.name}</span>
                          {premium ? <span className="rounded-full bg-blue-600 px-2.5 py-1 text-[10px] font-black text-white">{ui("แนะนำสำหรับธุรกิจ")}</span> : null}
                          {current ? <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-black text-emerald-700">{ui("แพ็กเกจปัจจุบัน")}</span> : null}
                          <strong className="mt-1 text-xl text-blue-700">{row.contact_sales ? "ตามสัญญา" : `${formatMoney(row.monthly_price)}/เดือน`}</strong>
                          {!row.contact_sales && row.yearly_price ? <span className="text-[11px] font-semibold text-slate-500">{formatMoney(row.yearly_price)}/ปี{row.yearly_savings ? ` · ประหยัด ${formatMoney(row.yearly_savings)}` : ""}</span> : null}
                        </div>
                      </th>;
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {([
                    ["สาขา", (row: PosSubscriptionCenterData["packages"][number]) => limitText(row.max_branches)],
                    ["เครื่อง POS", (row: PosSubscriptionCenterData["packages"][number]) => limitText(row.max_devices)],
                    ["ผู้ใช้งาน", (row: PosSubscriptionCenterData["packages"][number]) => limitText(row.max_users)],
                    ["สินค้า", (row: PosSubscriptionCenterData["packages"][number]) => limitText(row.max_products)],
                    ["บิล / เดือน", (row: PosSubscriptionCenterData["packages"][number]) => limitText(row.monthly_bill_limit)],
                    ["Storage", (row: PosSubscriptionCenterData["packages"][number]) => row.storage_limit_gb == null ? "ตามสัญญา" : `${row.storage_limit_gb} GB`],
                    ["เก็บข้อมูลยอดขาย", (row: PosSubscriptionCenterData["packages"][number]) => row.retention_months == null ? "ตามสัญญา" : `${row.retention_months} เดือน`],
                    ["โหมดการขาย", (row: PosSubscriptionCenterData["packages"][number]) => salesModeText(row)],
                    ["CpiPOS AI", (row: PosSubscriptionCenterData["packages"][number]) => aiText(row)]
                  ] as Array<[string, (row: PosSubscriptionCenterData["packages"][number]) => string]>).map(([label, render]) =>
                    <tr key={label}>
                      <th className="border-r border-slate-100 bg-slate-50/70 px-4 py-3 text-left text-xs font-bold text-slate-600">{label}</th>
                      {snapshot.packages.map((row) => <td key={row.id} className={`px-4 py-3 text-center text-xs font-semibold text-slate-700 ${row.code === "business" ? "bg-blue-50/35" : ""}`}>{render(row)}</td>)}
                    </tr>
                  )}
                  <tr>
                    <th className="border-r border-slate-100 bg-slate-50/70 px-4 py-4 text-left text-xs font-bold text-slate-600">{ui("เลือกแพ็กเกจ")}</th>
                    {snapshot.packages.map((row) => {
                      const current = row.id === snapshot.contract.package_id;
                      return <td key={row.id} className={`px-4 py-4 text-center ${row.code === "business" ? "bg-blue-50/35" : ""}`}>
                        <button
                          type="button"
                          disabled={!isOwner || demo || Boolean(pending) || current}
                          onClick={() => choosePackage(row)}
                          className={`rounded-xl px-4 py-2 text-xs font-black transition disabled:cursor-not-allowed disabled:opacity-50 ${row.code === "business" ? "bg-blue-600 text-white hover:bg-blue-700" : "border border-blue-200 bg-white text-blue-700 hover:bg-blue-50"}`}
                        >
                          {current ? "ใช้งานอยู่" : row.contact_sales ? "ขอใบเสนอราคา" : "เลือกแพ็กเกจ"}
                        </button>
                      </td>;
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-xs leading-5 text-slate-500">
              Growth สามารถขอเปิด CpiPOS AI Add-on ผ่านฝ่าย IT ได้ตามราคาที่แสดง ส่วน Business รวม CpiPOS AI และเปิดได้ครบ 5 โหมดการขาย
            </p>
          </section> : null}

          {(tab === "renew" || tab === "notice" || tab === "ai") ? <section className={box + " space-y-3 p-4 sm:p-5"}>
            <div className="flex items-center gap-3 pb-1">
              <ToneIcon icon={tab === "renew" ? "wallet" : tab === "ai" ? "crown" : "upload"} tone={tab === "ai" ? "purple" : "blue"} />
              <div><h2 className="text-lg font-extrabold text-[#152541]">
                {tab === "ai" ? "ซื้อ CpiPOS AI Add-on" : tab === "renew" ? (selectedPackage === snapshot.contract.package_id ? "ต่ออายุแพ็กเกจ" : "เปลี่ยน / อัปเกรดแพ็กเกจ") : "แจ้งชำระเงิน"}</h2>
                <p className="text-xs leading-5 text-slate-500">
                  {tab === "ai" ? "ซื้อโควตา AI เพิ่มสำหรับรอบเดือนปัจจุบัน โดยใช้ราคาและจำนวนครั้ง/Tokens ที่ฝ่าย IT กำหนด" :
                   tab === "renew" ? "เลือกแพ็กเกจและรอบชำระ จากนั้นส่งคำขอให้ IT ตรวจสอบรายละเอียด" :
                    "กรุณากรอกข้อมูลและแนบหลักฐานการโอนเงิน เพื่อให้ทีมงานตรวจสอบ"}</p>
              </div>
            </div>
            {!isOwner ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              เฉพาะเจ้าของร้านเท่านั้นที่ส่งคำขอแพ็กเกจได้</p> : null}
            {demo ? <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
              บัญชีทดสอบภายในไม่ต้องต่ออายุหรือแจ้งชำระแพ็กเกจ</p> : null}
            {tab === "notice" && isCurrentCustomPreparedPayment && !pendingCanAcceptPayment && !pending?.has_evidence ?
               <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                 {ui("ยังตรวจสอบยอดชำระไม่ได้ กรุณารีเฟรชหรือติดต่อฝ่าย IT ก่อนโอนเงิน")}
               </p> : null}
             {tab === "notice" && pending?.created_by_it && !pending.has_evidence ? <div
              className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
              <strong>{ui("รายการชำระถูกเตรียมจากฝ่าย IT แล้ว")}</strong>
              <p className="mt-1 text-xs leading-5">
                ฝ่าย IT สร้างรายการชำระไว้แล้ว · แพ็กเกจ {pending.package_name || "—"} · {pending.billing_interval === "yearly" ? "รายปี" : "รายเดือน"} ·
                ยอดตามแพ็กเกจ {formatMoney(isCurrentCustomPreparedPayment ? preparedCustomPaymentAmount : pending.expected_amount)}
                {pendingCanAcceptPayment && !supportRequired ? "กรุณาแนบสลิปการโอนเงิน ระบบจะบันทึกหลักฐานลงในคำขอเดิมโดยไม่สร้างรายการซ้ำ" : "ยังไม่สามารถส่งหลักฐานในรายการนี้ได้"}
              </p>
            </div> : null}
            {tab === "ai" ? <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-100 bg-violet-50/60 px-3 py-2.5">
                <StepLabel number={1}>{ui("เลือก AI Add-on")}</StepLabel>
                <span className="text-xs font-semibold text-violet-700">{ui("เลือกได้เฉพาะ Add-on ของแพ็กเกจปัจจุบัน")}</span>
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                {snapshot.packages.map((row) => {
                  const current = row.id === snapshot.contract.package_id;
                  const aiEnabled = row.contact_sales ? null : row.ai_quota_enabled;
                  const canBuy = current && row.ai_addon_available && Boolean(row.ai_addon_monthly_price) && canSubmit;
                  return <article key={row.id}
                    className={"relative overflow-hidden rounded-2xl border p-4 shadow-sm " +
                      (current ? "border-violet-400 bg-violet-50/70 ring-2 ring-violet-100" :
                        row.code === "business" ? "border-blue-200 bg-blue-50/50" : "border-slate-200 bg-white")}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">CpiPOS AI · {row.name}</p>
                        <h3 className="mt-1 text-lg font-black text-slate-950">
                          {row.contact_sales ? "ตามสัญญา" : aiEnabled ? <>{limitText(row.ai_monthly_requests, " ครั้ง")}<span className="text-sm font-bold text-slate-500">{ui("/เดือน")}</span></> : "ไม่รวม AI"}
                        </h3>
                      </div>
                      {current ? <span className="rounded-full bg-violet-600 px-2.5 py-1 text-[10px] font-black text-white">{ui("แพ็กเกจปัจจุบัน")}</span> : null}
                    </div>
                    <div className="mt-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2">
                        <span className="text-slate-500">{ui("Token / เดือน")}</span>
                        <strong className="text-slate-800">{row.contact_sales ? "ตามสัญญา" :
                          aiEnabled ? limitText(row.ai_monthly_tokens, " tokens") : "—"}</strong>
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2">
                        <span className="text-slate-500">{ui("เก็บประวัติ AI")}</span>
                        <strong className="text-slate-800">{row.contact_sales ? "ตามสัญญา" :
                          row.ai_history_retention_days ? String(row.ai_history_retention_days) + " วัน" : "ตามนโยบาย IT"}</strong>
                      </div>
                    </div>
                    {row.ai_addon_available && row.ai_addon_monthly_price ? <div className="mt-3 rounded-xl border border-violet-200 bg-white p-3">
                      <p className="text-[11px] font-black text-violet-700">{ui("AI Add-on · รอบเดือนปัจจุบัน")}</p>
                      <p className="mt-1 text-xl font-black text-slate-950">{formatMoney(row.ai_addon_monthly_price)}</p>
                      <p className="mt-1 text-xs leading-5 text-slate-600">
                        +{limitText(row.ai_addon_monthly_requests, " ครั้ง")} · +{limitText(row.ai_addon_monthly_tokens, " tokens")}
                      </p>
                    </div> : <div className="mt-3 rounded-xl bg-slate-50 px-3 py-3 text-xs leading-5 text-slate-500">
                      {row.contact_sales ? "โควตาและราคา AI ให้ฝ่าย IT กำหนดตามสัญญา" :
                        aiEnabled ? "โควตา AI รวมอยู่ในแพ็กเกจนี้แล้ว" : "แพ็กเกจนี้ยังไม่เปิด CpiPOS AI"}
                    </div>}
                    <button type="button" disabled={!canBuy}
                      onClick={() => {
                        setAiCheckoutOpen(true);
                        setSlip(null);
                        setNote("");
                        changed();
                      }}
                      className={"mt-3 w-full rounded-xl px-3 py-2.5 text-xs font-black " +
                        (canBuy ? "bg-violet-600 text-white hover:bg-violet-700" : "border border-slate-200 bg-white text-slate-400")}>
                      {canBuy ? (aiCheckoutOpen ? "เลือกแล้ว · ดำเนินการต่อด้านล่าง" : "เลือกซื้อ AI Add-on") :
                        current && pending ? "มีคำขอรอตรวจสอบ" :
                        current ? row.contact_sales ? "ติดต่อ IT" : aiEnabled ? "ไม่มี Add-on เพิ่มสำหรับแพ็กเกจนี้" : "AI ยังไม่เปิดในแพ็กเกจนี้" :
                        "อ้างอิงตามแพ็กเกจ POS"}
                    </button>
                  </article>;
                })}
              </div>
              <div className="flex items-start gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2.5 text-xs leading-5 text-blue-900">
                <Icon name="info" size={17} className="mt-0.5" />
                <p>{ui("สิทธิ์ AI หลักอ่านจาก ")}<strong>{ui("AI Quota ต่อแพ็กเกจ / ต่อเดือน")}</strong>{ui(" ของฝ่าย IT ส่วนราคาและโควตา Add-on อ่านจาก ")}<strong>{ui("แพ็กเกจ / Subscription")}</strong>{ui(" โดยตรง")}</p>
              </div>
            </div> : <div className="grid gap-2 sm:grid-cols-2">
              <label className="min-w-0 rounded-xl border border-[#e4ebf6] p-3">
                <StepLabel number={1}>{ui("เลือกแพ็กเกจ")}</StepLabel>
                <select className={field} value={selectedPackage} disabled={!canSubmit || Boolean(pending)}
                  onChange={(event) => { setSelectedPackage(event.target.value); changed(); }}>
                  {snapshot.packages.map((row) => <option value={row.id} key={row.id}>
                    {row.contact_sales ? row.name + " · ติดต่อ IT" : row.name + " · " + formatMoney(row.monthly_price) + "/เดือน"}
                  </option>)}
                </select>
              </label>
              {tab === "renew" && isCustomSelection ? <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                <p className="text-xs font-black text-blue-700">CUSTOM</p>
                <p className="mt-1 text-sm font-bold text-slate-900">{ui("ให้ทีม IT กำหนดราคาและสิทธิ์เฉพาะร้าน")}</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">{ui("ส่งคำขอก่อนได้เลย ไม่ต้องกรอกราคา โควตา หรือข้อมูลชำระเงิน")}</p>
              </div> : <div className="rounded-xl border border-[#e4ebf6] p-3">
                <StepLabel number={2}>{ui("รอบการชำระเงิน")}</StepLabel>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["monthly", "yearly"] as const).map((choice) => {
                    const annualAvailable = Boolean(packageRow?.yearly_price) ||
                      (selectedPackage === snapshot.contract.package_id &&
                        snapshot.contract.billing_interval === "yearly" &&
                        Boolean(snapshot.contract.amount_per_cycle));
                    const disabled = !canSubmit || Boolean(pending) || (choice === "yearly" && !annualAvailable);
                    return <button type="button" key={choice} disabled={disabled}
                      aria-pressed={interval === choice}
                      onClick={() => { setInterval(choice); changed(); }}
                      className={"rounded-lg border px-4 py-2 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40 " +
                        (interval === choice ? "border-blue-600 bg-blue-50 text-blue-700" :
                          "border-[#dce5f2] bg-white text-slate-600")}>
                      <span className="mr-2">{interval === choice ? "◉" : "○"}</span>
                      {choice === "monthly" ? "รายเดือน" : "รายปี"}
                    </button>;
                  })}
                </div>
                {packageRow?.contact_sales && pending?.created_by_it ? <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700">
                  CUSTOM · รอบและยอดชำระตามที่ IT อนุมัติ
                </p> : !packageRow?.yearly_price ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
                  รอบรายปียังไม่เปิดใช้งาน · กรุณารอฝ่ายบริการยืนยันราคารายปีก่อน
                </p> : <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
                  รายปีพร้อมใช้งาน · {formatMoney(packageRow.yearly_price)} / ปี
                </p>}
              </div>}
            </div>}

            {(tab === "notice" || aiCheckoutActive) ? <>
              {(tab !== "notice" || !isCurrentCustomPreparedPayment || (pendingCanAcceptPayment && !supportRequired)) ? <div className="overflow-hidden rounded-2xl border border-blue-200 bg-[linear-gradient(135deg,#eef6ff_0%,#ffffff_55%,#f5f3ff_100%)] shadow-[0_10px_28px_rgba(37,99,235,0.08)]">
                <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_auto] lg:items-center">
                  <div className="flex min-w-0 items-start gap-3">
                    <ToneIcon icon="bank" tone="blue" />
                    <div className="min-w-0">
                      {tab === "ai" ? <StepLabel number={2}>{ui("ชำระค่า AI Add-on")}</StepLabel> :
                        <p className="text-xs font-bold uppercase tracking-wide text-blue-600">{ui("โอนเข้าบัญชีบริษัท")}</p>}
                      <p className="mt-1 text-sm font-black text-slate-950">{snapshot.issuer.bank_name || "—"} · {snapshot.issuer.account_name || "—"}</p>
                      <p className="mt-1 break-all text-lg font-black tracking-wide text-blue-800">{snapshot.issuer.account_number || snapshot.issuer.promptpay_id || "ยังไม่ได้ตั้งบัญชีรับชำระ"}</p>
                      <p className="mt-2 text-xs leading-5 text-slate-600">{ui("หลังโอนเงินเรียบร้อยแล้ว กรุณาแนบสลิปการโอนในขั้นตอนถัดไป")}</p>
                    </div>
                  </div>
                  <div className="rounded-2xl border border-white/80 bg-white px-5 py-4 text-left shadow-sm lg:min-w-[210px] lg:text-right">
                    <p className="text-xs font-semibold text-slate-500">{tab === "ai" ? "CpiPOS AI Add-on" : "แพ็กเกจที่เลือก"}</p>
                    <strong className="mt-1 block text-2xl text-blue-700">{formatMoney(tab === "ai" ? aiAddonDue : due)}</strong>
                    <span className="mt-1 block text-[11px] font-semibold text-emerald-700">{ui("ยอดที่ต้องชำระตามรายการนี้")}</span>
                  </div>
                </div>
              </div> : null}

              <div className="grid gap-3 lg:grid-cols-[1.35fr_.65fr]">
                <label className="group min-w-0 rounded-2xl border border-[#dbe7f8] bg-white p-4 shadow-sm transition hover:border-blue-300 hover:shadow-md">
                  <StepLabel number={3}>{ui("แนบหลักฐานการโอนเงิน")}</StepLabel>
                  <span className="mt-3 flex min-h-[150px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-300 bg-[linear-gradient(180deg,#f8fbff_0%,#eef6ff_100%)] px-5 py-6 text-center transition group-hover:border-blue-500">
                    <span className="mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-blue-100">
                      <Icon name={slip ? "check" : "upload"} size={27}/>
                    </span>
                    <strong className="text-sm text-slate-900">{slip ? slip.name : "เลือกรูปสลิปจากเครื่อง"}</strong>
                    <span className="mt-1 text-xs leading-5 text-slate-500">
                      {slip ? "แนบสลิปเรียบร้อย · พร้อมส่งให้ฝ่าย IT ตรวจสอบ" : "รองรับ JPG, PNG, WebP · สูงสุด 4 MB"}
                    </span>
                    <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp"
                      disabled={!canSubmit} onChange={(event) => { setSlip(event.target.files?.[0] ?? null); changed(); }} />
                  </span>
                  <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600">
                    ใช้สลิปจากรายการโอนจริงของคำขอนี้ เพื่อให้ฝ่าย IT ตรวจสอบและยืนยันการรับชำระ
                  </p>
                </label>

                <label className="min-w-0 rounded-2xl border border-[#e4ebf6] bg-white p-4 shadow-sm">
                  <StepLabel number={4}>{ui("หมายเหตุ (ถ้ามี)")}</StepLabel>
                  <textarea className={field} rows={6} maxLength={500} disabled={!canSubmit}
                    placeholder="เช่น เดือนที่ชำระ หรือข้อมูลเพิ่มเติมสำหรับฝ่าย IT"
                    value={note} onChange={(event) => { setNote(event.target.value); changed(); }} />
                  <p className="mt-3 text-xs leading-5 text-slate-500">{ui("หมายเหตุเป็นข้อมูลเสริมเท่านั้น รายละเอียดการชำระจะยึดตามหลักฐานที่แนบและการตรวจสอบของฝ่าย IT")}</p>
                </label>
              </div>

              {!hasBank ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                ยังไม่ได้ตั้งค่าบัญชีบริษัท กรุณาติดต่อ Support ก่อนชำระเงิน</p> : null}
            </> : tab === "ai" ? (!aiPurchaseReady ? <div className="rounded-2xl border border-violet-200 bg-violet-50 p-5 text-sm text-violet-900">
              <strong>{ui("แพ็กเกจปัจจุบันไม่มี AI Add-on แบบชำระเพิ่ม")}</strong>
              <p className="mt-1 text-xs leading-5">{ui("ตรวจสอบสิทธิ์ AI ที่รวมอยู่ในแพ็กเกจด้านบน หากต้องการโควตาเพิ่มสำหรับแพ็กเกจนี้ กรุณาติดต่อฝ่าย IT หรือเปลี่ยนแพ็กเกจ POS ตามเงื่อนไขที่บริษัทกำหนด")}</p>
            </div> : null) : isCustomSelection ? <>
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                <p className="text-sm font-black text-blue-800">{ui("ขอแพ็กเกจ CUSTOM")}</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">{ui("กดส่งคำขอ จากนั้นทีม IT จะติดต่อเพื่อตกลงราคา จำนวนสาขา เครื่อง ผู้ใช้ อายุข้อมูล และสิทธิ์ที่ต้องการ")}</p>
              </div>
            </> : <>
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-4">
                <p className="text-xs font-bold text-blue-700">{ui("ค่าบริการต่อรอบ")}</p>
                <p className="mt-1 text-2xl font-extrabold text-slate-950">{formatMoney(due)}</p>
                {packageRow && Number(packageRow.monthly_discount_percent ?? 0) > 0 && interval === "monthly"
                  ? <p className="mt-1 text-xs text-emerald-700">รวมส่วนลด {packageRow.monthly_discount_percent}% แล้ว</p> : null}
                {packageRow && Number(packageRow.yearly_discount_percent ?? 0) > 0 && interval === "yearly"
                  ? <p className="mt-1 text-xs text-emerald-700">รวมส่วนลด {packageRow.yearly_discount_percent}% แล้ว</p> : null}
              </div>
              <label className="block text-sm font-bold text-slate-700">หมายเหตุถึงทีม IT
                <textarea className={field} rows={2} maxLength={500} value={note}
                  disabled={!canSubmit} onChange={(event) => { setNote(event.target.value); changed(); }} />
              </label>
            </>}
            {(tab !== "ai" || aiCheckoutActive) ? <>
              <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-900">
                <Icon name="info" size={17} className="mt-0.5" />
                <p>{tab === "ai"
                  ? "เมื่อส่งหลักฐานแล้ว รายการจะรอฝ่าย IT ตรวจสอบเงินเข้าบัญชีบริษัท เมื่ออนุมัติแล้วโควตา AI Add-on จะเพิ่มให้ในรอบเดือนปัจจุบัน"
                  : tab === "renew" && isCustomSelection
                    ? "คำขอ CUSTOM ยังไม่ใช่การชำระเงิน และจะยังไม่เปลี่ยนแพ็กเกจจนกว่า IT จะตกลงเงื่อนไขและตรวจสอบการชำระเรียบร้อย"
                    : tab === "notice"
                      ? "ระบบจะเปลี่ยนหรือต่ออายุแพ็กเกจเมื่อฝ่าย IT ยืนยันเงินเข้าบัญชีบริษัทและดำเนินการรับชำระเรียบร้อยแล้ว"
                      : "หลังส่งคำขอ ระบบจะแจ้งขั้นตอนถัดไปให้ดำเนินการต่อ"}</p>
              </div>
              <button type="button" disabled={!canSubmit ||
                ((tab === "notice" || tab === "ai") && (!slip || !hasBank)) ||
                (tab === "ai" && !aiAddonAvailable)}
                onClick={() => void submit(tab === "ai"
                  ? "ai_addon_payment"
                  : tab === "renew"
                    ? isCustomSelection ? "custom_quote_request" : "renewal_intent"
                    : "payment_notice")}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1862ed] px-5 py-3 text-sm font-bold text-white shadow-[0_6px_12px_rgba(24,98,237,0.2)] transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none">
                <Icon name="send" size={17} />{busy ? "กำลังส่งคำขอ..." :
                  tab === "ai" ? "ส่งหลักฐานการชำระ CpiPOS AI Add-on" :
                  tab === "renew" ? isCustomSelection ? "ส่งคำขอ CUSTOM" : "ส่งคำขอต่ออายุ" :
                    pending?.kind === "renewal_intent" ? "ส่งหลักฐานการชำระคำขอเดิม" : "ส่งหลักฐานการชำระเงิน"}
              </button>
            </> : null}
          </section> : null}

          {tab === "history" ? <section className={box + " space-y-5 p-4 sm:p-5"}>
            <div className="flex items-center gap-3"><ToneIcon icon="history" />
              <div><h2 className="text-lg font-bold text-slate-900">{ui("ประวัติการชำระแพ็กเกจ")}</h2>
                <p className="mt-1 text-xs text-slate-500">{ui("เมื่อฝ่ายบริการยืนยันการชำระเงินแล้ว เลขที่ใบเสร็จจะปรากฏที่นี่")}</p></div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
                <p className="text-xs font-semibold text-blue-700">{ui("ยอดชำระรายเดือน")}</p>
                <strong className="mt-1 block text-lg text-blue-950">{formatMoney(snapshot.payment_summary.monthly_paid)}</strong>
                <span className="text-xs text-blue-700">{snapshot.payment_summary.monthly_count} ครั้ง</span>
              </div>
              <div className="rounded-xl border border-violet-100 bg-violet-50 p-3">
                <p className="text-xs font-semibold text-violet-700">{ui("ยอดชำระรายปี")}</p>
                <strong className="mt-1 block text-lg text-violet-950">{formatMoney(snapshot.payment_summary.yearly_paid)}</strong>
                <span className="text-xs text-violet-700">{snapshot.payment_summary.yearly_count} ครั้ง</span>
              </div>
              <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-3">
                <p className="text-xs font-semibold text-emerald-700">{ui("ยอดรับชำระรวม")}</p>
                <strong className="mt-1 block text-lg text-emerald-950">{formatMoney(snapshot.payment_summary.total_paid)}</strong>
                <span className="text-xs text-emerald-700">{snapshot.payment_summary.receipt_count} ใบเสร็จ</span>
              </div>
            </div>
            {snapshot.requests.length === 0 ? <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-500">
              ยังไม่มีคำขอแพ็กเกจของร้านนี้</p> :
              <div className="overflow-x-auto"><table className="min-w-[980px] w-full text-left text-sm">
                <thead><tr>{["วันที่", "แพ็กเกจ / รอบ", "ประเภท", "ยอดตามแพ็กเกจ", "ยอดที่แจ้ง", "สถานะ", "ใบเสร็จ / หมายเหตุ"].map((head) =>
                  <th className="border-b p-3 text-xs text-slate-500" key={head}>{head}</th>)}</tr></thead>
                <tbody>{snapshot.requests.map((row) => <tr key={row.id} className="border-b align-top">
                  <td className="p-3">{formatDate(row.submitted_at,lang)}</td>
                  <td className="p-3"><strong>{row.package_name || "แพ็กเกจ"}</strong><br/>
                    <span className="text-xs text-slate-500">{row.billing_interval === "yearly" ? "รายปี" : "รายเดือน"}</span></td>
                  <td className="p-3">{row.kind === "payment_notice" ? "แจ้งชำระเงิน" :
                    row.kind === "ai_addon_payment" ? "AI Add-on" :
                     row.kind === "custom_quote_request" ? "ขอ CUSTOM" : "ขอต่ออายุ"}</td>
                  <td className="p-3">{formatMoney(row.expected_amount)}</td>
                  <td className="p-3">{row.amount === null ? "—" : formatMoney(row.amount)}</td>
                  <td className="p-3 font-semibold">{ui(LABELS[row.status] || row.status)}</td>
                  <td className="p-3">{row.receipt ? <a
                    href={"/api/pos/billing/receipts/" + encodeURIComponent(row.receipt.id)}
                    target="_blank" rel="noopener noreferrer"
                    className={row.receipt.voided ? "font-bold text-red-600 line-through" : "font-bold text-blue-700 underline"}>{row.receipt.number}</a> :
                    row.has_evidence ? "แนบสลิปแล้ว · รอ IT ยืนยัน" : "ยังไม่มีใบเสร็จ"}
                    {row.receipt?.voided ? <p className="mt-1 text-xs font-bold text-red-600">{ui("เอกสารถูกยกเลิกโดย IT")}</p> : null}
                    {row.receipt?.correction_note ? <p className="mt-1 text-xs text-slate-500">{row.receipt.correction_note}</p> : null}
                    {row.review_note ? <p className="mt-1 text-xs text-slate-500">{row.review_note}</p> : null}</td>
                </tr>)}</tbody>
              </table></div>}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <h3 className="text-sm font-black text-slate-900">{ui("รอบบิลที่บันทึกแล้ว")}</h3>
                <p className="mt-0.5 text-xs text-slate-500">{ui("ดูรอบบิล ยอดเรียกเก็บ ยอดที่บันทึกชำระ และสถานะย้อนหลัง")}</p>
              </div>
              <button type="button" onClick={() => setBillingCyclesOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-2.5 text-sm font-black text-blue-700 shadow-sm hover:bg-blue-50">
                <Icon name="calendar" size={16}/>รอบบิลที่บันทึกแล้ว
                <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px]">{snapshot.cycles.length}</span>
              </button>
            </div>
            {billingCyclesOpen ? <div className="fixed inset-0 z-[460] flex items-center justify-center bg-slate-950/45 p-4"
              onMouseDown={(event) => { if (event.target === event.currentTarget) setBillingCyclesOpen(false); }}>
              <section role="dialog" aria-modal="true" aria-label={ui("รอบบิลที่บันทึกแล้ว")}
                className="w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div><h3 className="text-lg font-black text-slate-950">{ui("รอบบิลที่บันทึกแล้ว")}</h3>
                    <p className="text-xs text-slate-500">ข้อมูลรอบบิลของร้าน · {snapshot.store.name}</p></div>
                  <button type="button" onClick={() => setBillingCyclesOpen(false)}
                    className="h-9 w-9 rounded-full border border-slate-200 text-xl text-slate-500 hover:bg-slate-50">×</button>
                </header>
                <div className="max-h-[68vh] overflow-auto p-4">
                  {snapshot.cycles.length === 0 ? <p className="rounded-xl bg-slate-50 p-8 text-center text-sm text-slate-500">
                    ยังไม่มีรอบบิลที่บันทึกไว้</p> :
                    <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="min-w-[650px] w-full text-left text-sm">
                      <thead className="bg-slate-50"><tr>{["วันเริ่ม", "วันสิ้นสุด", "ยอดเรียกเก็บ", "ยอดบันทึกชำระ", "สถานะ"].map((head) =>
                        <th className="border-b border-slate-200 px-4 py-3 text-xs font-bold text-slate-500" key={head}>{head}</th>)}</tr></thead>
                      <tbody className="divide-y divide-slate-100">{snapshot.cycles.map((cycle) => <tr key={cycle.id}>
                        <td className="px-4 py-3">{cycle.period_start}</td><td className="px-4 py-3">{cycle.period_end}</td>
                        <td className="px-4 py-3">{formatMoney(cycle.amount_due)}</td>
                        <td className="px-4 py-3">{formatMoney(cycle.amount_paid)}</td>
                        <td className="px-4 py-3"><span className={"rounded-full px-2.5 py-1 text-xs font-bold " +
                          (cycle.status === "paid" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-700")}>
                          {cycle.status === "paid" ? "ชำระแล้ว" : cycle.status}</span></td>
                      </tr>)}</tbody>
                    </table></div>}
                </div>
              </section>
            </div> : null}
          </section> : null}

          {tab === "documents" ? <section className={box + " p-5"}>
            <div className="flex items-center gap-3"><ToneIcon icon="file" />
              <div><h2 className="text-lg font-bold text-slate-900">{ui("เอกสารแพ็กเกจ")}</h2>
                <p className="mt-1 text-xs text-slate-500">{ui("ใบเสร็จออกจากรายการรับเงินจริงที่ IT ยืนยันแล้วเท่านั้น")}</p></div>
            </div>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              เมื่อเปิดแพ็กเกจแบบชำระเงินจริงครั้งแรก หรือชำระเพื่อต่ออายุ ระบบจะสร้างใบเสร็จเลขที่จริงหนึ่งใบต่อหนึ่งรายการรับเงิน
              และเอกสารเดิมจะไม่เปลี่ยนตามการแก้ไขข้อมูลบริษัทภายหลัง</p>
            {snapshot.documents.length === 0 ?
              <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">
                ยังไม่มีใบเสร็จแพ็กเกจที่ออกจริง</div> :
              <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[620px] text-left text-sm">
                  <thead className="bg-slate-50"><tr>
                    {["เลขที่ใบเสร็จ","วันที่ออก","แพ็กเกจ / รอบ","ช่วงบริการ","ยอดรับชำระ","เอกสาร"].map((head)=>
                      <th key={head} className="border-b border-slate-200 px-4 py-3 text-xs font-bold text-slate-500">{head}</th>)}
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot.documents.map((document)=><tr key={document.id}>
                      <td className={"px-4 py-3 font-bold " + (document.voided ? "text-red-600 line-through" : "text-slate-900")}>
                        {document.number}
                        {document.voided ? <span className="ml-2 rounded-full bg-red-50 px-2 py-1 text-[10px] no-underline">{ui("ยกเลิกเอกสาร")}</span> : null}
                      </td>
                      <td className="px-4 py-3">{formatDate(document.issued_at,lang)}</td>
                      <td className="px-4 py-3">{document.package_name || "แพ็กเกจ"}<br/>
                        <span className="text-xs text-slate-500">{document.billing_interval === "yearly" ? "รายปี" : "รายเดือน"}</span></td>
                      <td className="px-4 py-3 text-xs text-slate-600">{document.period_start || "—"} → {document.period_end || "—"}</td>
                      <td className="px-4 py-3 font-semibold">{formatMoney(document.amount,document.currency)}</td>
                      <td className="px-4 py-3">
                        {document.correction_note ? <p className="mb-2 text-xs text-slate-500">{document.correction_note}</p> : null}
                        <a href={"/api/pos/billing/receipts/"+encodeURIComponent(document.id)}
                          target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100">
                          <Icon name="file" size={15} />เปิดใบเสร็จ / พิมพ์ PDF
                        </a>
                      </td>
                    </tr>)}
                  </tbody>
                </table>
              </div>}
            {!snapshot.issuer.vat_registered ? <p className="mt-3 text-xs text-slate-500">
              ใบเสร็จปัจจุบันเป็นใบเสร็จรับเงิน ไม่ใช่ใบกำกับภาษี VAT</p> : null}
          </section> : null}
        </main> : null}

        {infoPopup ? <aside className="mx-auto w-full max-w-2xl min-w-0 space-y-3">
          {(!infoPopup || infoPopup === "bank") ? <section className={box + " space-y-3 p-4"}>
            <div className="flex items-center gap-3"><ToneIcon icon="bank" />
              <div><h2 className="text-base font-extrabold text-[#152541]">{ui("บัญชีรับชำระของบริษัท")}</h2>
                <p className="text-xs text-slate-500">{ui("สำหรับค่าบริการแพ็กเกจ CpIPOS เท่านั้น")}</p></div></div>
            {hasBank ? <dl className="divide-y divide-[#e5edfa] rounded-xl border border-[#e0ebfb] bg-[#f8fbff] px-3">
              <div className="grid grid-cols-[95px_1fr] gap-2 py-3 text-xs">
                <dt className="font-semibold text-slate-500">{ui("ธนาคาร")}</dt>
                <dd className="break-words font-bold text-slate-900">{snapshot.issuer.bank_name || "—"}</dd></div>
              <div className="grid grid-cols-[95px_1fr] gap-2 py-3 text-xs">
                <dt className="font-semibold text-slate-500">{ui("ชื่อบัญชี")}</dt>
                <dd className="break-words font-bold text-slate-900">{snapshot.issuer.account_name || "—"}</dd></div>
              <div className="grid grid-cols-[95px_1fr] gap-2 py-3 text-xs">
                <dt className="font-semibold text-slate-500">{ui("เลขบัญชี")}</dt>
                <dd className="flex flex-wrap items-center justify-between gap-1 font-extrabold text-[#1b3f80]">
                  <span className="break-all">{snapshot.issuer.account_number || "—"}</span>
                  {snapshot.issuer.account_number ? <button type="button" onClick={() => void copyAccount()}
                    aria-label={ui("คัดลอกเลขบัญชี")} className="rounded-lg border border-[#dce6f8] bg-white p-1.5 text-blue-600">
                    <Icon name="copy" size={16} /></button> : null}</dd></div>
              {snapshot.issuer.promptpay_id ? <div className="grid grid-cols-[95px_1fr] gap-2 py-3 text-xs">
                <dt className="font-semibold text-slate-500">{ui("พร้อมเพย์")}</dt>
                <dd className="break-all font-bold text-[#1b3f80]">{snapshot.issuer.promptpay_id}</dd>
              </div> : null}
            </dl> : <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              บริษัทยังไม่ได้ตั้งค่าบัญชีรับชำระ กรุณาติดต่อ Support ก่อนโอนเงิน</p>}
            {copyStatus ? <p role="status" className="text-xs text-blue-700">{copyStatus}</p> : null}
            <p className="break-words text-xs text-slate-500">{snapshot.issuer.name}</p>
            <p className="text-xs leading-5 text-slate-500">{ui("ไม่ใช่บัญชีรับเงินขายสินค้าหน้าร้าน")}</p>
          </section> : null}

          {(!infoPopup || infoPopup === "line") ? <section className={box + " space-y-2 p-4"}>
            <button type="button" aria-expanded={lineOpen} onClick={() => setLineOpen(!lineOpen)}
              className="flex w-full items-center gap-3 text-left">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-xs font-black text-emerald-600">
                LINE</span>
              <span className="min-w-0 flex-1">
                <strong className="block text-sm text-slate-900">{ui("QR LINE ติดต่อบริษัท")}</strong>
                <span className="text-xs text-slate-500">{ui("สอบถามข้อมูลเพิ่มเติมหรือปัญหาการใช้งาน")}</span>
              </span>
              <span className="text-sm text-slate-500">{lineOpen ? "ซ่อน" : "แสดง"}</span>
            </button>
            <Image src="/brand/line-company-qr.png" width={440} height={440}
              alt="QR LINE ติดต่อบริษัท ไม่ใช่ QR ชำระเงิน"
              className={"mx-auto h-auto rounded-xl border border-slate-200 transition-all " +
                (lineOpen ? "max-w-[190px]" : "max-w-[84px]")} />
            <p className="text-[11px] text-slate-500">{ui("QR LINE สำหรับติดต่อเท่านั้น ไม่ใช่ QR ชำระเงิน")}</p>
          </section> : null}

          {(!infoPopup || infoPopup === "support") ? <section className={box + " space-y-3 p-4"}>
            <div className="flex items-center gap-3"><ToneIcon icon="support" />
              <div><h2 className="text-base font-extrabold text-[#152541]">{ui("ติดต่อสอบถาม / แจ้งปัญหา")}</h2>
                <p className="text-xs text-slate-500">{ui("เกี่ยวกับค่าบริการ แพ็กเกจ หรือการใช้งาน")}</p></div></div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              <a href="tel:0985460355"
                className="flex items-center justify-center gap-2 rounded-xl bg-[#edf5ff] px-3 py-3 text-sm font-bold text-blue-700">
                <Icon name="phone" size={16} />{ui("โทร. 0985460355")}</a>
              <a href={"mailto:" + snapshot.issuer.support_email}
                className="flex items-center justify-center gap-2 break-all rounded-xl bg-[#edf5ff] px-3 py-3 text-xs font-bold text-blue-700">
                <Icon name="mail" size={16} />{snapshot.issuer.support_email}</a>
              <PosSupportChat storeCode={snapshot.store.code} storeName={snapshot.store.name} />
            </div>
          </section> : null}
        </aside> : null}
      </div>
          </div>
        </section>
      </div> : null}

      {agreementOpen && customAgreementAvailable ? <div className="fixed inset-0 z-[470] grid place-items-center bg-slate-950/45 p-3">
        <section role="dialog" aria-modal="true" aria-label="ร่างสัญญา CUSTOM" className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <header className="flex items-center justify-between gap-3 border-b p-4">
            <div><Image src="/brand/cpipos-logo.png" width={128} height={48} alt="CpiPOS" className="mb-2 h-auto w-28" /><h2 className="text-xl font-black text-slate-900">สัญญาการใช้บริการ CpiPOS CUSTOM</h2>
              <p className="text-xs text-slate-500">ฉบับร่างเพื่อพิจารณา · ยังไม่ใช่หลักฐานสัญญาที่มีผล</p></div>
            <button type="button" onClick={() => setAgreementOpen(false)} aria-label="ปิด" className="rounded-xl border px-3 py-2">×</button>
          </header>
          <div className="overflow-y-auto p-5 text-sm leading-6 text-slate-700">
            <dl className="grid gap-2 rounded-xl bg-slate-50 p-4">{agreementDetails.map(([label, value]) => <div key={label} className="flex flex-wrap gap-2"><dt className="font-bold">{label}:</dt><dd>{value}</dd></div>)}</dl>
            <ol className="mt-4 list-decimal space-y-2 pl-5">{agreementClauses.map(clause => <li key={clause}>{clause}</li>)}</ol>
            {isOwner ? <CustomAgreementAcceptance requestId={approvedCustomRequest?.source === "it_custom_agreement" ? approvedCustomRequest.id : null} /> : null}
          </div>
          <footer className="flex flex-wrap justify-end gap-2 border-t p-4">
            <button type="button" onClick={() => setAgreementOpen(false)} className="rounded-xl border px-4 py-2 text-sm font-bold">ปิด</button>
            <button type="button" onClick={printAgreementDraft} className="rounded-xl bg-blue-700 px-4 py-2 text-sm font-bold text-white">พิมพ์ / บันทึก PDF ฉบับร่าง</button>
          </footer>
        </section>
      </div> : null}

      {successPopup ? <div className="fixed inset-0 z-[460] grid place-items-center bg-slate-950/45 p-4">
        <section role="dialog" aria-modal="true" className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
            <Icon name="check" size={28}/>
          </div>
          <h2 className="mt-4 text-center text-xl font-black text-slate-950">{successPopupTitle}</h2>
          <p className="mt-2 text-center text-sm leading-6 text-slate-600">{successPopup}</p>
          {successPopupAction !== "close" ? <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900">
            <strong className="block text-xs font-black uppercase tracking-wide text-blue-700">{ui("ขั้นตอนถัดไป")}</strong>
            <p className="mt-1 text-xs leading-5">
              {successPopupAction === "notice" ? "ไปที่หน้าแจ้งชำระเงินเพื่อแนบหลักฐานในคำขอเดิม" :
               successPopupAction === "history" ? "เปิดประวัติการชำระเพื่อตรวจสอบสถานะรายการที่ส่ง" :
               successPopupAction === "overview" ? "กลับหน้าภาพรวมและรอฝ่าย IT ดำเนินการตามคำขอ" :
               "ดำเนินการต่อจากสถานะล่าสุด"}
            </p>
          </div> : null}
          <button type="button" onClick={continueFromResultPopup} disabled={busy || refreshing}
            className="mt-5 w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white disabled:cursor-wait disabled:bg-slate-300">
            {busy || refreshing ? "กำลังเตรียมขั้นตอนถัดไป..." : successPopupButton}
          </button>
        </section>
      </div> : null}
    </div>
  </section>;
}
