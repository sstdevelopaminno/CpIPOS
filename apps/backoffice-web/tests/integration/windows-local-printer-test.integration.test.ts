import { readFileSync } from "node:fs";
import { renderOpticalShiftSlip, type OpticalShiftSlipInput } from "@/lib/printing/optical-shift-slip";
import { resolveWindowsAgentJob } from "@/lib/printing/windows-print-job-policy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasLocalWindowsPrintBridge, hasReadyWindowsPrintBridge, hasCoreWindowsPrintAcceleration, setCoreWindowsPrintAcceleration, prewarmWindowsHtmlRenderer, openWindowsCashDrawerJob, printWindowsReceiptHtml, testInstalledWindowsPrinter, windowsReceiptHtmlToText } from "@/lib/printing/windows-local-printer-test";

function stubWindowsRuntime(healthUrl = "http://127.0.0.1:3210/health", token = "test-token", nativeBridgeAvailable?: boolean) {
  const local = new Map<string, string>();
  vi.stubGlobal("window", {
    CpIPOSWindowsRuntime: { bridge_health_url: healthUrl, bridge_token: token, native_bridge_available: nativeBridgeAvailable },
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


describe("Optical shift native-text worker payload regression", () => {
  const cases = [
    { paper: 58, kind: "open" },
    { paper: 58, kind: "close" },
    { paper: 80, kind: "open" },
    { paper: 80, kind: "close" }
  ] as const;

  it.each(cases)("preserves the complete $paper mm $kind slip through the native bridge without a sale receipt key", async ({ paper, kind }) => {
    stubWindowsRuntime();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return { ok: true, json: async () => ({ ok: true, data: {
        printed: true, provider: "native_dotnet_print_document", printer_name: "Synthetic printer", job_id: "synthetic-optical-shift"
      } }) } as Response;
    }));
    const slip: OpticalShiftSlipInput = {
      paper, kind, language: "en", currency: "LAK", store: "Synthetic Optical",
      branch: "QA branch", operator: "QA cashier", shiftId: "synthetic-shift",
      openedAt: "2026-12-05T00:00:00Z", closedAt: kind === "close" ? "2026-12-05T03:00:00Z" : null,
      openingCash: 100, expectedCash: 350, actualCash: 340, workCash: 200, workTransfer: 75,
      legacySales: 80, legacyCash: 50, legacyTransfer: 30, cancelled: 1
    };
    const html = renderOpticalShiftSlip(slip);
    const text = renderOpticalShiftSlip(slip, "text");
    const resolved = resolveWindowsAgentJob({
      printerRole: "report", printerAssigned: true,
      metadata: { request_source: kind === "open" ? "shift_open" : "shift_close", payload_format: "shift_report_html_v1" },
      html
    });
    expect(resolved).toEqual({ kind: "html", saleReceipt: false });
    expect(html).toContain("@page{size:" + paper + "mm auto;margin:0}");
    await expect(printWindowsReceiptHtml(html, {
      orderNo: null, plainText: text, renderMode: "native_text"
    })).resolves.toEqual({ printer: "Synthetic printer", spoolJobId: "synthetic-optical-shift" });
    const spool = calls.filter(call => call.url === "http://127.0.0.1:3210/print");
    expect(spool).toHaveLength(1);
    const payload = JSON.parse(String(spool[0].init?.body));
    expect(payload).not.toHaveProperty("html");
    expect(payload.order_no).toBeNull();
    expect(payload.text).toBe(text);
    expect(payload.text).toContain("Operator: QA cashier");
    expect(payload.text).toContain("Opening cash: 100 LAK");
    if (kind === "close") {
      for (const line of ["Work-order cash receipts: 200 LAK", "Work-order transfer receipts: 75 LAK",
        "POS sales: 80 LAK", "POS cash: 50 LAK", "POS transfer: 30 LAK",
        "Cancelled bills: 1", "Expected cash: 350 LAK", "Counted cash: 340 LAK", "Difference: -10 LAK"]) {
        expect(payload.text).toContain(line);
      }
    } else {
      expect(payload.text).not.toContain("Counted cash");
      expect(payload.text).not.toContain("Work-order cash receipts");
    }
  });

  it("keeps the production producer, queue, claim API and worker wired to the tested native payload", () => {
    const read = (path: string) => readFileSync(new URL("../../src/" + path, import.meta.url), "utf8");
    const producer = read("lib/printing/optical-shift-print-service.ts");
    const queue = read("lib/printing/print-service.ts");
    const claim = read("app/api/pos/windows-print/agent/route.ts");
    const worker = read("components/printing/windows-native-print-agent.tsx");
    expect(producer).toContain('payloadText:renderOpticalShiftSlip(slip,"text")');
    expect(queue).toContain("payload_text: input.payloadText");
    expect(claim).toContain("job.payload_text.slice(0, 14_000)");
    expect(claim).toContain('windows_print_render_mode === "native_text"');
    expect(worker).toContain("plainText: job.text ?? null");
    expect(worker).toContain('renderMode: job.render_mode === "native_text" ? "native_text" : "html"');
    expect(worker.indexOf("markAttempted(job.id)")).toBeLessThan(worker.indexOf("printWindowsReceiptHtml(job.html"));
    expect(worker).toContain("if (spoolAccepted) throw error;");
  });
});

