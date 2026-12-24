import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";
import { isPos118RestaurantBranch } from "./pos118-restaurant-presentation";
import { EMPTY_POS118_MENU_ORDER, filterPos118MenuOrder, POS118_MENU_ORDER_KEY } from "./pos118-menu-order";

const scope = POS118_CHOICE_SCOPE;
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : {};
function deviceQuery(db: ReturnType<typeof getSupabaseServiceClient>) {
  return db.from("branch_devices").select("metadata").eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id)
    .eq("id",scope.device_id).eq("device_code",scope.device_code).eq("status","active").eq("is_active",true).eq("is_locked",false);
}
export async function loadPos118MenuOrder(context: {tenant_id: string;branch_id: string}, products:{id:string;category:string}[]) {
  if (!isPos118RestaurantBranch(context)) return EMPTY_POS118_MENU_ORDER;
  const {data,error}=await deviceQuery(getSupabaseServiceClient()).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
  if (error || !data) return EMPTY_POS118_MENU_ORDER;
  return filterPos118MenuOrder(record(data.metadata)[POS118_MENU_ORDER_KEY],products);
}
export async function savePos118MenuOrder(value: unknown) {
  const db=getSupabaseServiceClient();
  const [device,catalog] = await Promise.all([
    deviceQuery(db).maybeSingle(),
    db.from("products").select("id,category").eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id).eq("is_active",true).limit(1000)
  ]);
  if(device.error || !device.data || catalog.error || !catalog.data) throw Error("pos118_menu_unavailable");
  const order=filterPos118MenuOrder(value,catalog.data);
  const before=device.data.metadata;
  const metadata=record(before);
  if (before!==null && (typeof before!=="object" || Array.isArray(before))) throw Error("pos118_menu_invalid_metadata");
  const previous=metadata[POS118_MENU_ORDER_KEY];
  if (JSON.stringify(filterPos118MenuOrder(previous,catalog.data))===JSON.stringify(order) && previous) return order;
  let q=db.from("branch_devices").update({metadata:{...metadata,[POS118_MENU_ORDER_KEY]:order}})
    .eq("tenant_id",scope.tenant_id).eq("branch_id",scope.branch_id).eq("id",scope.device_id)
    .eq("device_code",scope.device_code).eq("status","active").eq("is_active",true).eq("is_locked",false);
  q=before===null?q.is("metadata",null):q.eq("metadata",JSON.stringify(before));
  const result=await q.select("id").maybeSingle();
  if(result.error||!result.data) throw Error("pos118_menu_conflict");
  return order;
}
