import { afterEach, describe, expect, it, vi } from "vitest";
import { hasLocalWindowsPrintBridge, printWindowsReceiptHtml, testInstalledWindowsPrinter, windowsReceiptHtmlToText } from "@/lib/printing/windows-local-printer-test";

function stubWindowsRuntime(healthUrl = "http://127.0.0.1:3210/health", token = "test-token") {
  const local = new Map<string, string>();
  vi.stubGlobal("window", {
    CpIPOSWindowsRuntime: { bridge_health_url: healthUrl, bridge_token: token },
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => { local.set(key, value); }
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Windows direct native receipt test", () => {
  it("submits only one test to the installed, selected XP-80C queue", async () => {
    stubWindowsRuntime();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/printers")) {
        return { ok: true, json: async () => ({
          ok: true, data: { resolved_printer: "XP-80C", printers: [
            { name: "XP-80C", is_valid: true },
            { name: "Bad Queue", is_valid: false }
          ] }
        }) } as Response;
      }
      return { ok: true, json: async () => ({
        ok: true, data: { printed: true, printer_name: "XP-80C", job_id: "win-test-1" }
      }) } as Response;
    }));

    expect(hasLocalWindowsPrintBridge()).toBe(true);
    await expect(testInstalledWindowsPrinter("XP-80C")).resolves.toEqual({
      printer: "XP-80C", spoolJobId: "win-test-1"
    });
    expect(calls.map((call) => call.url)).toEqual([
      "http://127.0.0.1:3210/printers",
      "http://127.0.0.1:3210/print/test"
    ]);
    expect(calls[0].init?.headers).toMatchObject({ "X-CpIPOS-Bridge-Token": "test-token" });
    expect(calls[1].init?.method).toBe("POST");
    expect(calls[1].init?.body).toBe(JSON.stringify({ printer_name: "XP-80C" }));
  });

  it("does not submit a test if a different Windows printer is selected", async () => {
    stubWindowsRuntime();
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({
      ok: true, data: { resolved_printer: "Microsoft Print to PDF", printers: [
        { name: "XP-80C", is_valid: true },
        { name: "Microsoft Print to PDF", is_valid: true }
      ] }
    }) } as Response));
    vi.stubGlobal("fetch", fetchMock);
    await expect(testInstalledWindowsPrinter("XP-80C")).rejects.toThrow("ยังไม่ได้เลือก XP-80C");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects arbitrary remote server URL without dispatching a print job", async () => {
    stubWindowsRuntime("https://remote.example.org/health");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(testInstalledWindowsPrinter("XP-80C")).rejects.toThrow("ไม่พบ Windows Print Bridge");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires native WebView2 runtime; plain Chrome cannot test Windows queue", async () => {
    vi.stubGlobal("window", { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(hasLocalWindowsPrintBridge()).toBe(false);
    await expect(testInstalledWindowsPrinter("XP-80C")).rejects.toThrow("โปรแกรม CpiPOS Windows Web POS");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("manual Windows sales and historical receipt printing", () => {
  const html = "<!doctype html><html lang=\"th\"><body>ข้าวมันไก่สามเซียน</body></html>";

  it("preserves Thai store, item, amount and receipt number in text mode", () => {
    const text = windowsReceiptHtmlToText('<html><style>.x{color:red}</style><body><h1>ข้าวมันไก่สามเซียน</h1><p>บิล TKO-261104-004</p><tr><td>ก๋วยเตี๋ยว</td><td>50.00</td></tr><div>ยอดรวม <strong>฿50.00</strong></div></body></html>');
    expect(text).toContain("ข้าวมันไก่สามเซียน");
    expect(text).toContain("ก๋วยเตี๋ยว");
    expect(text).toContain("TKO-261104-004");
    expect(text).toContain("฿50.00");
    expect(text).not.toContain("color:red");
    expect(text.split("\n").length).toBeGreaterThan(2);
  });

  it("submits exactly one canonical HTML receipt via /print with the native bridge resolving the selected printer", async () => {
    stubWindowsRuntime();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        json: async () => ({ ok: true, data: {
          printed: true, provider: "native_webview2_html_receipt", printer_name: "XP-80C", job_id: "CPIPOS-HTML-001"
        } })
      } as Response;
    }));
    await expect(printWindowsReceiptHtml(html, { orderNo: "BILL001", reprint: true })).resolves.toEqual({
      printer: "XP-80C", spoolJobId: "CPIPOS-HTML-001"
    });
    expect(calls.map((x) => x.url)).toEqual(["http://127.0.0.1:3210/print"]);
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.headers).toMatchObject({ "X-CpIPOS-Bridge-Token": "test-token" });
    const payload = JSON.parse(String(calls[0].init?.body));
    expect(payload).toMatchObject({
      html,
      text: "ข้าวมันไก่สามเซียน",
      order_no: "BILL001",
      metadata: { payload_format: "receipt_html_v1", reprint: true }
    });
    expect(payload).not.toHaveProperty("printer_name");
  });

  it("uses physically verified native .NET text renderer only on explicit tenant/device opt-in", async () => {
    stubWindowsRuntime();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return { ok: true, json: async () => ({ ok: true, data: {
        printed: true, provider: "native_dotnet_print_document", printer_name: "Xprinter XP-80", job_id: "CPIPOS-TEXT-001"
      } }) } as Response;
    }));
    await expect(printWindowsReceiptHtml(html, {
      orderNo: "LAB-RECYCLING-1", reprint: true,
      plainText: "รับซื้อสินค้า\\nเหล็ก 2 กก. 20.00\\nรวม 20.00 บาท",
      renderMode: "native_text"
    })).resolves.toEqual({ printer: "Xprinter XP-80", spoolJobId: "CPIPOS-TEXT-001" });
    const spool = calls.filter(call => call.url === "http://127.0.0.1:3210/print");
    expect(spool).toHaveLength(1);
    const payload = JSON.parse(String(spool[0].init?.body));
    expect(payload).not.toHaveProperty("html");
    expect(payload.text).toContain("รวม 20.00 บาท");
    expect(payload.order_no).toBe("LAB-RECYCLING-1");
  });

  it("does not silently accept a .NET text acknowledgement for a non-opted-in HTML receipt", async () => {
    stubWindowsRuntime();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).startsWith("/api/pos/windows-print/")
      ? { ok: true } as Response
      : { ok: true, json: async () => ({ ok: true, data: {
          printed: true, provider: "native_dotnet_print_document", printer_name: "XP-80C"
        } }) } as Response));
    await expect(printWindowsReceiptHtml(html, { renderMode: "html" })).rejects.toThrow("HTML receipt renderer");
  });

  it("lets the installed Windows bridge reject a missing printer and audits the failure", async () => {
    stubWindowsRuntime();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith("/api/pos/windows-print/")) return { ok: true } as Response;
      return {
        ok: false,
        json: async () => ({ ok: false, error: { message: "Printer is not installed on this Windows machine: XP-80C" } })
      } as Response;
    }));
    await expect(printWindowsReceiptHtml(html, { orderNo: "TKO1" })).rejects.toThrow("Printer is not installed");
    expect(calls.filter((x) => x.url === "http://127.0.0.1:3210/print")).toHaveLength(1);
    const audit = calls.find((x) => x.url === "/api/pos/windows-print/diagnostic");
    expect(audit).toBeDefined();
    expect(JSON.parse(String(audit?.init?.body))).toMatchObject({
      order_no: "TKO1", stage: "response", reprint: false
    });
    expect(String(audit?.init?.body)).not.toContain("test-token");
    expect(String(audit?.init?.body)).not.toContain(html);
  });

  it("rejects a text-renderer acknowledgement for a canonical HTML receipt", async () => {
    stubWindowsRuntime();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      return String(url).startsWith("/api/pos/windows-print/")
        ? { ok: true } as Response
        : { ok: true, json: async () => ({ ok: true, data: {
          printed: true, provider: "native_dotnet_print_document", printer_name: "XP-80C"
        } }) } as Response;
    }));
    await expect(printWindowsReceiptHtml(html)).rejects.toThrow("HTML receipt renderer");
    expect(calls).toEqual(["http://127.0.0.1:3210/print", "/api/pos/windows-print/diagnostic"]);
  });

  it("rejects non-loopback receipt destinations before any print", async () => {
    stubWindowsRuntime("https://example.com/health");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(printWindowsReceiptHtml(html)).rejects.toThrow("ไม่อนุญาตให้ส่งใบเสร็จ");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prevents a second sale receipt dispatch of the same order but permits PIN-authorized reprint", async () => {
    stubWindowsRuntime();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      return { ok: true, json: async () => ({ ok: true, data: {
        printed: true, provider: "native_winforms_html_receipt", printer_name: "XP-80C", job_id: "spool-ok"
      } }) } as Response;
    }));
    await printWindowsReceiptHtml(html, { orderNo: "TKO-261104-001" });
    await expect(printWindowsReceiptHtml(html, { orderNo: "TKO-261104-001" })).rejects.toThrow("ถูกส่งพิมพ์ไปแล้ว");
    expect(calls).toEqual(["http://127.0.0.1:3210/print"]);
    await printWindowsReceiptHtml(html, { orderNo: "TKO-261104-001", reprint: true });
    expect(calls).toHaveLength(2);
  });
});

