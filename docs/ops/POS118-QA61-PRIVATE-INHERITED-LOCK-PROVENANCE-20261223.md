# POS-118 private QA61 inherited source lock reconciliation (2026-12-23)

**Private debug-only draft. No production or public release authority.**

QA61 exact candidate `14853a34634040543724ca4a18e9c4a1e3ed2d61` inherited four source locks that were already stale in its exact parent QA60 (`ddc10351befd607423ea0084cb7e7fbbe16ec6f5`). Build 51325846371 stopped at the complete existing print-critical lock test, before compiling. The four reported actual blobs were independently fetched at the QA61 candidate, QA60 parent and prior private QA58 checkpoint `ee54382be4321b2a2ef0fa06ff24351eb07ab091`; each matches byte-for-byte in all three. No runtime source, workflow, guard, original baseline SHA, production checkpoint, unrelated pin, signing key, database, printer configuration or release feed changes are made here.

## Prior verified private checkpoint

- [QA58 PR #804](https://github.com/sstdevelopaminno/CpIPOS/pull/804) exact `ee54382be4321b2a2ef0fa06ff24351eb07ab091`: Code Review and Security Review completed with no findings; [workflow 50589445291](https://github.com/sstdevelopaminno/CpIPOS/actions/runs/50589445291) passed Android unit tests, signed private build, certificate/artifact verification and private artifact upload.
- QA58 is provenance for the exact inherited bytes and prior private test artifact, not blanket independent review of all earlier ancestor diffs and not physical certification for QA61.
- Earlier evidence: [#755](https://github.com/sstdevelopaminno/CpIPOS/pull/755) exact 72887e2d already contains the same PosMdmAgent blob (session-bound bootstrap); [#767](https://github.com/sstdevelopaminno/CpIPOS/pull/767) exact ad4a27e7 already contains the same printer-settings-auth and PosMdmAgent blobs. [#796](https://github.com/sstdevelopaminno/CpIPOS/pull/796) exact dab08e60 contains the same MainActivity blob; [#798](https://github.com/sstdevelopaminno/CpIPOS/pull/798) exact dcddba9d contains the same final four blobs, including ThermalCompatibility. [#777](https://github.com/sstdevelopaminno/CpIPOS/pull/777) already recorded inherited lock drift and supplies the old ThermalCompatibility pin.
- Production main remains separate: this reconciliation MUST NOT be merged into main or used to authorize a web deploy.

## Exact four inherited source entries (no source edit)

| File | Prior pin | Verified QA58/60/61 inherited blob |
|---|---|---|
| `apps/backoffice-web/src/lib/printing/printer-settings-auth.ts` | `c091868b9fc8a3b4fe5599667c40e1a1cf65a68d` | `4e61d35d39a4c3c34fc5c96d72c628c6ca4c0df8` |
| `apps/pos-android/app/src/main/java/com/cpipos/pos/MainActivity.kt` | `620e19c6aa260ebbbc856a8942778e0fe43526a9` | `fa0428fcface3d301575b34001fb4dc214c53f8a` |
| `apps/pos-android/app/src/main/java/com/cpipos/pos/PosMdmAgent.kt` | `848e97bf139355fa94a91961b2f4aec736e98826` | `068848ea77a00eae7f7e2a9ddcb1f55986ab481b` |
| `apps/pos-android/app/src/main/java/com/cpipos/pos/ThermalCompatibility.kt` | `ed042c9b5fed4f88ed50a1d6770fe25f7bc1fcb5` | `4791380351f46ba198b0b7baa3b5fe899c31c55a` |

Reason: preserve the existing private pilot's exact bootstrap/session, orientation/local test controls, receipt raster and calibrated cut compatibility while verifying the QA61 source lock; reverting any of these inherited runtime files instead could invalidate previously exercised private behavior. The server settings file is inherited source in the private branch, not a live server deploy. This proposal is restricted to the private print-critical manifest and this audit record, not a shared or Production manifest refresh.

## Required acceptance for this proposal

- Independent reviewers must inspect the four inherited blob sources/diffs, their narrowing scope and prior private QA58 evidence, not treat a passing hash check as authorization.
- Complete print-critical gate and QA61 Android compile/unit tests on the exact new head. Debug-only; no signing/release change.
- #834 server-owned verified unpaid notice remains unmounted. No enabling flag, APK signing/install or production activation before verified server integration, independent review, authenticated server-side QR/account provenance, dedupe, and exact 49:AE readiness.
- Operator confirmed PHOMARK JHP-A1, blade present, self-test does not cut. Verify manufacturer utility/device hardware cutter and explicit dialect calibration; no random cutter commands or firmware flash. Physical receipt, transfer notice, drawer and scan/QR UAT on POS-118 only required before release.
- Rollback for this private source-lock proposal: do not merge or publish; retain original QA60/QA61 checkpoint and existing POS-118 production configuration. Preserve original production checkpoint.
