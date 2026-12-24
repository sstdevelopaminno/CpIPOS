/**
 * Windows Web POS direct test-print pathway.
 *
 * This path is intentionally local to the installed WebView2 wrapper:
 * it never routes a Windows printer test to the Android print agent or the
 * server-side print queue. Only the trusted native wrapper supplies the
 * per-launch LocalPrintBridge token.
 *
 * A successful response means Windows accepted a spool job, NOT proof that
 * paper was physically printed. Do not retry automatically.
 */
import {applyWindowsThermalDocumentGeometry,calibratedWindowsThermalLayout,type WindowsThermalProfile} from "./windows-thermal-profile";

import { isWindowsBridgeReady, isWindowsBridgeTokenRejection, WindowsBridgeTokenRejectedError, type WindowsBridgeRuntime } from "./windows-bridge-readiness";

type Runtime = WindowsBridgeRuntime;

// Page-lifetime latch tied to the native-injected runtime object, not a
// stored token. A component remount must not resume using a rejected bridge.
const rejectedWindowsBridgeRuntimes = new WeakSet<Runtime>();

type BridgeResponse<T> = {
  ok?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

function windowsRuntime(): Runtime | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { CpIPOSWindowsRuntime?: Runtime }).CpIPOSWindowsRuntime ?? null;
}

