import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";
import { parsePosOrientation, type PosOrientation } from "../hua-pos-orientation";

export const POS118_CUSTOM_UI_SCOPE_KEY = `cpipos:hua-orientation:v1:${POS118_CHOICE_SCOPE.tenant_id}:${POS118_CHOICE_SCOPE.branch_id}:${POS118_CHOICE_SCOPE.device_id}`;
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
