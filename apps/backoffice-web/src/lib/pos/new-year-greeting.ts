// Presentation only. Bangkok (UTC+07:00), January 1, 2027, no recurring anniversary.
export const NEW_YEAR_START = Date.parse("2027-01-01T00:00:00+07:00");
export const NEW_YEAR_END = Date.parse("2027-01-02T00:00:00+07:00");
export const NEW_YEAR_SEEN_KEY = "cpipos:seasonal-greeting:2027-01-01:seen";
export const NEW_YEAR_AUTO_HIDE_MS = 3000;

type LocalPreference = Pick<Storage, "getItem" | "setItem">;

export function isNewYearGreetingEligible(pathname: string, now: number): boolean {
  if (!Number.isFinite(now) || now < NEW_YEAR_START || now >= NEW_YEAR_END) return false;
  const base = "/preview/pos";
  if (pathname !== base && !pathname.startsWith(base + "/")) return false;
  // Never appear on a KDS, customer display, or companion display screen.
  return !["kitchen", "customer-display", "customer-display-v2"].some(
    (segment) => pathname === base + "/" + segment || pathname.startsWith(base + "/" + segment + "/")
  );
}

export function claimNewYearGreeting(storage: LocalPreference): boolean {
  try {
    if (storage.getItem(NEW_YEAR_SEEN_KEY) !== null) return false;
    // Persist before rendering: reloads, route changes, dismissal and auto-hide
    // must not trigger another greeting on this browser profile.
    storage.setItem(NEW_YEAR_SEEN_KEY, "1");
    return storage.getItem(NEW_YEAR_SEEN_KEY) === "1";
  } catch {
    // A restricted storage context cannot guarantee once-only. Skip the decoration.
    return false;
  }
}