// Only use the persistent renderer after this authenticated local bridge has
// acknowledged a non-printing warmup. Reset when the authorized agent changes.
let warmedRuntimeToken: string | null = null;
let warmupGeneration = 0;
// UI acceleration hint only, from the authenticated core claim. Never grants permissions.
let coreAcceleration:{token:string;until:number}|null=null;
let coreReceiptProfile:WindowsThermalProfile|null=null;
export function setCoreWindowsPrintAcceleration(enabled:boolean,profile?:WindowsThermalProfile|null){
  const token=windowsRuntime()?.bridge_token;
  coreAcceleration=enabled&&token?{token,until:Date.now()+45_000}:null;
  coreReceiptProfile=coreAcceleration&&profile?.coreWindows===true&&calibratedWindowsThermalLayout(profile.paper,profile,selectedWindowsPrinterName())?profile:null;
}
export function hasCoreWindowsPrintAcceleration(){
  return Boolean(coreAcceleration&&coreAcceleration.token===windowsRuntime()?.bridge_token&&coreAcceleration.until>Date.now());
}
export function getCoreWindowsReceiptProfile(){
  if(!hasCoreWindowsPrintAcceleration()||!coreReceiptProfile||!calibratedWindowsThermalLayout(coreReceiptProfile.paper,coreReceiptProfile,selectedWindowsPrinterName()))return null;
  return coreReceiptProfile;
}
// Preload only the bundled default logo, once per page. A small embedded
// bitmap avoids a remote image download in each separate native WebView.
let coreLogoData:string|null=null;
let coreLogoLoading=false;
export function prepareCoreWindowsReceiptLogo(){
  if(!hasCoreWindowsPrintAcceleration())return;
  prepareDefaultWindowsReceiptLogo();
}
/** Only called from a server-authorized RW fast-document claim. */
export function prepareRwWindowsReceiptLogo(){ prepareDefaultWindowsReceiptLogo(); }
function prepareDefaultWindowsReceiptLogo(){
  if(coreLogoData||coreLogoLoading||typeof Image==="undefined")return;
  coreLogoLoading=true;
  const image=new Image();
  image.onload=()=>{
    try{
      if(!image.naturalWidth||!image.naturalHeight)return;
      const scale=Math.min(1,320/Math.max(image.naturalWidth,image.naturalHeight));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      const ctx=canvas.getContext("2d");
      if(!ctx)return;
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const data=canvas.toDataURL("image/png");
      if(data.length<=80_000&&data.startsWith("data:image/png;base64,"))coreLogoData=data;
    }catch{/* preserve original logo on failure */}
  };
  image.onerror=()=>{coreLogoLoading=false;};
  image.src="/brand/cpipos-logo.png";
}
// Checkout-only fallback for the bundled 769KB image. Keep the original
// shared/RW cache and all HTML/CSS geometry unchanged. Decode the exact same
// bundled image, shrink only if the lossless PNG exceeds the bridge budget.
let coreSaleLogoData:string|null=null;
let coreSaleLogoPending:Promise<string|null>|null=null;
let coreSaleLogoRetryAfter=0;
const CORE_SALE_LOGO_WAIT_MS=120;
const CORE_SALE_LOGO_SRC=/(<img\b[^>]*?\bsrc=["'])\/brand\/cpipos-logo\.png(["'])/gi;
function prepareCoreSaleReceiptLogo():Promise<string|null>{
  if(coreLogoData)return Promise.resolve(coreLogoData);
  if(coreSaleLogoData)return Promise.resolve(coreSaleLogoData);
  if(coreSaleLogoPending)return coreSaleLogoPending;
  if(typeof Image==="undefined"||Date.now()<coreSaleLogoRetryAfter)return Promise.resolve(null);
  const task=new Promise<string|null>(resolve=>{
    const image=new Image();
    let settled=false;
    const finish=(data:string|null)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      image.onload=null;
      image.onerror=null;
      if(data)coreSaleLogoData=data;
      else coreSaleLogoRetryAfter=Date.now()+30_000;
      resolve(data);
    };
    const timeout=setTimeout(()=>finish(null),4000);
    image.onerror=()=>finish(null);
    image.onload=()=>{
      try{
        if(!image.naturalWidth||!image.naturalHeight){finish(null);return;}
        const canvas=document.createElement("canvas");
        // Never drop the logo, substitute another store's logo, or stretch it.
        // 192px is still greater than the default thermal logo display width.
        for(const maxPx of [320,256,192]){
          const scale=Math.min(1,maxPx/Math.max(image.naturalWidth,image.naturalHeight));
          canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
          canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
          const ctx=canvas.getContext("2d");
          if(!ctx)break;
          ctx.drawImage(image,0,0,canvas.width,canvas.height);
          const data=canvas.toDataURL("image/png");
          if(data.length<=80_000&&data.startsWith("data:image/png;base64,")){finish(data);return;}
        }
      }catch{/* fall back to the original receipt source */}
      finish(null);
    };
    image.src="/brand/cpipos-logo.png";
  }).catch(()=>{coreSaleLogoRetryAfter=Date.now()+30_000;return null;});
  coreSaleLogoPending=task;
  void task.finally(()=>{if(coreSaleLogoPending===task)coreSaleLogoPending=null;});
  return task;
}
/** UI-only preload; authenticated CORE renderer hint, never authorizes a print. */
export function primeCoreSaleReceiptLogo(){
  if(hasCoreWindowsPrintAcceleration())void prepareCoreSaleReceiptLogo();
}
async function coreSaleReceiptLogoWithinBudget():Promise<string|null>{
  if(coreLogoData||coreSaleLogoData)return coreLogoData??coreSaleLogoData;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([prepareCoreSaleReceiptLogo(),new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),CORE_SALE_LOGO_WAIT_MS);})]);
  }finally{if(timer!==undefined)clearTimeout(timer);}
}
let warming: {token:string;generation:number;promise:Promise<void>}|null=null;
export function resetWindowsHtmlWarmup(): void {
  warmedRuntimeToken = null;
  warmupGeneration += 1;
  warming=null;
}

export function selectedWindowsPrinterName(): string | null {
  const runtime=windowsRuntime() as (Runtime & {windows_printer?:string}) | null;
  return typeof runtime?.windows_printer==="string" && runtime.windows_printer.trim() ? runtime.windows_printer.trim() : null;
}

export function hasLocalWindowsPrintBridge(): boolean {
  return windowsRuntime() !== null;
}

// Keep runtime identity for routing/UI, even when the local listener failed.
export function hasReadyWindowsPrintBridge(): boolean {
  const runtime = windowsRuntime();
  return isWindowsBridgeReady(runtime) && runtime !== null && !rejectedWindowsBridgeRuntimes.has(runtime);
}

function rememberWindowsBridgeTokenRejection(runtime: Runtime): WindowsBridgeTokenRejectedError {
  rejectedWindowsBridgeRuntimes.add(runtime);
  // Do not invalidate a replacement runtime because an old request completed late.
  if (windowsRuntime() === runtime) {
    setCoreWindowsPrintAcceleration(false);
    resetWindowsHtmlWarmup();
  }
  return new WindowsBridgeTokenRejectedError();
}

function assertWindowsBridgeNotRejected(runtime: Runtime | null): void {
  if (runtime && rejectedWindowsBridgeRuntimes.has(runtime)) throw new WindowsBridgeTokenRejectedError();
}

