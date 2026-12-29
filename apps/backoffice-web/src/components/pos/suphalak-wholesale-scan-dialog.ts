import { SUPHALAK_WHOLESALE_EVENT, type SuphalakWholesaleScanResult } from "@/lib/retail-wholesale/suphalak-wholesale";
import { RW_SCAN_IDLE_MS, RW_MAX_WAITING_SCANS, RW_LATE_SUFFIX_MS } from "@/lib/retail-wholesale/windows-scan-bridge";
import { asciiKeyFromScannerCode } from "@/lib/grocery-scan-input";
import { GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT, type GeneralSaleLookupProduct } from "@/lib/pos-general-sale-mode";

type WholesaleProduct = GeneralSaleLookupProduct & { wholesale_unit_price?: number; wholesale_minimum?: number };
export function openSuphalakWholesaleScanDialog(input: {
  th: boolean;
  authorized: () => boolean;
  onAdded: (product: GeneralSaleLookupProduct) => void;
  onClose: () => void;
}): (() => void) | null {
  const t = (thai: string, english: string) => input.th ? thai : english;
  const dialog = document.createElement("dialog");
  dialog.className = "m-auto w-[min(94vw,520px)] rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-900/50";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", t("ยิงบาร์โค้ดขายส่ง","Wholesale barcode scanner"));
  const header = document.createElement("h2");
  header.className = "text-xl font-extrabold text-emerald-800";
  header.textContent = t("ขายส่ง · ยิงบาร์โค้ดอัตโนมัติ", "Wholesale · Auto scan");
  const description = document.createElement("p");
  description.className = "mt-2 text-sm text-slate-600";
  description.textContent = t("ยิงครั้งละ 1 ชิ้น · ยิงซ้ำเพื่อเพิ่มจำนวน แล้วปิดเพื่อชำระตามปกติ", "One item per scan. Scan again to increase quantity, then close to pay.");
  const form = document.createElement("form");
  form.className = "mt-4 grid gap-3";
  const skuLabel = document.createElement("label");
  skuLabel.className = "grid gap-1 text-sm font-bold";
  skuLabel.textContent = t("บาร์โค้ด / SKU","Barcode / SKU");
  const sku = document.createElement("input");
  sku.type = "text"; sku.inputMode = "text"; sku.autocomplete = "off"; sku.maxLength = 128;
  sku.autocapitalize = "off";
  sku.placeholder = t("พร้อมยิงบาร์โค้ดขายส่ง", "Ready to scan wholesale barcode");
  sku.className = "min-h-12 rounded-lg border border-emerald-500 px-3 text-base";
  skuLabel.append(sku);
  const status = document.createElement("p");
  status.className = "min-h-10 text-sm font-semibold";
  status.setAttribute("role", "status");
  status.textContent = t("พร้อมสแกนสินค้า","Ready to scan");
  const queueStatus = document.createElement("p");
  queueStatus.className = "text-xs text-slate-600";
  queueStatus.setAttribute("role","status");
  const pendingStatus = document.createElement("p");
  pendingStatus.className = "text-sm font-semibold text-amber-800";
  pendingStatus.setAttribute("role","status");
  const close = document.createElement("button");
  close.type = "button"; close.className = "min-h-11 rounded-xl border border-slate-300 bg-white px-4 font-bold";
  close.textContent = t("ปิด", "Close");
  form.append(skuLabel,status,queueStatus,pendingStatus,close); dialog.append(header,description,form);

  let disposed = false, busy = false, controller: AbortController | null = null;
  let scanTimer: number | null = null;
  let lateSuffixUntil = 0;
  const waiting: string[] = [];
  const pending = new Map<string,{name:string;quantity:number;minimum:number;lineQuantity:number}>();
  let discardPending = false;
  const clearScanTimer = () => {
    if (scanTimer !== null) window.clearTimeout(scanTimer);
    scanTimer = null;
  };
  const updateQueue = () => {
    queueStatus.textContent = busy ? t("กำลังตรวจสอบ · รอ "+waiting.length+" รายการ","Checking · "+waiting.length+" waiting") : "";
  };
  const updatePending = () => {
    pendingStatus.textContent = Array.from(pending.values()).map(p =>
      t(p.name+" · ยิงแล้ว "+p.lineQuantity+"/"+p.minimum+" ชิ้น (ยังไม่ลงบิล)",
        p.name+" · "+p.lineQuantity+"/"+p.minimum+" scanned (not added)")).join(" · ");
    close.textContent = discardPending
      ? t("ละทิ้งรายการไม่ถึงขั้นต่ำและปิด","Discard pending items and close")
      : t("ปิด","Close");
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true; clearScanTimer(); waiting.length=0; pending.clear(); controller?.abort();
    if (dialog.open) dialog.close();
    dialog.remove(); input.onClose();
  };
  const requestClose = (explicit = false) => {
    if (busy || waiting.length || scanTimer !== null || sku.value.trim()) {
      queueStatus.textContent=t("กรุณารอให้สแกนเสร็จก่อนปิด","Wait until queued scans finish before closing.");
      sku.focus();
      return;
    }
    if (pending.size && !(explicit && discardPending)) {
      discardPending = true;
      updatePending();
      queueStatus.textContent=t("ยังมีสินค้าที่ไม่ถึงขั้นต่ำ กรุณายิงเพิ่ม หรือกดละทิ้งเพื่อปิด","Scan more to meet the minimum, or explicitly discard and close.");
      sku.focus();
      return;
    }
    dispose();
  };
  close.addEventListener("click",()=>requestClose(true));
  dialog.addEventListener("cancel", event => {event.preventDefault();requestClose();});
  dialog.addEventListener("close",dispose);

  const drain = async () => {
    if (busy || disposed) return;
    const code=waiting.shift();
    if (!code) { updateQueue(); return; }
    if (!input.authorized()) {waiting.length=0;status.textContent=t("สิทธิ์ขายส่งหมดอายุ กรุณาเปิดใหม่","Wholesale access expired. Reopen the scanner.");updateQueue();return;}
    busy=true;updateQueue();
    let accepted=false;
    status.classList.remove("text-red-700");
    status.textContent=t("กำลังตรวจราคาจากระบบ…","Checking catalog price…");
    controller=new AbortController();const timeout=window.setTimeout(()=>controller?.abort(),5200);
    try {
      // This is a catalog quote, not a sale. The cart add and checkout
      // enforce the actual line minimum, stock, and wholesale price.
      const res=await fetch("/api/pos/products/lookup?rw_price_mode=wholesale&rw_scan_quote=1&sku="+encodeURIComponent(code),{credentials:"same-origin",cache:"no-store",signal:controller.signal});
      const body=await res.json() as {data?:{product?:WholesaleProduct};error?:{code?:string}};
      if (disposed || !input.authorized()) return;
      const product=body.data?.product;
      if (!res.ok || !product || typeof product.wholesale_unit_price !== "number" ||
          !Number.isSafeInteger(product.wholesale_minimum) || Number(product.wholesale_minimum)<1) {
        const reason=body.error?.code;
        status.textContent=reason==="rw_wholesale_price_missing"?t("สินค้านี้ไม่มีราคาขายส่งที่ใช้ได้","No valid wholesale price"):
          t("ไม่สามารถเพิ่มสินค้า กรุณาตรวจสอบบาร์โค้ดและสิทธิ์","Cannot add item. Check barcode and access.");
        return;
      }
      // Only uncommitted scans for this exact product are batched. Once
      // the minimum is met the owner adds them once, then each scan adds one.
      const quantity=(pending.get(product.id)?.quantity ?? 0)+1;
      const requestId=crypto.randomUUID();
      const acknowledgement:{result?:SuphalakWholesaleScanResult}={};
      const onResult=(e:Event)=>{const d=(e as CustomEvent<SuphalakWholesaleScanResult>).detail;if(d?.requestId===requestId)acknowledgement.result=d;};
      window.addEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT,onResult);
      try{window.dispatchEvent(new CustomEvent(SUPHALAK_WHOLESALE_EVENT,{detail:{requestId,product,quantity}}));}
      finally{window.removeEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT,onResult);}
      const result=acknowledgement.result;
      if(result?.status==="minimum" && Number.isSafeInteger(result.lineQuantity)){
        pending.set(product.id,{name:product.name,quantity,minimum:Number(product.wholesale_minimum),lineQuantity:Number(result.lineQuantity)});
        updatePending();
        status.textContent=t("ยิงสินค้าเดิมเพิ่มให้ถึงขั้นต่ำ","Scan this product again to meet its minimum.");
        accepted=true;
        return;
      }
      if(result?.status==="unavailable" && result.stockRejected===true){
        status.classList.add("text-red-700");
        status.textContent=t("สต๊อกไม่เพียงพอ: "+product.name+" · ยังไม่ได้เพิ่มลงบิล","Insufficient stock: "+product.name+" · not added to bill");
        return;
      }
      if(result?.status!=="added"){status.textContent=t("เพิ่มไม่สำเร็จ ตรวจสอบสต๊อก ราคา หรือบิลปัจจุบัน","Could not add. Check stock, price or current bill.");return;}
      pending.delete(product.id);updatePending();
      const lineQuantity= result.lineQuantity ?? quantity;
      status.textContent=product.name+" · "+lineQuantity+" × ฿"+product.wholesale_unit_price.toFixed(2)+" = ฿"+(lineQuantity*product.wholesale_unit_price).toFixed(2);
      accepted=true;
      input.onAdded(product);
    } catch { if(!disposed)status.textContent=t("ค้นหาไม่สำเร็จ กรุณาสแกนใหม่","Lookup failed. Scan again."); }
    finally {
      window.clearTimeout(timeout);
      busy=false;
      if (!disposed) {
        if (!accepted && waiting.length) {
          const dropped=waiting.length;waiting.length=0;
          status.textContent += t(" · หยุดคิว "+dropped+" รายการ กรุณายิงใหม่"," · "+dropped+" queued scans stopped; scan again.");
        }
        updateQueue();
        if (accepted && waiting.length) void drain();
      }
    }
  };
  const enqueueCurrent = () => {
    clearScanTimer();
    const code=sku.value.trim();
    if (disposed || !code) return;
    sku.value="";
    lateSuffixUntil=window.performance.now()+RW_LATE_SUFFIX_MS;
    discardPending=false;updatePending();
    if (!input.authorized()) {status.textContent=t("สิทธิ์ขายส่งหมดอายุ กรุณาเปิดใหม่","Wholesale access expired. Reopen the scanner.");return;}
    if (waiting.length>=RW_MAX_WAITING_SCANS) {
      status.textContent=t("คิวเต็ม กรุณารอก่อนยิงสินค้ารายการนี้อีกครั้ง","Queue full. Wait, then scan this item again.");
      return;
    }
    waiting.push(code);
    sku.focus();updateQueue();
    void drain();
  };
  const scheduleScan = () => {
    clearScanTimer();
    if (sku.value.trim()) scanTimer=window.setTimeout(enqueueCurrent,RW_SCAN_IDLE_MS);
  };
  // Enter/Tab suffixes submit immediately; a suffix-free HID burst submits
  // once after idle. Clearing the field and timer prevents a late suffix
  // from replaying that scan.
  sku.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey && (sku.value.trim() || window.performance.now()<lateSuffixUntil))) {
      event.preventDefault();event.stopPropagation();
      if (!event.repeat) enqueueCurrent();
      return;
    }
    const mapped=asciiKeyFromScannerCode(event.code,event.key,event.shiftKey);
    if(mapped){event.preventDefault();sku.setRangeText(mapped,sku.selectionStart??sku.value.length,sku.selectionEnd??sku.value.length,"end");scheduleScan();}
  });
  sku.addEventListener("input",event=>{if (!(event instanceof InputEvent && event.isComposing)) scheduleScan();});
  sku.addEventListener("compositionend",scheduleScan);
  form.addEventListener("submit", event => {event.preventDefault();enqueueCurrent();});
  document.body.append(dialog);
  try{dialog.showModal();sku.focus();}catch{dispose();return null;}
  return dispose;
}