describe("calibrated Windows manual thermal documents",()=>{
  const html='<html><head><style>@page{size:80mm auto;margin:0}</style></head><body><main class="receipt58">฿199.00</main></body></html>';
  const profile={printerName:"XP-80",paper:80 as const,width:62,left:5.5,prewarm:true};
  it("resolves the actual local printer on a stale bootstrap name and spools calibrated geometry once",async()=>{
    stubWindowsRuntime();
    const calls:Array<{url:string;init?:RequestInit}>=[];
    vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{
      calls.push({url,init});
      return {ok:true,json:async()=>url.endsWith("/health")?{ok:true,data:{resolved_printer:"XP-80",selected_printer_valid:true}}:{ok:true,data:{printed:true,printer_name:"XP-80",job_id:"manual-geometry",provider:"native_webview2_html_receipt"}}} as Response;
    }));
    await printWindowsReceiptHtml(html,{reprint:true,thermalProfile:profile,thermalPaper:80,thermalDocument:"receipt"});
    expect(calls.map(c=>c.url)).toEqual(["http://127.0.0.1:3210/health","http://127.0.0.1:3210/print"]);
    const payload=JSON.parse(String(calls[1].init?.body));
    expect(payload.printer_name).toBe("XP-80");
    expect(payload.html).toContain("max-width:62mm!important;margin:0 0 0 5.5mm!important");
    expect(payload.html).toContain("฿199.00");
  });
  it("never dispatches on an unrelated printer or mismatched paper",async()=>{
    stubWindowsRuntime();
    const fetchMock=vi.fn(async()=>({ok:true,json:async()=>({ok:true,data:{resolved_printer:"Other",selected_printer_valid:true}})}) as Response);
    vi.stubGlobal("fetch",fetchMock);
    await expect(printWindowsReceiptHtml(html,{reprint:true,thermalProfile:profile,thermalPaper:58,thermalDocument:"receipt"})).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(printWindowsReceiptHtml(html,{reprint:true,thermalProfile:profile,thermalPaper:80,thermalDocument:"receipt"})).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