describe("Windows bridge failure containment candidate", () => {
  it("keeps Windows runtime routing but makes no physical request if its own listener failed", async () => {
    stubWindowsRuntime("http://127.0.0.1:3210/health", "synthetic-token", false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(hasLocalWindowsPrintBridge()).toBe(true);
    expect(hasReadyWindowsPrintBridge()).toBe(false);
    await expect(testInstalledWindowsPrinter("XP-80C")).rejects.toThrow("Windows Print Bridge ยังไม่พร้อม");
    await expect(printWindowsReceiptHtml("<html><body>test</body></html>")).rejects.toThrow("Windows Print Bridge ยังไม่พร้อม");
    await expect(openWindowsCashDrawerJob({ kickPin: 0, pulseOnMs: 100, pulseOffMs: 100 })).rejects.toThrow("Windows Print Bridge ยังไม่พร้อม");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports exact 401/token rejection without a second spool submission", async () => {
    stubWindowsRuntime();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).startsWith("/api/pos/windows-print/")) return { ok: true } as Response;
      return { ok: false, status: 401, json: async () => ({
        ok: false, error: { code: "bridge_token_required", message: "Missing or invalid CpIPOS bridge token." }
      }) } as Response;
    }));
    await expect(printWindowsReceiptHtml("<html><body>test</body></html>")).rejects.toMatchObject({ name: "WindowsBridgeTokenRejectedError" });
    expect(calls.filter(url => url === "http://127.0.0.1:3210/print")).toHaveLength(1);
  });
});


describe("Windows bridge rejection page-lifetime quarantine", () => {
  it("invalidates acceleration and blocks manual spool, test and drawer after an exact token rejection", async () => {
    stubWindowsRuntime();
    setCoreWindowsPrintAcceleration(true);
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).startsWith("/api/pos/windows-print/")) return { ok: true } as Response;
      return { ok: false, status: 401, json: async () => ({
        ok: false, error: { code: "bridge_token_required" }
      }) } as Response;
    }));
    await expect(printWindowsReceiptHtml("<html><body>synthetic</body></html>")).rejects.toMatchObject({ name: "WindowsBridgeTokenRejectedError" });
    expect(hasCoreWindowsPrintAcceleration()).toBe(false);
    expect(hasLocalWindowsPrintBridge()).toBe(true);
    expect(hasReadyWindowsPrintBridge()).toBe(false);
    await expect(printWindowsReceiptHtml("<html><body>retry</body></html>")).rejects.toMatchObject({ name: "WindowsBridgeTokenRejectedError" });
    await expect(openWindowsCashDrawerJob({ kickPin: 0, pulseOnMs: 100, pulseOffMs: 100 })).rejects.toMatchObject({ name: "WindowsBridgeTokenRejectedError" });
    await expect(testInstalledWindowsPrinter("XP-80C")).rejects.toMatchObject({ name: "WindowsBridgeTokenRejectedError" });
    await prewarmWindowsHtmlRenderer();
    expect(calls.filter(url => url.startsWith("http://127.0.0.1:3210/"))).toEqual(["http://127.0.0.1:3210/print"]);
    stubWindowsRuntime("http://127.0.0.1:3210/health", "new-synthetic-token");
    expect(hasReadyWindowsPrintBridge()).toBe(true);
  });

  it("does not quarantine ambiguous fetch failures as proven token rejection", async () => {
    stubWindowsRuntime();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).startsWith("/api/pos/windows-print/")) return { ok: true } as Response;
      throw new TypeError("Failed to fetch");
    }));
    await expect(printWindowsReceiptHtml("<html><body>synthetic</body></html>")).rejects.toThrow("Failed to fetch");
    expect(hasReadyWindowsPrintBridge()).toBe(true);
  });

  it("quarantines the exact rejection from a non-printing warmup", async () => {
    stubWindowsRuntime();
    const fetchMock = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({
      ok: false, error: { code: "bridge_token_required" }
    }) } as Response));
    vi.stubGlobal("fetch", fetchMock);
    await prewarmWindowsHtmlRenderer();
    expect(hasReadyWindowsPrintBridge()).toBe(false);
    await prewarmWindowsHtmlRenderer();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
