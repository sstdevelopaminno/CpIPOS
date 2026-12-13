import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "../..");
const src = (relative: string) => readFileSync(resolve(root, relative), "utf8");

const modernWorkflow = src(".github/workflows/build-android-modern-runtime.yml");
const mdmWorkflow = src(".github/workflows/validate-mdm-android-1023.yml");
const manifest = src("apps/pos-android/app/src/main/AndroidManifest.xml");
const transport = src("apps/pos-android/app/src/main/java/com/cpipos/pos/NativePrintTransport.kt");
const printAgent = src("apps/pos-android/app/src/main/java/com/cpipos/pos/PosPrintAgent.kt");
const mdmAgent = src("apps/pos-android/app/src/main/java/com/cpipos/pos/FullMdmAgent.kt");
const runtimeRelease = src("apps/backoffice-web/src/lib/android-runtime-release.ts");
const latestRoute = src("apps/backoffice-web/src/app/download/android/latest/route.ts");

describe("Android Modern print stability release and native print contract", () => {
  it("uses one final Modern release identity with an upgradeable versionCode", () => {
    expect(modernWorkflow).toContain("ANDROID_RUNTIME_VERSION: 1.0.25");
    expect(modernWorkflow).toContain('ANDROID_RUNTIME_VERSION_CODE: "34"');
    expect(modernWorkflow).toContain("ANDROID_RUNTIME_RELEASE_TAG: android-runtime-modern-1.0.25-print-health-auto-update");
    expect(runtimeRelease).toContain('versionName: "1.0.25"');
    expect(runtimeRelease).toContain("versionCode: 34");
    expect(runtimeRelease).toContain('releaseTag: "android-runtime-modern-1.0.25-print-health-auto-update"');
    expect(latestRoute).toContain("ANDROID_MODERN_RELEASE.releaseTag");
    expect(latestRoute).not.toContain('const expectedVersion = "1.0.23"');
  });

  it("requires production signing and rejects a debuggable final APK", () => {
    expect(modernWorkflow).toContain("ANDROID_SIGNING_CERT_SHA256");
    expect(modernWorkflow).toContain("apksignerPath");
    expect(modernWorkflow).toContain("certificate mismatch");
    expect(modernWorkflow).toContain('grep -q "^application-debuggable"');
    expect(modernWorkflow).toContain("Release APK must not be debuggable");
  });

  it("keeps all three supported ESC/POS transports and durable queue acknowledgements", () => {
    expect(transport).toContain('connectionType == "NETWORK_ESC_POS"');
    expect(transport).toContain('connectionType == "LOCAL_BRIDGE"');
    expect(transport).toContain('connectionType == "BLUETOOTH_BRIDGE"');
    expect(transport).toContain("usb_printer_ambiguous");
    expect(transport).toContain('NativePrintException("usb_printer_not_found", false');
    expect(transport).not.toContain('NativePrintException("usb_printer_not_found", true');
    expect(transport).toContain("bluetooth_printer_not_paired");
    expect(printAgent).toContain("/api/print-agent/v1/jobs/claim");
    expect(printAgent).toContain("/ack");
    expect(printAgent).toContain("/fail");
    expect(printAgent).toContain("IDLE_BACKOFF_SECONDS = longArrayOf(1L, 3L, 8L, 15L, 30L)");
    expect(printAgent).toContain("WAKE_RETRY_DELAY_MS = 350L");
  });

  it("ships the current Full MDM uninstall executor in the same final APK", () => {
    expect(manifest).toContain("android.permission.REQUEST_DELETE_PACKAGES");
    expect(manifest).toContain('android:name=".MdmUninstallResultReceiver"');
    expect(manifest).toContain('android:exported="false"');
    expect(mdmAgent).toContain('capabilities.put("app_uninstall")');
    expect(mdmAgent).toContain("packageInstaller.uninstall");
    expect(mdmWorkflow).toContain("MdmUninstallResultReceiver");
    expect(mdmWorkflow).toContain('ANDROID_RUNTIME_VERSION_CODE: "32"');
  });
});

it("bounds the supervised 1.0.31 pilot to one leased print job",()=>{expect(printAgent).toContain('val framedPilot = BuildConfig.VERSION_NAME == "1.0.31"');expect(printAgent).toContain('.put("limit", if (framedPilot) 1 else 3)');expect(printAgent).toContain('.put("lease_seconds", if (framedPilot) 90 else 60)');const pilot=src(".github/workflows/build-android-tablet-1031-framed-thermal-qa.yml");expect(pilot).toContain('ANDROID_RUNTIME_VERSION_CODE: "40"');expect(pilot).toContain('android-runtime-modern-1.0.31-framed-thermal-qa1');expect(pilot).toContain('--prerelease');expect(pilot).toContain("APK certificate mismatch");expect(pilot).toContain("Signed code ${ANDROID_RUNTIME_VERSION_CODE} upgrade from code 39.");});

it("keeps legacy raster generation and pilot frame validation isolated by build version",()=>{expect(transport).toContain('(BuildConfig.VERSION_NAME == "1.0.31" || BuildConfig.VERSION_NAME == "1.0.32" || BuildConfig.VERSION_NAME == "1.0.33") && compatibility');expect(transport).toContain('buildPayload(job, compatibility, framed, finishingPilot)');expect(transport).toContain('else cutSuffix(profile)');const thermal=src('apps/pos-android/app/src/main/java/com/cpipos/pos/ThermalCompatibility.kt');expect(thermal).toContain('framedPilot: Boolean = false');expect(thermal).toContain('LEGACY_STRIP_ROWS = 32');expect(thermal).toContain('PILOT_STRIP_ROWS = 8');});

it("keeps 1.0.32 GLPrinter finishing scoped and requires a signed pilot artifact",()=>{const thermal=src("apps/pos-android/app/src/main/java/com/cpipos/pos/ThermalCompatibility.kt");expect(thermal).toContain('(version == "1.0.32" || version == "1.0.33") && bluetoothName.equals("GLPrinter", ignoreCase = true)');expect(transport).toContain('if (finishingPilot) ThermalCompatibility.writeSeparateFinishingRaster');expect(thermal).toContain('byteArrayOf(0x1B, 0x4A, 160.toByte())');expect(printAgent).toContain('BuildConfig.VERSION_NAME == "1.0.31" || BuildConfig.VERSION_NAME == "1.0.32"');const build=src(".github/workflows/build-android-tablet-1032-glprinter-qa.yml");expect(build).toContain('ANDROID_RUNTIME_VERSION_CODE: "41"');expect(build).toContain('ANDROID_RUNTIME_VERSION: 1.0.32');expect(build).toContain('APK certificate mismatch');expect(build).not.toContain('gh release create');});
