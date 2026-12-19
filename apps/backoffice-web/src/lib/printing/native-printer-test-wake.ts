type PilotTestResult = { native_print_wake?: boolean; job?: { status?: string } };
type LocalAndroidPrintWindow = Window & { CpiposPrint?: { notifyPrintQueued?: () => void } };

/** Wake only a server-authorized pending test. Do not submit or replay any print work. */
export function wakeQueuedPilotPrinterTest(result: PilotTestResult): void {
  if (result.native_print_wake !== true || result.job?.status !== "pending" || typeof window === "undefined") return;
  try {
    (window as LocalAndroidPrintWindow).CpiposPrint?.notifyPrintQueued?.();
  } catch {
    // Existing worker polling remains the fallback; never retry the print submission.
  }
}
