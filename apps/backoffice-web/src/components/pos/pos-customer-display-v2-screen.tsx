"use client";

import React from "react";

import type { Language } from "@/lib/i18n";

export type CustomerDisplayV2Phase = "idle" | "cart" | "cash" | "qr" | "paid";

export type CustomerDisplayV2Item = {
  product_id: string;
  name: string;
  quantity: number;
  price: number;
  line_total?: number;
  quantity_label?: string;
  price_unit_label?: string;
};

export type CustomerDisplayV2ScreenState = {
  phase: CustomerDisplayV2Phase;
  transaction_kind?: "recycling_buy" | "recycling_sell";
  tax_amount?: number;
  store_name: string;
  store_logo_url?: string | null;
  branch_name?: string | null;
  device_name?: string | null;
  order_no?: string | null;
  items: CustomerDisplayV2Item[];
  subtotal_amount?: number | null;
  discount_amount?: number | null;
  total_amount: number;
  cash_received?: number | null;
  change_amount?: number | null;
  payment_qr_url?: string | null;
  payment_method?: "cash" | "bank_transfer" | null;
  media_urls?: string[];
};

const SYSTEM_SYMBOL_URL = "/brand/cpipos-symbol-transparent.png";

const moneyFormatters = {
  th: new Intl.NumberFormat("th-TH", {style:"currency",currency:"THB",minimumFractionDigits:2,maximumFractionDigits:2}),
  en: new Intl.NumberFormat("en-US", {style:"currency",currency:"THB",minimumFractionDigits:2,maximumFractionDigits:2})
};
function formatMoney(value: number, lang: Language) {
  return moneyFormatters[lang === "th" ? "th" : "en"].format(Number.isFinite(value) ? value : 0);
}

function SystemBrand() {
  return (
    <div className="cdv2-system-brand" aria-label="CpIPOS">
      {/* Existing transparent repository asset. No generated image. */}
      <img src={SYSTEM_SYMBOL_URL} alt="" className="cdv2-system-symbol" />
      <div className="cdv2-system-wordmark" aria-hidden="true">
        <span className="cdv2-system-wordmark-dark">Cp</span>
        <span className="cdv2-system-wordmark-blue">IPOS</span>
      </div>
    </div>
  );
}

function LogoOrSystem({ logoUrl, storeName }: { logoUrl?: string | null; storeName: string }) {
  const source=String(logoUrl??"").trim();
  const [failedSource,setFailedSource]=React.useState<string|null>(null);
  if (!source||failedSource===source) return <SystemBrand />;
  return <img key={source} src={source} alt={storeName} className="cdv2-store-logo" onError={()=>setFailedSource(source)} />;
}

