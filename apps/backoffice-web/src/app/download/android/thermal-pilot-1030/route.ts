import { NextResponse } from "next/server";
import { ANDROID_UPDATE_SIGNING_CERT_SHA256 } from "@/lib/android-runtime-release";

export const dynamic = "force-dynamic";

const tag = "android-runtime-modern-1.0.30-cutter-compat-qa1";
const assetName = "CpIPOS-Android-POS-1.0.30.apk";
const manifestName = "CpIPOS-Android-POS-1.0.30.manifest.json";
const assetBase = `https://github.com/sstdevelopaminno/CpIPOS/releases/download/${tag}/`;
const releaseUrl = `https://api.github.com/repos/sstdevelopaminno/CpIPOS/releases/tags/${tag}`;

type Asset = { name?: string; browser_download_url?: string; digest?: string; state?: string; size?: number };
type Release = { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Asset[] };

function unavailable() {
  return new NextResponse(
    '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CpIPOS Android Pilot 1.0.30</title><main style="font-family:Tahoma,Arial,sans-serif;padding:24px;max-width:720px;margin:auto"><h1>Signed APK 1.0.30 ยังไม่พร้อมดาวน์โหลด</h1><p>ยังไม่พบหรือไม่สามารถยืนยันไฟล์และ manifest ของเวอร์ชัน Pilot ได้ ไม่มีการเปลี่ยนช่องทางอัปเดตอัตโนมัติ</p><a href="/download">กลับหน้าดาวน์โหลด</a></main></html>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

export async function GET() {
  try {
    const options = { cache: "no-store" as const, signal: AbortSignal.timeout(8000), headers: { Accept: "application/vnd.github+json", "User-Agent": "CpIPOS-Thermal-Pilot-1030" } };
    const response = await fetch(releaseUrl, options);
    if (!response.ok) return unavailable();
    const release = await response.json() as Release;
    if (release.tag_name !== tag || release.draft !== false || release.prerelease !== true) return unavailable();
    const apk = release.assets?.find(a => a.name === assetName);
    const manifest = release.assets?.find(a => a.name === manifestName);
    if (!apk || !manifest || apk.browser_download_url !== assetBase + assetName ||
        manifest.browser_download_url !== assetBase + manifestName || apk.state !== "uploaded" ||
        manifest.state !== "uploaded" || (apk.size ?? 0) < 1000000) return unavailable();
    const m = await fetch(assetBase + manifestName, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!m.ok) return unavailable();
    const raw = await m.json();
    if (!raw || raw.version_name !== "1.0.30" || raw.version_code !== 39 ||
        raw.package_name !== "com.cpipos.pos" || raw.channel !== "modern" ||
        raw.asset_name !== assetName || raw.signing_cert_sha256 !== ANDROID_UPDATE_SIGNING_CERT_SHA256 ||
        typeof raw.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.sha256) ||
        apk.digest !== `sha256:${raw.sha256}`) return unavailable();
    const redirect = NextResponse.redirect(assetBase + assetName, 302);
    redirect.headers.set("Cache-Control", "no-store");
    redirect.headers.set("X-CpIPOS-Android-Version", "1.0.30");
    redirect.headers.set("X-CpIPOS-Android-Version-Code", "39");
    redirect.headers.set("X-CpIPOS-Android-Channel", "controlled-pilot");
    return redirect;
  } catch {
    return unavailable();
  }
}
