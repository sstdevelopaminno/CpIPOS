import { describe, expect, it } from "vitest";
import { GET } from "@/app/mobile-counter/app-manifest/route";
import { mobileCounterDeploymentAction } from "@/lib/mobile-counter-deployment-policy";

describe("installable mobile sales app", () => {
  it("launches only the dedicated mobile counter and exposes public icons, not POS routes", async () => {
    const response = GET();
    expect(response.headers.get("content-type")).toBe("application/manifest+json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const manifest = await response.json();
    expect(manifest).toMatchObject({
      id: "/mobile-counter",
      start_url: "/mobile-counter",
      scope: "/mobile-counter",
      display: "standalone",
      lang: "th",
    });
    expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(["192x192", "512x512"]);
    for (const icon of manifest.icons) expect(mobileCounterDeploymentAction(icon.src, "GET")).toBe("allow");
    for (const path of ["/manifest.webmanifest", "/sw.js", "/mobile/stock", "/preview/pos", "/api/pos/sales"]) {
      expect(mobileCounterDeploymentAction(path, "GET")).toBe("deny");
    }
  });
});