export function PosCustomerDisplayV2Screen({
  lang,
  state,
  demo = false
}: {
  lang: Language;
  state: CustomerDisplayV2ScreenState;
  demo?: boolean;
}) {
  const t = lang === "th"
    ? {
        bill: "บิล",
        items: "รายการสินค้า",
        qty: "จำนวน",
        unit: "ราคา/หน่วย",
        amount: "รวม",
        discount: "ส่วนลด",
        total: "ยอดชำระ",
        received: "รับเงินมา",
        change: "เงินทอน",
        qr: "QR ชำระเงิน",
        paid: "ชำระเงินสำเร็จ",
        thanks: "ขอบคุณที่ใช้บริการ"
      }
    : {
        bill: "Bill",
        items: "Items",
        qty: "Qty",
        unit: "Unit",
        amount: "Amount",
        discount: "Discount",
        total: "Amount Due",
        received: "Cash Received",
        change: "Change",
        qr: "Payment QR",
        paid: "Payment Successful",
        thanks: "Thank you"
      };

  const total = Number(state.total_amount ?? 0);
  const discount = Math.max(0, Number(state.discount_amount ?? 0));
  const recycling = !!state.transaction_kind;
  const purchase = state.transaction_kind === "recycling_buy";
  const totalLabel = recycling ? (lang==="th" ? (purchase ? "ยอดเงินที่ร้านจ่าย" : "ยอดเงินที่ร้านรับ") : (purchase ? "Store pays" : "Store receives")) : t.total;
  const transfer = state.phase === "qr" && state.payment_method === "bank_transfer" && !recycling;
  const paid = state.phase === "paid";
  const idle = !transfer && !paid && state.items.length === 0 && state.phase !== "cash";
  const showCash = !recycling && state.payment_method !== "bank_transfer" && (state.phase === "cash" || (paid && state.payment_method === "cash"));

  return (
    <main className="cdv2-screen" data-phase={idle?"idle":transfer?"qr":paid?"paid":state.phase==="cash"?"cash":"cart"}>
      <style>{`
        .cdv2-screen, .cdv2-screen * { box-sizing:border-box; }
        .cdv2-screen { width:100vw;height:100dvh;min-height:0;overflow:hidden;background:#fff;color:#0f172a;font-family:Arial,"Noto Sans Thai",sans-serif;container-type:size; }
        .cdv2-idle {width:100%;height:100%;display:grid;place-items:center;padding:clamp(12px,4cqw,56px);background:radial-gradient(circle at center,#fff,#eef6ff);}
        .cdv2-idle-inner {width:100%;height:100%;min-height:0;display:grid;grid-template-rows:minmax(0,1fr) auto;justify-items:center;align-items:center;gap:12px;text-align:center}
        .cdv2-idle-logo {width:min(80%,640px);height:100%;min-height:0;display:grid;place-items:center}
        .cdv2-idle-name {margin:0;font-size:clamp(18px,4cqw,48px);font-weight:900}
        .cdv2-store-logo {display:block;max-width:100%;max-height:100%;object-fit:contain;background: transparent}
        .cdv2-system-brand {width:100%;height:100%;min-height:0;display:grid;place-items:center;align-content:center;gap:12px;background: transparent}
        .cdv2-system-symbol {display:block;width:min(60%,320px);max-height:65%;object-fit:contain;background: transparent}
        .cdv2-system-wordmark {font-size:clamp(24px,6cqw,64px);font-weight:950;line-height:1}
        .cdv2-system-wordmark-dark {color:#354052}.cdv2-system-wordmark-blue{color:#1296ed}
        .cdv2-layout {height:100%;width:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;min-height:0;overflow:hidden}
        .cdv2-header {min-width:0;padding:clamp(8px,2cqh,22px) clamp(10px,3cqw,32px);border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
        .cdv2-store-name {margin:0;font-size:clamp(15px,3.5cqw,32px);line-height:1.15;font-weight:900;overflow-wrap:anywhere}
        .cdv2-branch-device,.cdv2-bill {font-size:clamp(10px,1.8cqw,16px);color:#64748b;overflow-wrap:anywhere}
        .cdv2-items {min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:clamp(6px,1.6cqh,20px) clamp(8px,3cqw,32px)}
        .cdv2-row {display:grid;grid-template-columns:minmax(0,1fr) minmax(34px,.28fr) minmax(58px,.4fr) minmax(64px,.5fr);gap:clamp(4px,1.4cqw,16px);align-items:center}
        .cdv2-head {padding:0 6px 6px;color:#64748b;font-size:clamp(9px,1.8cqw,15px);font-weight:750}
        .cdv2-item-list {display:grid;gap:clamp(4px,1.2cqh,12px)}
        .cdv2-item {padding:clamp(6px,1.6cqh,16px) 6px;border-radius:8px;background:#f1f5f9}
        .cdv2-item-name {min-width:0;overflow-wrap:anywhere;font-weight:750;font-size:clamp(12px,2.7cqw,23px)}
        .cdv2-center,.cdv2-money {font-size:clamp(10px,2.4cqw,21px);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
        .cdv2-center{text-align:center}.cdv2-money{text-align:right}
        .cdv2-summary {position:sticky;bottom:0;z-index:1;padding:clamp(7px,1.8cqh,24px) clamp(10px,3cqw,32px);border-top:1px solid #cbd5e1;background:#fff;display:grid;gap:clamp(3px,.8cqh,9px);min-width:0}
        .cdv2-summary-line {display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:clamp(11px,2.4cqw,20px)}
        .cdv2-discount {color:#dc2626;font-weight:800}.cdv2-change{color:#047857;font-weight:800}
        .cdv2-total-label{font-weight:750;color:#475569}
        .cdv2-total{font-size:clamp(19px,min(7.5cqw,9cqh),64px);font-weight:950;line-height:1.1;text-align:right;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
        .cdv2-focus {min-height:0;min-width:0;display:grid;place-items:center;overflow:hidden;padding:clamp(6px,2cqh,18px)}
        .cdv2-qr-block,.cdv2-paid {width:100%;height:100%;min-height:0;display:grid;grid-template-rows:auto minmax(0,1fr);justify-items:center;align-items:center;gap:6px;text-align:center}
        .cdv2-qr-label,.cdv2-paid-title {margin:0;font-size:clamp(15px,min(4.5cqw,5cqh),36px);font-weight:900}
        .cdv2-qr-img {display:block;max-width:min(80cqw,100%);max-height:100%;height:100%;width:auto;aspect-ratio:1;object-fit:contain;background:#fff;padding:6px}
        .cdv2-qr-unavailable {padding:12px;color:#475569;font-size:clamp(12px,2.6cqw,22px)}
        .cdv2-paid{grid-template-rows:auto auto;align-content:center;color:#166534}
        .cdv2-paid-icon{font-size:clamp(28px,9cqh,80px);font-weight:950}
        @container (max-width:480px) {
          .cdv2-row{grid-template-columns:minmax(0,1fr) minmax(36px,.32fr) minmax(65px,.6fr)}
          .cdv2-row > :nth-child(3){display:none}
          .cdv2-summary-line.cdv2-total-row{flex-wrap:wrap}
          .cdv2-total{margin-left:auto}
        }
        @container (max-height:350px){.cdv2-branch-device{display:none}.cdv2-header{padding-top:4px;padding-bottom:4px}.cdv2-summary{padding-top:4px;padding-bottom:4px}}
      `}</style>

      {idle ? (
        <section className="cdv2-idle">
          <div className="cdv2-idle-inner">
            <div className="cdv2-idle-logo"><LogoOrSystem logoUrl={state.store_logo_url} storeName={state.store_name} /></div>
            <h1 className="cdv2-idle-name">{state.store_name}</h1>
          </div>
        </section>
      ) : (
        <section className="cdv2-layout">
            <header className="cdv2-header">
              <div>
                <h1 className="cdv2-store-name">{state.store_name}</h1>
                <div className="cdv2-branch-device">{[state.branch_name, state.device_name].filter(Boolean).join(" · ")}</div>
              </div>
              <div className="cdv2-bill">{t.bill} {state.order_no ?? "-"}</div>
            </header>

            {transfer ? (
              <section className="cdv2-focus" data-testid="cdv2-transfer-focus">
                <div className="cdv2-qr-block">
                  <h2 className="cdv2-qr-label">{t.qr}</h2>
                  {state.payment_qr_url ? <img src={state.payment_qr_url} alt={t.qr} className="cdv2-qr-img" /> : <div className="cdv2-qr-unavailable">{demo ? (lang==="th"?"QR จำลอง · ไม่สามารถชำระเงินจริง":"Demo QR · not payable") : (lang==="th"?"กำลังรอ QR จากหน้าขาย":"Waiting for QR from cashier")}</div>}
                </div>
              </section>
            ) : paid ? (
              <section className="cdv2-focus" data-testid="cdv2-paid-focus"><div className="cdv2-paid"><div className="cdv2-paid-icon">✓</div><h2 className="cdv2-paid-title">{recycling ? (lang==="th"?"บันทึกรายการสำเร็จ":"Transaction recorded") : t.paid}</h2></div></section>
            ) : <div className="cdv2-items" data-testid="cdv2-items">
              <div className="cdv2-row cdv2-head">
                <span>{t.items}</span>
                <span style={{ textAlign: "center" }}>{t.qty}</span>
                <span style={{ textAlign: "right" }}>{t.unit}</span>
                <span style={{ textAlign: "right" }}>{t.amount}</span>
              </div>
              <div className="cdv2-item-list">
                {state.items.map((item, index) => (
                  <article key={`${item.product_id}-${index}`} className="cdv2-row cdv2-item">
                    <strong className="cdv2-item-name">{item.name}</strong>
                    <strong className="cdv2-center">{item.quantity_label ?? item.quantity}</strong>
                    <span className="cdv2-money">{formatMoney(item.price, lang)}{item.price_unit_label ? ` /${item.price_unit_label}` : ""}</span>
                    <strong className="cdv2-money">{formatMoney(item.line_total ?? item.price * item.quantity, lang)}</strong>
                  </article>
                ))}
              </div>
            </div>}

            <footer className="cdv2-summary" data-testid="cdv2-fixed-total">
              {!transfer && !paid && discount > 0.004 ? (
                <div className="cdv2-summary-line cdv2-discount">
                  <span>{t.discount}</span>
                  <strong>-{formatMoney(discount, lang)}</strong>
                </div>
              ) : null}
              {!transfer && !paid && recycling && Number(state.tax_amount ?? 0)>0 ? <div className="cdv2-summary-line"><span>VAT</span><strong>{formatMoney(Number(state.tax_amount),lang)}</strong></div> : null}
              {showCash ? (
                <>
                  <div className="cdv2-summary-line cdv2-cash-detail"><span>{t.received}</span><strong>{formatMoney(Number(state.cash_received ?? 0), lang)}</strong></div>
                  <div className="cdv2-summary-line cdv2-change cdv2-cash-detail"><span>{t.change}</span><strong>{formatMoney(Number(state.change_amount ?? 0), lang)}</strong></div>
                </>
              ) : null}
              <div className="cdv2-summary-line cdv2-total-row">
                <span className="cdv2-total-label">{totalLabel}</span>
                <strong className="cdv2-total">{formatMoney(total, lang)}</strong>
              </div>
            </footer>
        </section>
      )}
    </main>
  );
}