export async function testInstalledWindowsPrinter(printerName: string): Promise<{ printer: string; spoolJobId: string | null }> {
  const runtime = windowsRuntime();
  if (runtime?.native_bridge_available === false) throw new Error("Windows Print Bridge ยังไม่พร้อม กรุณาตรวจว่ามี CpiPOS เปิดซ้ำอยู่หรือไม่");
  assertWindowsBridgeNotRejected(runtime);
  if (!runtime?.bridge_token || !runtime.bridge_health_url) {
    throw new Error("กรุณาเปิดหน้าเครื่องพิมพ์ในโปรแกรม CpiPOS Windows Web POS ไม่ใช่ Chrome หรือแท็บเบราว์เซอร์");
  }
  const original = new URL(runtime.bridge_health_url);
  if (original.protocol !== "http:" || original.hostname !== "127.0.0.1" || original.port !== "3210" || original.pathname !== "/health") {
    throw new Error("ไม่พบ Windows Print Bridge ที่ปลอดภัยบนเครื่องนี้");
  }
  const target = printerName.trim();
  if (!target || target.length > 128) throw new Error("ไม่ได้ระบุชื่อเครื่องพิมพ์ Windows ที่ถูกต้อง");

  const headers = {
    "X-CpIPOS-Bridge-Token": runtime.bridge_token,
    "Content-Type": "application/json"
  };
  const base = "http://127.0.0.1:3210";
  const controller = new AbortController();
  // The native Windows spooler can take up to 45 seconds. An early HTTP
  // timeout can leave an unknown outcome, so never retry on timeout.
  const timer = window.setTimeout(() => controller.abort(), 65_000);
  try {
    const printersResponse = await fetch(`${base}/printers`, { headers, cache: "no-store", signal: controller.signal });
    const printers = (await printersResponse.json()) as BridgeResponse<{
      resolved_printer?: string;
      printers?: Array<{ name: string; is_valid?: boolean }>;
    }>;
    if (isWindowsBridgeTokenRejection(printersResponse.status, printers?.error?.code)) throw rememberWindowsBridgeTokenRejection(runtime);
    if (!printersResponse.ok || printers.ok !== true || !printers.data) {
      throw new Error("Windows Print Bridge ไม่สามารถอ่านรายชื่อเครื่องพิมพ์ได้");
    }
    const selected = printers.data.printers?.find((candidate) =>
      candidate.is_valid === true && candidate.name?.toLocaleLowerCase() === target.toLocaleLowerCase());
    if (!selected || printers.data.resolved_printer !== selected.name) {
      throw new Error(`เครื่อง Windows ยังไม่ได้เลือก ${target} ให้ตรงกับเครื่องพิมพ์ที่ตั้งค่าไว้`);
    }

    const response = await fetch(`${base}/print/test`, {
      method: "POST",
      headers,
      body: JSON.stringify({ printer_name: selected.name }),
      cache: "no-store",
      signal: controller.signal
    });
    const result = (await response.json()) as BridgeResponse<{ printed?: boolean; printer_name?: string; job_id?: string }>;
    if (isWindowsBridgeTokenRejection(response.status, result?.error?.code)) throw rememberWindowsBridgeTokenRejection(runtime);
    if (!response.ok || result.ok !== true || result.data?.printed !== true || result.data.printer_name !== selected.name) {
      throw new Error(result.error?.message ?? "Windows Print Bridge ไม่ได้รับงานพิมพ์ทดสอบ");
    }
    return { printer: selected.name, spoolJobId: result.data.job_id ?? null };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Windows Print Bridge ตอบช้า ไม่ทราบว่างานพิมพ์ออกหรือไม่ กรุณาตรวจเครื่องก่อน ห้ามกดพิมพ์ซ้ำทันที");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}


/**
 * Stable text mode for 58/80mm Windows thermal printers. HTML WebBrowser.Print
 * can report a spool success without producing paper on XP-80C; the existing
 * native .NET PrintDocument text renderer is confirmed by physical test.
 * Keep the final rendered Thai amounts, product names, and order number.
 */
export function windowsReceiptHtmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<br\s*\/?\s*>|<hr\b[^>]*>/gi, "\n")
    .replace(/<\/\s*(?:tr|div|p|main|header|footer|h[1-6]|li|section|article|table)\s*>/gi, "\n")
    .replace(/<\/?(?:td|th|span|strong)\b[^>]*>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .split(/\r?\n/)
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .filter(line => line.length > 0)
    .join("\n")
    .slice(0, 14_000);
}

const WINDOWS_SALE_PRINT_LEDGER = "cpi_windows_sale_receipts_attempted_v1";

function reserveUniqueWindowsSaleReceipt(orderNo: string) {
  const key = orderNo.trim().slice(0, 100);
  if (!key) throw new Error("Windows receipt order number required");
  try {
    const raw = window.localStorage.getItem(WINDOWS_SALE_PRINT_LEDGER);
    const parsed = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("corrupt");
    if (Object.prototype.hasOwnProperty.call(parsed, key)) {
      throw new Error("ใบเสร็จเลขที่นี้ถูกส่งพิมพ์ไปแล้ว หรือยังไม่ทราบผล ห้ามส่งซ้ำ ให้ใช้พิมพ์ย้อนหลังผ่าน PIN ผู้จัดการ");
    }
    const recent = Object.entries(parsed)
      .filter(([name, time]) => name !== key && typeof time === "number" && Number.isFinite(time))
      .slice(-250);
    const updated = Object.fromEntries([...recent, [key, Date.now()]]);
    window.localStorage.setItem(WINDOWS_SALE_PRINT_LEDGER, JSON.stringify(updated));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("ใบเสร็จเลขที่นี้")) throw error;
    throw new Error("ไม่สามารถบันทึกสถานะป้องกันใบเสร็จซ้ำได้ งดพิมพ์ซ้ำและใช้ใบเสร็จย้อนหลังหลังตรวจเครื่อง");
  }
}

