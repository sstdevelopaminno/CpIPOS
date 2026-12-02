/** Keyboard-only RW adapter. No payment/stock/business logic lives here. */
export type RwKeyboardStage = "sales" | "review" | "cash" | "transfer";
export type RwKeyboardAction =
  | { type: "checkout" | "cancel" | "cash" | "transfer" | "close" | "confirm" | "clear" | "delete" | "hold" | "held" | "member" | "discount" | "drawer" | "notice" }
  | { type: "digit"; value: string };
type Key = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "isComposing" | "repeat">;
export function rwWindowsKeyboardEnabled(input: {
  authorized: boolean; active: boolean; optical: boolean; reactMode: string | null; visible: boolean;
  platform: string; userAgent: string;
}): boolean {
  return input.authorized && input.active && !input.optical && input.reactMode === "general_sale" &&
    input.visible && (/^Win/i.test(input.platform) || /Windows NT/i.test(input.userAgent));
}
/** Physical codes also work on Thai keyboard layouts. Never treat modified
 * browser shortcuts, composition or NumLock-off navigation as cash digits. */
export function rwKeyboardAction(stage: RwKeyboardStage, event: Key): RwKeyboardAction | null {
  if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return null;
  if (event.key === "Escape" && stage !== "sales") return { type: "close" };
  if (event.key === "Enter" && !event.shiftKey) {
    return stage === "sales" ? { type: "checkout" } : (stage === "cash" || stage === "transfer") ? { type: "confirm" } : null;
  }
  const letter = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
  if (stage === "transfer" && event.key === "Shift") return { type: "notice" };
  if (stage === "sales" && !event.shiftKey) {
    if (letter === "f") return { type: "hold" };
    if (letter === "g") return { type: "held" };
    if (letter === "k") return { type: "member" };
    if (letter === "j") return { type: "discount" };
    if (letter === "h") return { type: "drawer" };
  }
  if (stage === "review" || stage === "cash") {
    if (!event.shiftKey && (letter === "i" || letter === "a")) return { type: "cancel" };
    if (stage === "review" && !event.shiftKey) {
      if (letter === "o" || letter === "s") return { type: "cash" };
      if (letter === "p" || letter === "d") return { type: "transfer" };
    }
  }
  if (stage !== "cash" || event.key.length !== 1) return null;
  // A physical digit takes precedence over punctuation produced by Thai layout.
  if (!event.shiftKey && /^(Digit|Numpad)[0-9]$/.test(event.code)) return { type: "digit", value: event.code.slice(-1) };
  if (event.code === "NumpadMultiply" || (event.code === "Digit8" && event.shiftKey) || (!event.code && event.key === "*")) return { type: "clear" };
  if (event.code === "NumpadSubtract" || (event.code === "Minus" && !event.shiftKey) ||
      (!event.code && event.key === "-")) return { type: "delete" };
  if (event.shiftKey) return null;
  if (event.code === "Period" || event.code === "NumpadDecimal") return { type: "digit", value: "." };
  if (/^[0-9.]$/.test(event.key)) return { type: "digit", value: event.key };
  return null;
}
