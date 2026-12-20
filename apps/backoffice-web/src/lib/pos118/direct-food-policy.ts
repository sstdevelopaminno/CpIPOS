import "server-only";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118DirectScope } from "./direct-food-scope";

/** Policy is independent of printer availability. A DB read error is not
 * permission to fall back to legacy pricing or kitchen routing. */
export async function loadPos118DirectFoodPolicy(session: PosSessionRow): Promise<boolean> {
  if (!isPos118DirectScope(session)) return false;
  const result=await getSupabaseServiceClient().from("pos118_custom_food_policy").select("enabled")
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("device_id",session.device_id).maybeSingle();
  if (result.error) throw new Error("pos118_custom_policy_unavailable");
  return result.data?.enabled===true;
}
