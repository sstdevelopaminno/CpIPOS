/** Dedicated RW cart event: never also dispatch the legacy catalog event. */
export const RW_WINDOWS_SCAN_EVENT = "cpipos:rw-windows-scan-cart";
export const RW_LATE_SUFFIX_MS = 140;
// Allow a slow HID character (including a carton check digit) to arrive before idle submission.
// Explicit Enter/Tab terminators still submit immediately.
export const RW_SCAN_IDLE_MS = 350;
export const RW_MAX_WAITING_SCANS = 64;

/** A normal HID suffix arrives with the nonempty SKU. Only an idle-completed
 * burst can have a late suffix after the input has already been cleared. */
export function rwCheckoutReady(input:{busy:boolean;queued:number;pendingScan:boolean;lateSuffixUntil:number;now:number;failed:boolean}){
  return !input.busy && input.queued===0 && !input.pendingScan && !input.failed && input.now>=input.lateSuffixUntil;
}
