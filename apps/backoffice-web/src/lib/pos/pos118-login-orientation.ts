import { parsePosOrientation, type PosOrientation } from "../hua-pos-orientation";

export const POS118_CUSTOM_UI_SCOPE_KEY = "cpipos:hua-orientation:v1:81c69db0-930a-4312-9319-80fcf61b4449:98845064-c288-42ad-bf7c-80185e40c90b:03af6b52-18e3-4a55-a480-8d10ba51d354";
export const POS118_LOGIN_ORIENTATION_MARKER = "cpipos:pos118-login-orientation:v1";

type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Set only from authenticated POS shell. This is a presentation hint, not authorization. */
export function rememberPos118LoginScope(storage: PreferenceStorage, scopeKey: string | null) {
  try {
    if (scopeKey === POS118_CUSTOM_UI_SCOPE_KEY) storage.setItem(POS118_LOGIN_ORIENTATION_MARKER, scopeKey);
    else storage.removeItem(POS118_LOGIN_ORIENTATION_MARKER);
  } catch { /* login must still work without storage */ }
}
export function readPos118LoginOrientation(storage: Pick<Storage, "getItem">): PosOrientation | null {
  try {
    if (storage.getItem(POS118_LOGIN_ORIENTATION_MARKER) !== POS118_CUSTOM_UI_SCOPE_KEY) return null;
    return parsePosOrientation(storage.getItem(POS118_CUSTOM_UI_SCOPE_KEY));
  } catch { return null; }
}
