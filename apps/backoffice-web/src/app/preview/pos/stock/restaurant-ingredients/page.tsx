import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentLanguage } from "@/lib/i18n";
import { requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { isPosManagementMenuAllowed } from "@/lib/server/pos-menu-policy-service";
import { isCustomRestaurantBranchAuthorized } from "@/lib/server/custom-restaurant-access";
import { RestaurantIngredientSettings } from "@/components/pos/features/restaurant-ingredient-settings";

export default async function RestaurantIngredientsPage() {
  const scope = await requirePosSession();
  const { tenant_id: tenantId, branch_id: branchId, role } = scope.session;
  requirePermission(scope, "inventory:view");
  if (role !== "owner" && role !== "manager") notFound();
  if (!await isPosManagementMenuAllowed(tenantId, "more.stock") ||
      !await isCustomRestaurantBranchAuthorized(tenantId, branchId)) notFound();
  const th = await getCurrentLanguage() === "th";
  return <main className="mx-auto max-w-5xl space-y-4 p-4">
    <Link className="inline-flex min-h-10 items-center rounded-lg border px-4 font-semibold" href="/preview/pos/stock">{th ? "กลับจัดการสินค้า" : "Back to products"}</Link>
    <h1 className="text-xl font-bold">{th ? "ตั้งค่าตัวเลือกวัตถุดิบ" : "Ingredient choices"}</h1>
    <p className="text-sm text-slate-600">{th ? "ราคาเส้นแรกจะรวมในราคาเมนู กำหนดราคาเพิ่มสำหรับส่วนถัดไป แยกจากต้นทุนวัตถุดิบของสาขานี้" : "The first portion is included in the menu price. Configure the additional portion price separately from stock cost for this branch."}</p>
    <RestaurantIngredientSettings key={branchId} th={th} branchId={branchId} />
  </main>;
}
