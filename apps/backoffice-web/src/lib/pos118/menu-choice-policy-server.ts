import "server-only";
import type { PosSessionScope } from "@/lib/pos-session-guard";
import { isPos118IngredientEditorEnabled } from "./ingredient-price-server";

// Dedicated flag stays off. Reuse the existing exact owner/manager, branch,
// device, inventory permission, CUSTOM, menu and feature check.
export async function isPos118MenuChoiceManagerEnabled(scope: PosSessionScope, selectedBranchId: string) {
  if (process.env.POS118_MENU_CHOICE_MANAGER_ENABLED !== "true") return false;
  return isPos118IngredientEditorEnabled(scope, selectedBranchId);
}