// Manually initiated sales receipt or PIN-authorized historical reprint.
// Never forward a receipt to the old Android Print Agent from this method.
// The caller owns the user action; unknown outcomes must not be auto-retried.
export async function printWindowsReceiptHtml(
  receiptHtml: string,
  options: { orderNo?: string | null; reprint?: boolean; plainText?: string | null; renderMode?: "html" | "native_text"; fastHtml?: boolean; verifiedCoreWarm?:boolean; verifiedRwWarm?:boolean; verifiedCoreSale?:boolean; thermalProfile?:WindowsThermalProfile|null; thermalPaper?:58|80; thermalDocument?:"receipt"|"report"|"shift" } = {}
): Promise<{ printer: string; spoolJobId: string | null; saleLogoEmbedded?:boolean }> {
  const runtime = windowsRuntime();
  if (runtime?.native_bridge_available === false) throw new Error("Windows Print Bridge ยังไม่พร้อม กรุณาตรวจว่ามี CpiPOS เปิดซ้ำอยู่หรือไม่");
  assertWindowsBridgeNotRejected(runtime);
  if (!runtime?.bridge_token || !runtime.bridge_health_url) {
    throw new Error("กรุณาเปิดหน้าขายในโปรแกรม CpiPOS Windows Web POS เพื่อใช้เครื่องพิมพ์ XP-80C");
  }
  let bridge: URL;
  try {
    bridge = new URL(runtime.bridge_health_url);
  } catch {
    throw new Error("Windows Local Print Bridge URL ไม่ถูกต้อง");
  }
  if (bridge.protocol !== "http:" || bridge.hostname !== "127.0.0.1" ||
      bridge.port !== "3210" || bridge.pathname !== "/health" ||
      bridge.username || bridge.password || bridge.search || bridge.hash) {
    throw new Error("ไม่อนุญาตให้ส่งใบเสร็จออกไปยัง Print Bridge ที่ไม่ใช่เครื่องนี้");
  }
  let content = receiptHtml.trim();
  if (!content || content.length > 250_000 || !/<html\b/i.test(content)) {
    throw new Error("รูปแบบใบเสร็จไม่ถูกต้อง หรือมีขนาดใหญ่เกินไป");
  }
  const headers = {
    "X-CpIPOS-Bridge-Token": runtime.bridge_token,
    "Content-Type": "application/json"
  };
  let verifiedPrinter:string|null=null;
  if(options.thermalProfile&&options.thermalPaper&&options.thermalDocument){
    const profile=options.thermalProfile;
    if(profile.paper!==options.thermalPaper)throw new Error("เลือกขนาดกระดาษให้ตรงกับเครื่องพิมพ์");
    let selected=selectedWindowsPrinterName();
    if(!calibratedWindowsThermalLayout(profile.paper,profile,selected)){
      const health=await fetch(bridge.toString(),{headers,cache:"no-store",signal:AbortSignal.timeout(3000)});
      const reply=await health.json() as BridgeResponse<{resolved_printer?:string;selected_printer_valid?:boolean}>;
      if (isWindowsBridgeTokenRejection(health.status, reply?.error?.code)) throw rememberWindowsBridgeTokenRejection(runtime);
      selected=health.ok&&reply.ok&&reply.data?.selected_printer_valid===true?reply.data.resolved_printer??null:null;
    }
    const layout=calibratedWindowsThermalLayout(profile.paper,profile,selected);
    if(!layout)throw new Error("เครื่องพิมพ์ Windows ไม่ตรงกับโปรไฟล์ที่กำหนด");
    verifiedPrinter=selected;
    content=applyWindowsThermalDocumentGeometry(content,profile.paper,layout,options.thermalDocument);
  }
  // WinForms DocumentText uses about:blank as its page URL; relative store
  // logo assets otherwise disappear from printed receipts. Use the current
  // authenticated POS origin as the base, never an untrusted receipt URL.
  const appOrigin = typeof window.location?.origin === "string" && /^https:\/\//i.test(window.location.origin)
    ? window.location.origin
    : null;
  const printableHtml = appOrigin && /<img\b[^>]+src=["']\//i.test(content)
    ? content.replace(/<head([^>]*)>/i, `<head$1><base href="${appOrigin}/" />`)
    : content;
  // Only a server-classified paid CORE sale, never a reprint/QR/shift/CUSTOM.
  const coreSale=options.verifiedCoreSale===true&&options.verifiedCoreWarm===true&&options.reprint!==true&&options.renderMode!=="native_text";
  CORE_SALE_LOGO_SRC.lastIndex=0;
  const hasDefaultLogo=coreSale&&CORE_SALE_LOGO_SRC.test(printableHtml);
  CORE_SALE_LOGO_SRC.lastIndex=0;
  const saleLogo=hasDefaultLogo?await coreSaleReceiptLogoWithinBudget():null;
  // Preserve the established shared renderer gate. The new paid-sale fallback
  // is independent and never changes logo handling on CUSTOM or other menus.
  const legacyLogoData=(options.verifiedCoreWarm===true||options.verifiedRwWarm===true)&&coreLogoData ? coreLogoData : null;
  const logoData=saleLogo??legacyLogoData;
  const candidateHtml=logoData
    ? printableHtml.replace(CORE_SALE_LOGO_SRC,(_match,prefix,suffix)=>prefix+logoData+suffix)
    : printableHtml;
  // An optional image optimization must never make an otherwise valid receipt unprintable.
  const optimizedHtml=candidateHtml.length<=250_000?candidateHtml:printableHtml;
  const saleLogoEmbedded=hasDefaultLogo&&optimizedHtml!==printableHtml;
  if (optimizedHtml.length > 250_000) throw new Error("Windows receipt HTML exceeds the print bridge limit.");
  // The native bridge already validates the configured, installed printer.
  // The separate GET /printers preflight caused an extra failure point before
  // a single receipt could ever reach POST /print.
  const nativePrinterName = verifiedPrinter ?? (typeof (runtime as Runtime & { windows_printer?: unknown }).windows_printer === "string"
    ? String((runtime as Runtime & { windows_printer?: string }).windows_printer ?? "").trim()
    : "");
  const textToPrint = (options.plainText?.trim() || windowsReceiptHtmlToText(printableHtml)).slice(0, 14_000);
  if (!textToPrint.trim()) throw new Error("Windows receipt text is empty after rendering");
  // Lab/tenant-scoped opt-in only: the .NET PrintDocument text renderer is
  // physically verified on the test XP-80. Other Windows stores retain HTML.
  const nativeText = options.renderMode === "native_text";
  // Only sale receipts are guarded here. Historical reprints are separately
  // PIN-authorized and may intentionally print a second copy.
  // This also prevents the manual button racing with the Windows cloud worker
  // for the same paid order; the native spool request is attempted at most once.
  // A concurrent warmup may have received a rejection during HTML preparation.
  assertWindowsBridgeNotRejected(runtime);
  if (options.orderNo && options.reprint !== true) reserveUniqueWindowsSaleReceipt(options.orderNo);
  const controller = new AbortController();
  // WinForms HTML print can consume most of the native 30s HTTP timeout.
  // A timed-out response is indeterminate: do not retry automatically.
  const timer = window.setTimeout(() => controller.abort(), 35_000);
  let stage: "dispatch" | "response" | "timeout" = "dispatch";
  try {
    const response = await fetch("http://127.0.0.1:3210/print", {
      method: "POST",
      headers,
      cache: "no-store",
      signal: controller.signal,
      body: JSON.stringify({
        ...(nativePrinterName ? { printer_name: nativePrinterName } : {}),
        ...(nativeText ? {} : { html: optimizedHtml }),
        ...(nativeText ? {} : { fast_html: options.fastHtml !== false && (options.verifiedCoreWarm === true || options.verifiedRwWarm === true || warmedRuntimeToken === runtime.bridge_token) }),
        text: textToPrint,
        order_no: options.orderNo ?? null,
        metadata: {
          source: "pos_windows_webview2_manual_receipt",
          payload_format: "receipt_html_v1",
          reprint: options.reprint === true
        }
      })
    });
    stage = "response";
    const payload = (await response.json().catch(() => null)) as BridgeResponse<{
      printed?: boolean;
      provider?: string;
      printer_name?: string;
      job_id?: string;
    }> | null;
    if (isWindowsBridgeTokenRejection(response.status, payload?.error?.code)) throw rememberWindowsBridgeTokenRejection(runtime);
    if (!response.ok || payload?.ok !== true || payload.data?.printed !== true ||
        !(nativeText
          ? payload.data?.provider === "native_dotnet_print_document"
          : ["native_webview2_html_receipt", "native_winforms_html_receipt"].includes(payload.data?.provider ?? "")) ||
        (nativePrinterName && payload.data.printer_name !== nativePrinterName)) {
      throw new Error(payload?.error?.message ?? (nativeText
        ? "Windows PrintDocument ไม่ยืนยันการรับงานพิมพ์ข้อความ"
        : "Windows HTML receipt renderer ไม่ยืนยันการรับงานพิมพ์"));
    }
    return { printer: payload.data.printer_name ?? nativePrinterName, spoolJobId: payload.data.job_id ?? null, ...(coreSale?{saleLogoEmbedded}:{}) };
  } catch (error) {
    const unknownOutcome = controller.signal.aborted;
    const message = unknownOutcome
      ? "Bridge timed out; physical print status unknown"
      : error instanceof Error ? error.message : "Windows bridge request failed";
    // Best-effort telemetry only; it must not trigger a second print, block
    // checkout or transmit the bridge token / receipt HTML.
    try {
      void fetch("/api/pos/windows-print/diagnostic", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        keepalive: true,
        body: JSON.stringify({
          order_no: options.orderNo ?? null,
          reprint: options.reprint === true,
          stage: unknownOutcome ? "timeout" : stage,
          error_message: message.slice(0, 320)
        })
      }).catch(() => undefined);
    } catch { /* diagnostic must never affect print outcome */ }
    if (unknownOutcome) {
      throw new Error("ไม่ทราบว่างานพิมพ์ถูกส่งแล้วหรือไม่ ให้ตรวจกระดาษและคิว XP-80C ก่อน ห้ามกดพิมพ์ซ้ำทันที");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Non-printing warmup on the local Windows bridge. A claim response must
 * opt-in the exact tenant/device profile before the caller invokes this.
 * Never throws on an older installed bridge: cold HTML printing remains safe.
 */
export async function prewarmWindowsHtmlRenderer(): Promise<void> {
  const runtime = windowsRuntime();
  if (runtime?.native_bridge_available === false || !runtime?.bridge_token || !runtime.bridge_health_url || rejectedWindowsBridgeRuntimes.has(runtime)) return;
  let url: URL;
  try { url = new URL(runtime.bridge_health_url); } catch { return; }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
      url.port !== "3210" || url.pathname !== "/health" ||
      url.username || url.password || url.search || url.hash) return;
  const token=runtime.bridge_token;
  const generation = warmupGeneration;
  if(warmedRuntimeToken===token)return;
  if(warming?.token===token&&warming.generation===generation)return warming.promise;
  const task=(async()=>{
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 22_000);
  try {
    const response = await fetch("http://127.0.0.1:3210/print/prewarm", {
      method: "POST", cache: "no-store", signal: controller.signal,
      headers: { "X-CpIPOS-Bridge-Token": token,
        "Content-Type": "application/json" },
      body: "{}"
    });
    const result = await response.json().catch(() => null) as BridgeResponse<{ warmed?: boolean }> | null;
    if (isWindowsBridgeTokenRejection(response.status, result?.error?.code)) {
      rememberWindowsBridgeTokenRejection(runtime);
      return;
    }
    if (response.ok && result?.ok === true && result.data?.warmed === true &&
        generation === warmupGeneration && windowsRuntime()?.bridge_token === token) {
      warmedRuntimeToken = token;
    }
  } catch {
    // A warmup failure does not queue or retry a physical print.
  } finally {
    window.clearTimeout(timer);
  }
  })();
  warming={token,generation,promise:task};
  try{await task;}finally{if(warming?.promise===task)warming=null;}
}

/**
 * Execute only a server-authorized, device-bound cash-drawer print job.
 * This endpoint is loopback-only and never retries an unknown physical
 * outcome. Windows Native Print Agent owns the persistent attempt ledger.
 */
export async function openWindowsCashDrawerJob(
  drawer?: { kickPin: 0 | 1; pulseOnMs: number; pulseOffMs: number } | null
): Promise<{ printer: string; spoolJobId: string | null }> {
  const runtime = windowsRuntime() as (Runtime & { windows_printer?: string }) | null;
  if (runtime?.native_bridge_available === false) throw new Error("Windows Print Bridge ยังไม่พร้อม กรุณาตรวจว่ามี CpiPOS เปิดซ้ำอยู่หรือไม่");
  assertWindowsBridgeNotRejected(runtime);
  if (!drawer || ![0, 1].includes(drawer.kickPin) ||
      !Number.isInteger(drawer.pulseOnMs) || drawer.pulseOnMs < 20 || drawer.pulseOnMs > 500 ||
      !Number.isInteger(drawer.pulseOffMs) || drawer.pulseOffMs < 20 || drawer.pulseOffMs > 500) {
    throw new Error("Windows cash drawer command is invalid.");
  }
  if (!runtime?.bridge_token || !runtime.bridge_health_url) {
    throw new Error("Windows Local Print Bridge is unavailable for the cash drawer.");
  }
  let bridge: URL;
  try { bridge = new URL(runtime.bridge_health_url); }
  catch { throw new Error("Windows Local Print Bridge URL is invalid."); }
  if (bridge.protocol !== "http:" || bridge.hostname !== "127.0.0.1" ||
      bridge.port !== "3210" || bridge.pathname !== "/health" ||
      bridge.username || bridge.password || bridge.search || bridge.hash) {
    throw new Error("Windows cash drawer must use the trusted loopback bridge.");
  }
  const printerName = runtime.windows_printer?.trim() ?? "";
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch("http://127.0.0.1:3210/cash-drawer/open", {
      method: "POST",
      headers: { "X-CpIPOS-Bridge-Token": runtime.bridge_token, "Content-Type": "application/json" },
      cache: "no-store",
      signal: controller.signal,
      body: JSON.stringify({
        ...(printerName ? { printer_name: printerName } : {}),
        drawer_connection_mode: "printer-kick",
        drawer_kick_pin: drawer.kickPin,
        drawer_pulse_on_ms: drawer.pulseOnMs,
        drawer_pulse_off_ms: drawer.pulseOffMs
      })
    });
    const body = await response.json().catch(() => null) as BridgeResponse<{
      opened?: boolean; provider?: string; printer_name?: string; job_id?: string;
    }> | null;
    if (isWindowsBridgeTokenRejection(response.status, body?.error?.code)) throw rememberWindowsBridgeTokenRejection(runtime);
    if (!response.ok || body?.ok !== true || body.data?.opened !== true ||
        body.data.provider !== "windows_raw_escpos_cash_drawer" ||
        (printerName && body.data.printer_name !== printerName)) {
      throw new Error(body?.error?.message ?? "Windows cash drawer spool command was not accepted.");
    }
    return { printer: body.data.printer_name ?? printerName, spoolJobId: body.data.job_id ?? null };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Cash drawer command timed out. Check the drawer before retrying manually.");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
