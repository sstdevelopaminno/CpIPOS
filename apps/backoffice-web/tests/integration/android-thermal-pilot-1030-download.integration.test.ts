import { describe, it, expect, vi, afterEach } from "vitest";
import { GET } from "@/app/download/android/thermal-pilot-1030/route";
import { ANDROID_MODERN_RELEASE, ANDROID_UPDATE_SIGNING_CERT_SHA256 } from "@/lib/android-runtime-release";

const tag = "android-runtime-modern-1.0.30-cutter-compat-qa1";
const base = `https://github.com/sstdevelopaminno/CpIPOS/releases/download/${tag}/`;
const sha = "a".repeat(64);
const apk = "CpIPOS-Android-POS-1.0.30.apk";
const manifest = "CpIPOS-Android-POS-1.0.30.manifest.json";
function release() { return { tag_name: tag, draft: false, prerelease: true, assets: [
  { name: apk, browser_download_url: base + apk, digest: "sha256:" + sha, state: "uploaded", size: 6600000 },
  { name: manifest, browser_download_url: base + manifest, state: "uploaded" }
] }; }
function payload() { return { version_name: "1.0.30", version_code: 39, package_name: "com.cpipos.pos", channel: "modern", asset_name: apk, signing_cert_sha256: ANDROID_UPDATE_SIGNING_CERT_SHA256, sha256: sha }; }
function mock(r: unknown, m: unknown) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(r)).mockResolvedValueOnce(Response.json(m)));
}
afterEach(() => vi.unstubAllGlobals());
describe("controlled 1.0.30 download", () => {
  it("redirects only to matching published signed pilot metadata", async () => {
    mock(release(), payload());
    const result = await GET();
    expect(result.status).toBe(302);
    expect(result.headers.get("location")).toBe(base + apk);
    expect(result.headers.get("X-CpIPOS-Android-Version-Code")).toBe("39");
  });
  it("does not offer a missing or wrong APK", async () => {
    mock({...release(), assets: []}, payload());
    expect((await GET()).status).toBe(503);
  });
  it("rejects incorrect certificate and digest", async () => {
    mock(release(), {...payload(), signing_cert_sha256: "wrong"});
    expect((await GET()).status).toBe(503);
    mock(release(), {...payload(), sha256: "b".repeat(64)});
    expect((await GET()).status).toBe(503);
  });
  it("keeps global updater version separate", () => {
    expect(ANDROID_MODERN_RELEASE.versionCode).toBe(34);
  });
});
