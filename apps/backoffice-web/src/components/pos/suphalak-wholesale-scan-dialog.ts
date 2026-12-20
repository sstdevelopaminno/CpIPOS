import { SUPHALAK_WHOLESALE_EVENT } from "@/lib/retail-wholesale/suphalak-wholesale";
import { asciiKeyFromScannerCode, validatedGroceryScanQuantity } from "@/lib/grocery-scan-input";
import { GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT, type GeneralSaleAddProductResult, type GeneralSaleLookupProduct } from "@/lib/pos-general-sale-mode";

type WholesaleProduct = GeneralSaleLookupProduct & { wholesale_unit_price?: number; wholesale_minimum?: number };
export function openSuphalakWholesaleScanDialog(input: { th: boolean; authorized: () => boolean; onClose: () => void }): (() => void) | null {
  const t = (thai: string, english: string) => input.th ? thai : english;
  const dialog = document.createElement("dialog");
  dialog.className = "m-auto w-[min(94vw,520px)] rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-900/50";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", t("ยิงบาร์โค้ดขายส่ง","Wholesale barcode scanner"));
  const header = document.createElement("h2");
  header.className = "text-xl font-extrabold text-emerald-800";
  header.textContent = t("ขายส่ง · ยิงบาร์โค้ด", "Wholesale · Scan barcode");
  const description = document.createElement("p");
  description.className = "mt-2 text-sm text-slate-600";
  description.textContent = t("เพิ่มสินค้าราคาขายส่งลงบิลปัจจุบัน แล้วปิดหน้าต่างเพื่อชำระตามปกติ", "Add wholesale-priced items to the current bill, then close and pay as usual.");
  const form = document.createElement("form");
  form.className = "mt-4 grid gap-3";
  const qtyLabel = document.createElement("label");
  qtyLabel.className = "grid gap-1 text-sm font-bold";
  qtyLabel.textContent = t("จำนวน","Quantity");
  const qty = document.createElement("input");
  qty.type = "number"; qty.min = "1"; qty.max = "9999"; qty.step = "1"; qty.value = "1";
  qty.className = "min-h-11 rounded-lg border border-slate-300 px-3";
  qtyLabel.append(qty);
  const skuLabel = document.createElement("label");
  skuLabel.className = "grid gap-1 text-sm font-bold";
  skuLabel.textContent = t("บาร์โค้ด / SKU","Barcode / SKU");
  const sku = document.createElement("input");
  sku.type = "text"; sku.inputMode = "text"; sku.autocomplete = "off"; sku.maxLength = 128;
  sku.placeholder = t("ยิงบาร์โค้ดแล้วกด Enter","Scan barcode and press Enter");
  sku.className = "min-h-12 rounded-lg border border-emerald-500 px-3 text-base";
  skuLabel.append(sku);
  const status = document.createElement("p");
  status.className = "min-h-10 text-sm font-semibold";
  status.setAttribute("role", "status");
  const buttons = document.createElement("div");
  buttons.className = "flex flex-wrap gap-2";
  const add = document.createElement("button");
  add.type = "submit"; add.className = "min-h-11 flex-1 rounded-xl bg-emerald-700 px-4 font-bold text-white disabled:opacity-50";
  add.textContent = t("เพิ่มราคาขายส่ง", "Add wholesale item");
  const close = document.createElement("button");
  close.type = "button"; close.className = "min-h-11 rounded-xl border border-slate-300 bg-white px-4 font-bold";
  close.textContent = t("ปิด", "Close");
  buttons.append(add,close); form.append(qtyLabel,skuLabel,status,buttons); dialog.append(header,description,form);
  let disposed = false, busy = false, controller: AbortController | null = null;
  const waiting: Array<{quantity:number;code:string}> = [];
  const maxWaiting = 8;
  const queueStatus = document.createElement("p");
  queueStatus.className = "text-xs text-slate-600";
  queueStatus.setAttribute("role","status");
  form.insertBefore(queueStatus,buttons);
  const updateQueue = () => {
    queueStatus.textContent = busy ? t("กำลังตรวจสอบ · รอ "+waiting.length+" รายการ","Checking · "+waiting.length+" waiting") : "";
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true; waiting.length=0; controller?.abort();
    if (dialog.open) dialog.close();
    dialog.remove(); input.onClose();
  };
  const requestClose = () => {
    if (busy || waiting.length) {
      queueStatus.textContent=t("กรุณารอให้สแกนเสร็จก่อนปิด","Wait until queued scans finish before closing.");
      return;
    }
    dispose();
  };
  close.addEventListener("click",requestClose);
  dialog.addEventListener("cancel", event => {event.preventDefault();requestClose();});
  dialog.addEventListener("close",dispose);
  // Preserve physical scanner keys in a Thai Windows keyboard layout while
  // keeping all global checkout shortcuts outside the modal.
  sku.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Enter") {event.preventDefault();event.stopPropagation();if(!event.repeat)form.requestSubmit();return;}
    const mapped=asciiKeyFromScannerCode(event.code,event.key,event.shiftKey);
    if(mapped){event.preventDefault();sku.setRangeText(mapped,sku.selectionStart??sku.value.length,sku.selectionEnd??sku.value.length,"end");}
  });
  const drain = async () => {
    if (busy || disposed) return;
    const next=waiting.shift();
    if (!next) { updateQueue(); return; }
    const {quantity,code}=next;
    if (!input.authorized()) {waiting.length=0;status.textContent=t("สิทธิ์ขายส่งหมดอายุ กรุณาเปิดใหม่","Wholesale access expired. Reopen the scanner.");updateQueue();return;}
    busy=true;updateQueue();
    let added=false;
    status.textContent=t("กำลังตรวจราคาจากระบบ…","Checking catalog price…");
    controller=new AbortController();const timeout=window.setTimeout(()=>controller?.abort(),5200);
    try {
      const res=await fetch("/api/pos/products/lookup?rw_price_mode=wholesale&quantity="+quantity+"&sku="+encodeURIComponent(code),{credentials:"same-origin",cache:"no-store",signal:controller.signal});
      const body=await res.json() as {data?:{product?:WholesaleProduct};error?:{code?:string}};
      if (disposed || !input.authorized()) return;
      const product=body.data?.product;
      if (!res.ok || !product || typeof product.wholesale_unit_price !== "number") {
        const reason=body.error?.code;
        status.textContent=reason==="rw_wholesale_price_missing"?t("สินค้านี้ไม่มีราคาขายส่งที่ใช้ได้","No valid wholesale price"):
          reason==="rw_wholesale_minimum_not_met"?t("จำนวนไม่ถึงขั้นต่ำราคาขายส่ง","Wholesale minimum not met"):
          t("ไม่สามารถเพิ่มสินค้า กรุณาตรวจสอบบาร์โค้ดและสิทธิ์","Cannot add item. Check barcode and access.");
        return;
      }
      const requestId=crypto.randomUUID();
      let result:GeneralSaleAddProductResult["status"]|null=null;
      const onResult=(e:Event)=>{const d=(e as CustomEvent<GeneralSaleAddProductResult>).detail;if(d?.requestId===requestId)result=d.status;};
      window.addEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT,onResult);
      try{window.dispatchEvent(new CustomEvent(SUPHALAK_WHOLESALE_EVENT,{detail:{requestId,product,quantity}}));}
      finally{window.removeEventListener(GENERAL_SALE_ADD_PRODUCT_RESULT_EVENT,onResult);}
      if(result!=="added"){status.textContent=t("เพิ่มไม่สำเร็จ ตรวจสอบสต๊อก ราคา หรือบิลปัจจุบัน","Could not add. Check stock, price or current bill.");return;}
      status.textContent=product.name+" · "+quantity+" × ฿"+product.wholesale_unit_price.toFixed(2)+" = ฿"+(quantity*product.wholesale_unit_price).toFixed(2);
      added=true;
    } catch { if(!disposed)status.textContent=t("ค้นหาไม่สำเร็จ กรุณาสแกนใหม่","Lookup failed. Scan again."); }
    finally {
      window.clearTimeout(timeout);
      busy=false;
      if (!disposed) {
        if (!added && waiting.length) {
          const dropped=waiting.length;waiting.length=0;
          status.textContent += t(" · หยุดคิว "+dropped+" รายการ กรุณายิงใหม่"," · "+dropped+" queued scans stopped; scan again.");
        }
        updateQueue();
        if (added && waiting.length) void drain();
      }
    }
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (disposed) return;
    const quantity=validatedGroceryScanQuantity(qty.value),code=sku.value.trim();
    if (!quantity || !code || !input.authorized()) {status.textContent=t("ตรวจสอบสิทธิ์ รหัสสินค้า และจำนวนอีกครั้ง","Check access, barcode and quantity.");return;}
    if (waiting.length>=maxWaiting) {
      queueStatus.textContent=t("คิวเต็ม กรุณารอก่อนยิงสินค้ารายการนี้","Queue full. Wait before submitting this barcode again.");
      return;
    }
    waiting.push({quantity,code});
    sku.value="";qty.value="1";sku.focus();updateQueue();
    void drain();
  });
  document.body.append(dialog);
  try{dialog.showModal();sku.focus();}catch{dispose();return null;}
  return dispose;
}
