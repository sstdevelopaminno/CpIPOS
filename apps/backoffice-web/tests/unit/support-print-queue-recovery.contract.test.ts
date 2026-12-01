import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
describe("support print queue recovery", () => {
  it("loads notice metadata in parallel without changing scoped branch fallback", () => {
    const routes = source("src/lib/printing/routed-print-service.ts");
    const notice = routes.slice(routes.indexOf("export async function queueRoutedPaymentNotice"));
    expect(notice).toContain("const [storeProfile, sellerName, branchNameValue, language, currencyCode] = await Promise.all([");
    expect(notice).toContain("loadBranchNameValue(args.auth)");
    expect(notice).toContain('branchNameValue ?? storeProfile?.display_name ?? storeProfile?.name ?? "Branch POS"');
    expect(routes).toContain('.eq("tenant_id", auth.tenantId!)');
    expect(routes).toContain('.eq("id", auth.branchId!)');
  });
  it("drains held terminal jobs promptly without replay or parallel claims", () => {
    const agent = source("src/components/printing/windows-native-print-agent.tsx");
    const endpoint = source("src/app/api/pos/windows-print/agent/route.ts");
    expect(agent).toContain("response.stale_job_held === true || response.unsupported_job_held === true");
    expect(agent).toContain("if (heldJob) nextMs = 350;");
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("alreadyAttempted(job.id)");
    expect(endpoint).toContain("stale_job_held: true, prewarm_fast_html: prewarmFastHtml");
    expect(endpoint).toContain("unsupported_job_held: true, prewarm_fast_html: prewarmFastHtml");
    expect(endpoint).toContain("retryable: false");
  });
});
