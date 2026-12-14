const stockKeys: Record<string, string> = { KeyW: "W", KeyE: "E", KeyR: "R", KeyT: "T" };

export function handleStockKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey ||
      event.metaKey || event.altKey || event.shiftKey) return;

  const escape = event.key === "Escape";
  const key = Object.prototype.hasOwnProperty.call(stockKeys, event.code) ? stockKeys[event.code] : undefined;
  if (!escape && !key) return;

  // Native dialogs own cancel, including busy/uncertain guards. Product edit owns Escape too.
  if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(".fixed.inset-0"))
    .filter(el => el.getClientRects().length && getComputedStyle(el).pointerEvents !== "none")
    .sort((a,b) => (Number(getComputedStyle(b).zIndex)||0) - (Number(getComputedStyle(a).zIndex)||0));
  const overlay = overlays[0];
  if (overlay || escape) {
    if (escape && overlay?.hasAttribute("data-rw-dismiss")) {
      event.preventDefault();
      overlay.click();
    }
    return;
  }

  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable ||
      target.closest('input, textarea, select, [role="textbox"], [role="combobox"], [contenteditable]'))) return;
  const action = document.querySelector<HTMLElement>(`[data-rw-key="${key}"]`);
  if (!action || !action.getClientRects().length ||
      action.closest(':disabled, [aria-disabled="true"], [inert], .pointer-events-none') ||
      getComputedStyle(action).visibility !== "visible") return;
  event.preventDefault();
  action.click();
}
