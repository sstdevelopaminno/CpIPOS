"use client";
import { EMPTY_RW_FILTERS, type RwAdvancedFilters } from "@/lib/retail-wholesale/stock-advanced-filters";

export function RwStockAdvancedFilters({ th, value, onChange, canManageCatalog }: {
  th: boolean;
  value: RwAdvancedFilters;
  onChange: (next: RwAdvancedFilters) => void;
  canManageCatalog: boolean;
}) {
  const t = (thai: string, english: string) => th ? thai : english;
  const cls = "min-h-10 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm font-normal text-slate-900";
  const set = <K extends keyof RwAdvancedFilters,>(key: K, v: RwAdvancedFilters[K]) => onChange({ ...value, [key]: v });
  const valueOptions = [
    ["all", t("ทั้งหมด", "All")], ["present", t("มีค่ามากกว่า 0", "Positive value")], ["missing", t("ไม่มี / 0 บาท", "Missing / zero")]
  ] as const;
  const priceFields = [
    ...(canManageCatalog ? [["cost", t("ราคาต้นทุน", "Cost")] as const] : []),
    ["retail", t("ราคาขายหน้าร้าน", "Retail price")],
    ["wholesale", t("ราคาขายส่ง", "Wholesale price")],
    ["online", t("ราคาขายออนไลน์", "Online price")],
    ["special", t("ราคาพิเศษ", "Special price")]
  ] as const;
  return <section id="rw-stock-advanced-filters" aria-label={t("ตัวกรองเพิ่มเติม", "Advanced filters")} className="mb-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-extrabold text-slate-900">{t("คัดกรองสินค้า", "Filter products")}</h3>
      <button type="button" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold" onClick={() => onChange({...EMPTY_RW_FILTERS})}>{t("ล้างตัวกรองเพิ่มเติม", "Reset advanced filters")}</button>
    </div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="grid min-w-0 gap-1 text-xs font-bold">{t("เลขบาร์โค้ด / SKU", "Barcode / SKU")}<input className={cls} value={value.barcode} onChange={e => set("barcode", e.target.value)} placeholder={t("กรอกหรือยิงบาร์โค้ด", "Type or scan barcode")} /></label>
      <label className="grid gap-1 text-xs font-bold">{t("สถานะหมวดหมู่", "Category status")}<select className={cls} value={value.category} onChange={e => set("category", e.target.value as RwAdvancedFilters["category"])}><option value="all">{t("ทั้งหมด", "All")}</option><option value="present">{t("มีหมวดหมู่", "Assigned")}</option><option value="missing">{t("ไม่มีหมวดหมู่", "Unassigned")}</option></select></label>
      {priceFields.map(([key, label]) => <label key={key} className="grid gap-1 text-xs font-bold">{label}<select className={cls} value={value[key]} onChange={e => set(key, e.target.value as RwAdvancedFilters[typeof key])}>{valueOptions.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label>)}
      <label className="grid gap-1 text-xs font-bold">{t("จำนวนสต๊อก", "Stock quantity")}<select className={cls} value={value.stock} onChange={e => set("stock", e.target.value as RwAdvancedFilters["stock"])}><option value="all">{t("ทั้งหมด", "All")}</option><option value="positive">{t("มีสต๊อก", "In stock")}</option><option value="zero">{t("สต๊อกเป็น 0", "Zero stock")}</option><option value="negative">{t("สต๊อกติดลบ", "Negative stock")}</option><option value="low">{t("สต๊อกต่ำกว่า 30 (มากกว่า 0)", "Low stock (1–29)")}</option><option value="unknown">{t("ยังไม่ทราบจำนวน", "Unknown stock")}</option></select></label>
      <label className="grid gap-1 text-xs font-bold">{t("กรองตามวันที่", "Date field")}<select className={cls} value={value.dateField} onChange={e => set("dateField", e.target.value as RwAdvancedFilters["dateField"])}><option value="updated_at">{t("วันที่แก้ไขล่าสุด", "Last updated")}</option><option value="created_at">{t("วันที่สร้างสินค้า", "Date created")}</option></select></label>
      <label className="grid gap-1 text-xs font-bold">{t("ตั้งแต่", "From")}<input type="date" className={cls} value={value.from} onChange={e => set("from", e.target.value)} /></label>
      <label className="grid gap-1 text-xs font-bold">{t("ถึง", "To")}<input type="date" className={cls} value={value.to} onChange={e => set("to", e.target.value)} /></label>
    </div>
    {value.from && value.to && value.from > value.to && <p role="alert" className="mt-2 text-xs font-bold text-red-700">{t("วันที่เริ่มต้นต้องไม่เกินวันที่สิ้นสุด", "Start date must not be after end date")}</p>}
    <p className="mt-2 text-xs text-slate-600">{t("ใช้ร่วมกับช่องค้นหาและหมวดหมู่ด้านบน · วันที่ตามเวลาไทย · ไม่มี/0 หมายถึงไม่มีค่าบวกที่ยืนยันได้", "Combined with search and category above · Bangkok dates · missing/zero means no confirmed positive price")}</p>
  </section>;
}
