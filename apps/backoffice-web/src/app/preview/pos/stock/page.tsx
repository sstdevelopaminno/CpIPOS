import {delegatedCatalogBranches,delegatedCatalogTargetFeatureEnabled,isSuphalakCatalogManager} from "@/lib/retail-wholesale/catalog-branch-scope";
import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { requirePosSession } from "@/lib/pos-session-guard";
import { isPos118IngredientEditorEnabled } from "@/lib/pos118/ingredient-price-server";
import { isPos118MenuChoiceManagerEnabled } from "@/lib/pos118/menu-choice-policy-server";
import { AddProductPopupButton } from "@/components/pos-preview/add-product-popup-button";
import { isSuphalakCounterScope } from "@/lib/retail-wholesale/suphalak-counter-scope";
import { normalizeVerifiedRwStockQuantity } from "@/lib/retail-wholesale/stock-advanced-filters";
import { isSuphalakCatalogSearchScope } from "@/lib/retail-wholesale/suphalak-catalog-search";
import { isSuphalakBranch002PhotoScope } from "@/lib/retail-wholesale/suphalak-product-photo-scope";
import { RwProductPopup } from "@/components/pos-preview/rw-product-popup";
import { RwBulkCatalogEntry } from "@/components/pos-preview/rw-bulk-catalog-entry";
import { MobileStock } from "@/components/pos-preview/mobile-stock";
import { RwBranchStockAdjustment } from "@/components/pos-preview/rw-branch-stock-adjustment";
import { mobileCountScopeAllowed } from "@/lib/retail-wholesale/mobile-count-policy";
import { RwWarehouseLockedWorkspace } from "@/components/pos-preview/rw-warehouse-locked-workspace";
import type { BranchRole } from "@pos/shared-types";
import { PosBackButton } from "@/components/pos-preview/pos-back-button";
import { StockBranchSelector } from "@/components/pos-preview/stock-branch-selector";
import { StockProductsTable } from "@/components/pos-preview/stock-products-table";
import { cookies } from "next/headers";
import { DEFAULT_DELIVERY_CHANNEL_CONFIGS } from "@/lib/delivery-pricing";
import { getCurrentLanguage, t } from "@/lib/i18n";
import { requirePosPagePermission } from "@/lib/pos-page-guard";
import { mergeCategoryCountItems } from "@/lib/pos/category-normalization";
import { getProductSpecialPrice, isProductRecommended } from "@/lib/pos/product-metadata";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { redirect } from "next/navigation";
import Link from "next/link";
import { RwMobileCountQrDialog } from "@/components/pos-preview/rw-mobile-count-qr-dialog";
import QRCode from "qrcode";
import { RwWarehouseWorkspace } from "@/components/pos-preview/rw-warehouse-workspace";

import { RwWarehouseLiveWorkspace } from "@/components/pos-preview/rw-warehouse-live-workspace";
import { rwLiveReadinessAllowed } from "@/lib/retail-wholesale/live-readiness-policy";
import { rwBranchStockEnvironmentAllowed, rwBranchStockReleaseAllowed } from "@/lib/retail-wholesale/branch-stock-adjustment";
import { RwProcurementWorkspace } from "@/components/pos-preview/rw-procurement-workspace";
import { RwApWorkspace } from "@/components/pos-preview/rw-ap-workspace";
import { rwWarehouseUatAllowed } from "@/lib/retail-wholesale/warehouse-uat-policy";
import { collectPagedShiftRows, collectShiftRowsForIds } from "@/lib/pos-shift-query-pagination";
import { loadProductMediaMap } from "@/lib/product-media";
import { estimateRetailStockCost, explicitRetailPrice } from "@/lib/retail-wholesale/stock-display";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { isStockWebAppTenantEnabled } from "@/lib/server/stock-web-app-entitlement";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";

const ARCHIVED_INGREDIENT_PREFIX = "__archived__:";
const FALLBACK_INGREDIENT_PREFIX = "STOCK:";
const POS_ALLOW_NEGATIVE_STOCK_COOKIE = "pos_allow_negative_stock";

type ProductRow = {
  sell_unit?: string | null;
  id: string;
  sku: string | null;
  name: string;
  category: string | null;
  price: number;
  is_active: boolean;
  updated_at: string;
  created_at?: string;
  stock_deduction_mode?: "unit_only" | "recipe_deduction" | null;
  metadata?: Record<string, unknown> | null;
  is_recommended?: boolean;
  special_price?: number | null;
  delivery_price_preview?: number;
  stock_on_hand_units?: number | null;
  stock_on_hand_note?: string;
  has_ingredient_recipe?: boolean;
  rw_cost?: number | null;
  rw_reference_cost?: number | null;
  rw_online_price?: number | null;
  rw_wholesale_price?: number | null;
  rw_thumbnail?: string | null;
};

type DeliveryPriceRow = {
  product_id: string;
  channel: string;
  app_price: number;
};

type DeliveryRateForForm = {
  channel: "line_man" | "grab" | "shopee";
  channelLabel: string;
  commissionRatePct: number;
  commissionVatRatePct: number;
};

type RecipeStockRow = {
  product_id: string;
  quantity_per_item: number;
  applies_when_takeaway_only?: boolean;
  ingredients:
    | {
        id?: string | null;
        name?: string | null;
        base_unit?: string | null;
        quantity_on_hand: number | null;
        avg_unit_cost?: number | null;
      }
    | Array<{
        id?: string | null;
        name?: string | null;
        base_unit?: string | null;
        quantity_on_hand: number | null;
        avg_unit_cost?: number | null;
      }>
    | null;
};

type PostgrestErrorLike = {
  code?: string | null;
  message?: string | null;
};

type BranchOption = {
  id: string;
  name: string;
  code: string | null;
};

function getPreferredDeliveryPrice(priceMap: Map<string, Map<string, number>>, productId: string, fallback: number) {
  const channels = ["line_man", "grab", "shopee"];
  const prices = priceMap.get(productId);
  if (!prices) return fallback;
  for (const channel of channels) {
    const next = prices.get(channel);
    if (Number.isFinite(next)) return Number(next);
  }
  return fallback;
}

function isMissingTableError(error: PostgrestErrorLike | null | undefined): boolean {
  if (!error) return false;
  return String(error.code ?? "") === "PGRST205" || String(error.message ?? "").toLowerCase().includes("could not find the table");
}

function isMissingColumnError(error: PostgrestErrorLike | null | undefined, column: string): boolean {
  if (!error) return false;
  const code = String(error.code ?? "");
  const text = String(error.message ?? "").toLowerCase();
  return code === "42703" || text.includes(`column "${column}"`) || text.includes(`.${column}`) || text.includes("does not exist");
}

function readBoolCookie(value: string | undefined): boolean | null {
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  return null;
}

function envFallbackAllowNegativeStock() {
  return process.env.POS_ALLOW_NEGATIVE_STOCK === "1" || process.env.POS_ALLOW_NEGATIVE_STOCK?.toLowerCase() === "true";
}


// A delegated target is a catalog-only view. Do not reuse the ordinary stock,
// recipe, commission or inventory-settings loader, even for a tenant owner.
type DelegatedCatalogSource = Pick<ProductRow, "id"|"sku"|"name"|"category"|"price"|"is_active"|"updated_at"|"sell_unit"|"stock_deduction_mode"> & {
  recommended_raw: unknown;
  is_recommended_raw: unknown;
  special_raw: unknown;
  online_raw: unknown;
  wholesale_raw: unknown;
  reference_raw: unknown;
};
type DelegatedMapping = { product_id: string; ingredient_id: string; quantity_per_item: number; applies_when_takeaway_only: boolean };
type DelegatedPrivateStock = { id: string; quantity_on_hand: number | null; avg_unit_cost: number | null };

async function loadDelegatedCatalog(supabase: ReturnType<typeof getSupabaseServiceClient>, tenantId: string, branchId: string, stockEnabled: boolean, th: boolean) {
  const products = await collectPagedShiftRows<DelegatedCatalogSource>((from,to)=>supabase.from("products")
    .select<string,DelegatedCatalogSource>("id,sku,name,category,price,is_active,updated_at,sell_unit,stock_deduction_mode,recommended_raw:metadata->recommended,is_recommended_raw:metadata->is_recommended,special_raw:metadata->special_price,online_raw:metadata->rw_online_price,wholesale_raw:metadata->rw_wholesale_price,reference_raw:metadata->rw_reference_unit_cost")
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("is_active",true).is("deleted_at",null)
    .order("updated_at",{ascending:false}).order("id",{ascending:true}).range(from,to));
  const categories = await collectPagedShiftRows<{name:string}>((from,to)=>supabase.from("product_categories")
    .select("name").eq("tenant_id",tenantId).eq("branch_id",branchId).order("name").range(from,to));
  if(products.error||categories.error) throw new Error("Delegated catalog lookup failed.");
  const rows=products.data??[];
  const privateStock = new Map<string,{quantity:number; cost:number|null}>();
  if(stockEnabled&&rows.length){
    const mappings=await collectShiftRowsForIds<DelegatedMapping>(rows.filter(p=>p.stock_deduction_mode==="recipe_deduction").map(p=>p.id),
      (batch,from,to)=>supabase.from("recipes").select("product_id,ingredient_id,quantity_per_item,applies_when_takeaway_only")
      .eq("tenant_id",tenantId).eq("branch_id",branchId).in("product_id",batch).order("id").range(from,to));
    if(mappings.error) throw new Error("Delegated stock mapping lookup failed.");
    const groups=new Map<string,DelegatedMapping[]>();
    for(const r of mappings.data??[])groups.set(r.product_id,[...(groups.get(r.product_id)??[]),r]);
    const candidates=Array.from(groups.entries()).flatMap(([productId,group])=>group.length===1&&Number(group[0].quantity_per_item)===1&&group[0].applies_when_takeaway_only===false?[{productId,ingredientId:group[0].ingredient_id}]:[]);
    const ids=Array.from(new Set(candidates.map(c=>c.ingredientId)));
    const uses=await collectShiftRowsForIds<{ingredient_id:string}>(ids,(batch,from,to)=>supabase.from("recipes").select("ingredient_id")
      .eq("tenant_id",tenantId).eq("branch_id",branchId).in("ingredient_id",batch).order("id").range(from,to));
    if(uses.error) throw new Error("Delegated private stock verification failed.");
    const usage=new Map<string,number>();
    for(const r of uses.data??[])usage.set(r.ingredient_id,(usage.get(r.ingredient_id)??0)+1);
    const inventory=await collectShiftRowsForIds<DelegatedPrivateStock>(ids.filter(id=>usage.get(id)===1),
      (batch,from,to)=>supabase.from("ingredients").select("id,quantity_on_hand,avg_unit_cost")
        .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("base_unit","piece").like("name","STOCK:%")
        .in("id",batch).order("id").range(from,to));
    if(inventory.error) throw new Error("Delegated private stock lookup failed.");
    const byIngredient=new Map((inventory.data??[]).map(i=>[i.id,i]));
    for(const c of candidates){
      const i=byIngredient.get(c.ingredientId);
      if(!i||usage.get(c.ingredientId)!==1)continue;
      const quantity=normalizeVerifiedRwStockQuantity(i.quantity_on_hand,false);
      if(quantity!==null)privateStock.set(c.productId,{quantity,cost:estimateRetailStockCost([{quantity:1,cost:i.avg_unit_cost}])});
    }
  }
  const thumbnails=new Map<string,string>();
  try {
    for(let offset=0;offset<rows.length;offset+=200){
      const assets=await loadProductMediaMap({tenantId,branchId,productIds:rows.slice(offset,offset+200).map(p=>p.id)});
      for(const [id,asset] of assets)thumbnails.set(id,asset.thumbnail_url);
    }
  }catch {
    // Catalog thumbnails are optional; never block product work.
  }
  // Explicit DTO: never serialize raw product metadata, recipe rows, ingredient IDs,
  // delivery commission settings or negative-stock configuration to a delegated client.
  const result: ProductRow[]=rows.map(p=>({
    id:p.id,sku:p.sku,name:p.name,category:p.category,price:Number(p.price),is_active:p.is_active,
    updated_at:p.updated_at,sell_unit:p.sell_unit,
    is_recommended:p.is_recommended_raw===true||p.recommended_raw===true,
    special_price:explicitRetailPrice(p.special_raw),rw_online_price:explicitRetailPrice(p.online_raw),
    rw_wholesale_price:explicitRetailPrice(p.wholesale_raw),rw_reference_cost:explicitRetailPrice(p.reference_raw),
    rw_cost:privateStock.get(p.id)?.cost??null,stock_on_hand_units:privateStock.get(p.id)?.quantity??null,rw_thumbnail:thumbnails.get(p.id)??null
  }));
  return {products:result,categories:mergeCategoryCountItems([
    ...result.map(p=>({name:p.category??"",productCount:1})),
    ...(categories.data??[]).map(c=>({name:c.name,productCount:0}))
  ],th?"th":"en")};
}

export default async function PosStockPage({
  searchParams
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const posMenuScope = await requirePosSession();
  await assertPosMenuPageAllowed(posMenuScope.session.tenant_id, "/preview/pos/stock");
  const scope = await requirePosPagePermission("inventory:view");
  // Isolated Recycling catalogue; never replace the ordinary/Optical stock page.
  if (await isAuthorizedRecyclingTenant(scope.session.tenant_id)) redirect("/preview/pos/recycling/stock");
  // Optical-only/retail-only CUSTOM gets its own read-only catalogue instead
  // of restaurant ingredient popups; food, fixed plans and ambiguous grants
  // retain their existing stock workflow unchanged.
  const customStockMode = await getCustomPosStockUiMode(scope.session.tenant_id);
  if(customStockMode==="optical"||customStockMode==="retail") {
    redirect("/preview/pos/stock/custom");
  }
  const retailWholesale = customStockMode === "retail_wholesale";
  const rwAtomicUat=retailWholesale && rwWarehouseUatAllowed(scope.session.tenant_id,{
    VERCEL_ENV:process.env.VERCEL_ENV,
    RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,
    RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,
    RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,
    NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,
    RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF
  });
  const lang = await getCurrentLanguage();
  const th = lang === "th";
  const initialParams=(await searchParams)??{};
  const mobileCount=initialParams.view==="mobile-count";
  const mobileEnabled=process.env.RW_MOBILE_COUNT_ENABLED==="true" && retailWholesale && await isStockWebAppTenantEnabled(scope.session.tenant_id);
  if(mobileCount&&!mobileCountScopeAllowed({requestedBranch:initialParams.branch_id,sessionBranch:scope.session.branch_id,role:scope.session.role,mode:customStockMode,enabled:mobileEnabled})){
    return <main className="mx-auto max-w-lg space-y-3 p-4"><h2 className="text-lg font-bold">{th?"ไม่มีสิทธิ์ตรวจนับสาขานี้":"Branch count access denied"}</h2><Link href="/preview/pos/more">{th?"กลับเมนู":"Back to menu"}</Link></main>;
  }

  let totalProducts = 0;
  let lowStockCount = 0;
  let productsForTable: ProductRow[] = [];
  let deliveryRatesForAddProduct: DeliveryRateForForm[] = [];
  let categoryList: Array<{ name: string; productCount: number }> = [];
  let ingredientList: Array<{ id: string; name: string; baseUnit: string; quantityOnHand: number; reorderLevel: number }> = [];
  let unitStockList: Array<{ productId: string; sku: string; name: string; category: string; stockOnHand: number }> = [];
  let allowNegativeStock = false;
  let inventorySettingsReady = true;
  let inventorySettingsMessage = "";
  let canManageCatalog = false;
  let branchOptions: BranchOption[] = [];
  let selectedBranchId = "";
  let selectedBranchName = "";
  let branchScopeWarning = "";
  let rwDataWarning = "";
  let warehouseView = false;
  let bulkView = false;
  let canSelectBranch = false;
  let rwCatalogEnabled = false;
  let delegatedCatalogAccess = false;
  let rwUnitOptions: string[] | null = null;
  let rwBranchStockEnabled = false;

  try {
    const resolvedSearchParams = initialParams;
    warehouseView = retailWholesale && !mobileCount && resolvedSearchParams.stock_scope === "warehouse";
    bulkView = retailWholesale && !warehouseView && resolvedSearchParams.view === "bulk-add";
    const cookieStore = await cookies();
    const cookieFallback = readBoolCookie(cookieStore.get(POS_ALLOW_NEGATIVE_STOCK_COOKIE)?.value);
    const fallbackAllowNegativeStock = cookieFallback ?? envFallbackAllowNegativeStock();
    const auth = {
      userId: scope.session.user_id,
      tenantId: scope.session.tenant_id,
      branchId: scope.session.branch_id,
      branchRole: scope.session.role as BranchRole
    };
    const supabase = getSupabaseServiceClient();
    canManageCatalog = auth.branchRole === "owner" || auth.branchRole === "manager";
    canSelectBranch = canManageCatalog;

    const rawRequestedBranchId = resolvedSearchParams.branch_id;
    const requestedBranchId = Array.isArray(rawRequestedBranchId)
      ? rawRequestedBranchId[0]?.trim() || null
      : typeof rawRequestedBranchId === "string"
        ? rawRequestedBranchId.trim()
        : null;

    const [{ data: branchRows, error: branchError }, { data: membershipRows, error: membershipError }] = await Promise.all([
      supabase
        .from("branches")
        .select("id,name,code,is_active")
        .eq("tenant_id", auth.tenantId!)
        .eq("is_active", true)
        .order("name", { ascending: true }),
      supabase
        .from("user_branch_roles")
        .select("branch_id,role")
        .eq("tenant_id", auth.tenantId!)
        .eq("user_id", auth.userId)
    ]);

    if (branchError || membershipError) {
      throw new Error("Failed to load branch options.");
    }

    const delegatedIds = new Set(retailWholesale&&!warehouseView&&!mobileCount&&initialParams.view!=="phone-stock"&&canManageCatalog?await delegatedCatalogBranches(auth):[]);
    const allowedBranchIds = new Set(
      (membershipRows ?? [])
        .map((row) => String((row as { branch_id?: string | null }).branch_id ?? ""))
        .filter((value) => value.length > 0)
    );

    const allBranches = ((branchRows ?? []) as Array<{ id: string; name: string | null; code: string | null }>)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name ?? row.code ?? row.id),
        code: row.code ? String(row.code) : null
      }))
      .filter((row) => allowedBranchIds.has(row.id)||delegatedIds.has(row.id));

    branchOptions = allBranches.length > 0 ? allBranches : [{ id: auth.branchId!, name: auth.branchId!, code: null }];
    const fallbackBranchId = branchOptions.some((item) => item.id === auth.branchId!) ? auth.branchId! : branchOptions[0].id;
    selectedBranchId =
      canManageCatalog && requestedBranchId && branchOptions.some((item) => item.id === requestedBranchId)
        ? requestedBranchId
        : fallbackBranchId;
    selectedBranchName = branchOptions.find((item) => item.id === selectedBranchId)?.name ?? selectedBranchId;
    if (retailWholesale && selectedBranchId !== auth.branchId) {
      canManageCatalog = canManageCatalog && (delegatedIds.has(selectedBranchId)||(membershipRows ?? []).some(row => row.branch_id === selectedBranchId && (row.role === "owner" || row.role === "manager")));
    }

    if (requestedBranchId && requestedBranchId !== selectedBranchId) {
      branchScopeWarning = th
        ? "ไม่สามารถเลือกสาขานี้ได้ เนื่องจากสิทธิ์ไม่ครอบคลุม"
        : "Requested branch is not available for your role.";
    }

    delegatedCatalogAccess=selectedBranchId!==auth.branchId&&delegatedIds.has(selectedBranchId);
    const catalogTargetAuthorized=selectedBranchId===auth.branchId||delegatedCatalogAccess;
    // Target is already constrained to an active, same-tenant delegated or member branch.
    // Check its own stock feature even if a direct membership also exists.
    const crossBranchCatalog=retailWholesale&&!warehouseView&&!mobileCount&&initialParams.view!=="phone-stock"&&selectedBranchId!==auth.branchId&&isSuphalakCatalogManager(auth);
    const delegatedCatalogFeatureAllowed=!crossBranchCatalog||await delegatedCatalogTargetFeatureEnabled(auth,selectedBranchId);
    if (retailWholesale && canManageCatalog && catalogTargetAuthorized && delegatedCatalogFeatureAllowed && (!requestedBranchId||requestedBranchId===selectedBranchId) && process.env.RW_CATALOG_ENABLED==="true") {
      const release=await supabase.from("rw_live_branch_release").select("stage,catalog_enabled").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId).maybeSingle();
      rwCatalogEnabled=!release.error&&release.data?.stage==="readiness"&&release.data.catalog_enabled===true;
      if(rwCatalogEnabled&&rwBranchStockEnvironmentAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED,RW_CATALOG_ENABLED:process.env.RW_CATALOG_ENABLED,RW_LIVE_BRANCH_STOCK_ENABLED:process.env.RW_LIVE_BRANCH_STOCK_ENABLED,RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED,RATE_LIMIT_BACKEND:process.env.RATE_LIMIT_BACKEND,rateLimitConfigured:!!(process.env.UPSTASH_REDIS_REST_URL?.trim()&&process.env.UPSTASH_REDIS_REST_TOKEN?.trim())})){
        const adjustmentGate=await supabase.from("rw_live_branch_release").select("stage,catalog_enabled,branch_stock_adjustment_enabled").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId).maybeSingle();
        rwBranchStockEnabled=!adjustmentGate.error&&rwBranchStockReleaseAllowed(adjustmentGate.data);
      }
    }
    if(!delegatedCatalogFeatureAllowed||(delegatedCatalogAccess&&!rwCatalogEnabled)) {
      return <section className="p-4 space-y-3">
        <PosBackButton lang={lang} href="/preview/pos/more" label={th?"กลับเมนูเพิ่มเติม":"Back to More"}/>
        <StockBranchSelector th={th} canManageCatalog={canSelectBranch} branchOptions={branchOptions} selectedBranchId={selectedBranchId}/>
        <p role="alert">{th?"สาขานี้ยังไม่ได้เปิดสิทธิ์จัดการสินค้า":"Catalog access is not enabled for this branch."}</p>
      </section>;
    }
    if (rwCatalogEnabled && process.env.RW_PRODUCT_UNITS_ENABLED === "true") {
      const units=await supabase.rpc("rw_product_units_manage_v1",{t:auth.tenantId,b:selectedBranchId,a:auth.userId,op:"list",old_name:null,new_name:null});
      if(!units.error&&Array.isArray(units.data)&&units.data.every((x:unknown)=>typeof x==="string"))rwUnitOptions=units.data as string[];
    }
    // Bulk entry uses the same authenticated branch scope, but needs only category data.
    if(bulkView){
      const registry=await supabase.from("product_categories").select("name").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId).order("name").limit(1000);
      if(registry.error)throw new Error("Failed to load bulk catalogue categories.");
      const bulkCategories=mergeCategoryCountItems((registry.data??[]).map(r=>({name:String(r.name??""),productCount:0})),th?"th":"en");
      const manage=canManageCatalog&&catalogTargetAuthorized&&(!requestedBranchId||requestedBranchId===selectedBranchId);
      // A branch change remounts the draft; never carry rows or new categories to another branch.
      const bulkBranchOptions=allBranches.filter(branch=>delegatedIds.has(branch.id)||(membershipRows??[]).some(row=>row.branch_id===branch.id&&(row.role==="owner"||row.role==="manager")));
      return <RwBulkCatalogEntry key={selectedBranchId} masterEnabled={manage&&rwCatalogEnabled&&process.env.RW_CATALOG_BATCH_ENABLED==="true"&&process.env.RW_CATALOG_MASTER_APPEND_ENABLED==="true"} recoveryScope={auth.tenantId&&auth.userId?auth.tenantId+":"+auth.userId:null} th={th} branchId={selectedBranchId} branchName={selectedBranchName} branchOptions={bulkBranchOptions.some(b=>b.id===selectedBranchId)?bulkBranchOptions:[{id:selectedBranchId,name:selectedBranchName,code:branchOptions.find(b=>b.id===selectedBranchId)?.code??null},...bulkBranchOptions]} canSelectBranch={canSelectBranch&&bulkBranchOptions.length>0} sessionBranchId={auth.branchId!} delegatedCatalogAccess={delegatedCatalogAccess} categories={bulkCategories} unitOptions={rwUnitOptions} openingEnabled={manage&&rwBranchStockEnabled&&!!rwUnitOptions&&process.env.RW_CSV_OPENING_STOCK_ENABLED==="true"&&process.env.RW_CATALOG_BATCH_ENABLED==="true"} canManage={manage} batchEnabled={manage&&rwCatalogEnabled&&process.env.RW_CATALOG_BATCH_ENABLED==="true"} enabled={manage&&rwCatalogEnabled&&process.env.RW_BULK_CATALOG_ENABLED==="true"}/>;
    }
    // The inactive warehouse workspace has no branch stock query or branch totals.
    let liveWarehouseGate:{stage:string;master_data_enabled:boolean;purchasing_enabled:boolean;goods_receipt_enabled:boolean;transfer_draft_enabled:boolean}|null=null;
    const liveWarehouseAllowed=warehouseView&&!rwAtomicUat&&(scope.session.role==="owner"||scope.session.role==="manager")&&selectedBranchId===scope.session.branch_id&&rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED});
    if(liveWarehouseAllowed){
      const gate=await supabase.from("rw_live_branch_release").select("stage,master_data_enabled,purchasing_enabled,goods_receipt_enabled,transfer_draft_enabled").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId).maybeSingle();
      if(!gate.error&&gate.data?.stage==="readiness")liveWarehouseGate=gate.data;
    }
    const masterPurchasing=process.env.RW_LIVE_MASTER_PURCHASING_ENABLED==="true";
    if (warehouseView) return (
      <section className="rw-stock-layout flex h-full min-h-0 w-full flex-col overflow-y-auto bg-white">
        <header className="border-b border-slate-200 bg-slate-50 p-4">
          <PosBackButton lang={lang} href="/preview/pos/more" label={th?"กลับเมนูเพิ่มเติม":"Back to More"} className="mb-3"/>
          <h2 className="text-xl font-extrabold text-slate-900">{th?"จัดการสินค้าและสต๊อก · ค้าปลีก–ค้าส่ง":"Retail & Wholesale Inventory"}</h2>
          <nav aria-label={th?"ประเภทสต๊อก":"Inventory scope"} className="mt-3 flex flex-wrap gap-2">
            <Link href={`/preview/pos/stock?branch_id=${encodeURIComponent(selectedBranchId)}`} style={{color:"#1e293b",backgroundColor:"#fff"}} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700">{th?"สต๊อกร้าน / สาขา":"Branch stock"}</Link>
            <span aria-current="page" style={{color:"#fff",backgroundColor:"#1d4ed8"}} className="rounded-lg border border-blue-600 bg-blue-600 px-4 py-2 text-sm font-bold text-white">{th?"สต๊อกคลังสินค้า":"Warehouse stock"}</span>
          </nav>
        </header>
        {rwAtomicUat ? <><RwWarehouseWorkspace th={th} verifiedPurchasing={process.env.RW_PROCUREMENT_UAT_ENABLED==="true"}/>{process.env.RW_PROCUREMENT_UAT_ENABLED==="true"&&selectedBranchId===scope.session.branch_id&&<><RwProcurementWorkspace th={th}/>{process.env.RW_AP_UAT_ENABLED==="true"&&scope.session.role==="owner"&&<RwApWorkspace th={th}/>}</>}</> : <RwWarehouseLiveWorkspace th={th} canRead={!!liveWarehouseGate&&scope.session.role==="owner"} master={!!liveWarehouseGate?.master_data_enabled&&masterPurchasing&&scope.session.role==="owner"} purchasing={!!liveWarehouseGate?.purchasing_enabled&&masterPurchasing} receipt={!!liveWarehouseGate?.purchasing_enabled&&!!liveWarehouseGate?.goods_receipt_enabled&&masterPurchasing&&process.env.RW_LIVE_GOODS_RECEIPT_ENABLED==="true"&&scope.session.role==="owner"} transfer={!!liveWarehouseGate?.transfer_draft_enabled&&process.env.RW_LIVE_TRANSFER_DRAFT_ENABLED==="true"}/> }
      </section>
    );

    if(delegatedCatalogAccess){
      const catalog=await loadDelegatedCatalog(supabase,auth.tenantId!,selectedBranchId,rwBranchStockEnabled,th);
      productsForTable=catalog.products;
      categoryList=catalog.categories;
      totalProducts=productsForTable.length;
    }else{
    const queryActiveProducts = () =>
      supabase
        .from("products")
        .select<string,ProductRow>(retailWholesale && isSuphalakCounterScope(scope.session.tenant_id, scope.session.branch_id) && selectedBranchId === scope.session.branch_id
          ? "id,sku,name,category,price,is_active,created_at,updated_at,stock_deduction_mode,metadata,sell_unit"
          : "id,sku,name,category,price,is_active,updated_at,stock_deduction_mode,metadata,sell_unit", { count: "exact" })
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .eq("is_active", true)
        .order("updated_at", { ascending: false });

    const productResponseWithStockMode = retailWholesale
      ? await collectPagedShiftRows<ProductRow>((from,to)=>queryActiveProducts().is("deleted_at",null).order("id",{ascending:true}).range(from,to))
      : await queryActiveProducts();

    let productsData = ((productResponseWithStockMode.data ?? []) as ProductRow[]).map((row) => ({
      ...row,
      is_recommended: isProductRecommended(row.metadata),
      special_price: getProductSpecialPrice(row.metadata),
      stock_deduction_mode: row.stock_deduction_mode ?? "unit_only"
    }));
    let productsCount = "count" in productResponseWithStockMode ? Number(productResponseWithStockMode.count ?? 0) : productResponseWithStockMode.data?.length ?? 0;
    let productsError: PostgrestErrorLike | null = productResponseWithStockMode.error as PostgrestErrorLike | null;

    if (!retailWholesale && productsError && isMissingColumnError(productsError, "stock_deduction_mode")) {
      const legacyProducts = await supabase
        .from("products")
        .select("id,sku,name,category,price,is_active,updated_at", { count: "exact" })
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .eq("is_active", true)
        .order("updated_at", { ascending: false });

      productsData = (legacyProducts.data ?? []).map((row) => ({
        ...row,
        metadata: null,
        is_recommended: false,
        special_price: null,
        stock_deduction_mode: "unit_only" as const
      }));
      productsCount = legacyProducts.count ?? 0;
      productsError = legacyProducts.error as PostgrestErrorLike | null;
    }

    const [ingredientsResult, deliveryPricesResult, deliveryConfigsResult, inventorySettingsResult] = await Promise.all([
      supabase
        .from("ingredients")
        .select("id,name,base_unit,quantity_on_hand,reorder_level")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .not("name", "ilike", `${ARCHIVED_INGREDIENT_PREFIX}%`)
        .not("name", "ilike", `${FALLBACK_INGREDIENT_PREFIX}%`),
      supabase
        .from("product_channel_prices")
        .select("product_id,channel,app_price")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .eq("is_active", true),
      supabase
        .from("delivery_channel_configs")
        .select("channel,commission_rate_pct,commission_vat_rate_pct,source_checked_at")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .eq("is_active", true),
      supabase
        .from("branch_inventory_settings")
        .select("allow_negative_stock")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .maybeSingle<{ allow_negative_stock: boolean }>()
    ]);

    const categoriesRegistryResult = await supabase
      .from("product_categories")
      .select("name")
      .eq("tenant_id", auth.tenantId!)
      .eq("branch_id", selectedBranchId)
      .order("name", { ascending: true });

    if (productsError || ingredientsResult.error) {
      throw new Error("Failed to load stock preview data.");
    }

    totalProducts = productsCount;
    lowStockCount = ((ingredientsResult.data ?? []) as Array<{ quantity_on_hand: number; reorder_level: number }>).filter(
      (row) => Number(row.quantity_on_hand ?? 0) <= Number(row.reorder_level ?? 0)
    ).length;

    ingredientList = ((ingredientsResult.data ?? []) as Array<{ id: string; name: string; base_unit: string; quantity_on_hand: number; reorder_level: number }>)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name ?? ""),
        baseUnit: String(row.base_unit ?? "unit"),
        quantityOnHand: Number(row.quantity_on_hand ?? 0),
        reorderLevel: Number(row.reorder_level ?? 0)
      }))
      .filter((row) => row.name.length > 0)
      .filter((row) => !row.name.toUpperCase().startsWith(FALLBACK_INGREDIENT_PREFIX))
      .sort((a, b) => a.name.localeCompare(b.name, th ? "th" : "en"));

    if (inventorySettingsResult.error) {
      allowNegativeStock = fallbackAllowNegativeStock;
      inventorySettingsReady = true;
      inventorySettingsMessage = isMissingTableError(inventorySettingsResult.error as PostgrestErrorLike)
        ? t(lang, "pos_stock_inventory_fallback_table_unavailable")
        : t(lang, "pos_stock_inventory_fallback_read_failed");
    } else {
      allowNegativeStock = Boolean(inventorySettingsResult.data?.allow_negative_stock ?? false);
      inventorySettingsReady = true;
      inventorySettingsMessage = "";
    }

    const deliveryPriceMap = new Map<string, Map<string, number>>();
    const deliveryPriceRows =
      deliveryPricesResult.error && isMissingTableError(deliveryPricesResult.error as PostgrestErrorLike)
        ? []
        : ((deliveryPricesResult.data ?? []) as DeliveryPriceRow[]);
    for (const row of deliveryPriceRows) {
      const productId = String(row.product_id);
      if (!deliveryPriceMap.has(productId)) {
        deliveryPriceMap.set(productId, new Map<string, number>());
      }
      deliveryPriceMap.get(productId)?.set(String(row.channel), Number(row.app_price));
    }

    const recipeStockByProduct = new Map<string, number | null>();
    const hasIngredientRecipeByProduct = new Map<string, boolean>();
    let recipeRowsForStock: RecipeStockRow[] = [];
    const productIds = productsData.map((row) => String(row.id));
    if (productIds.length > 0) {
      const recipeQuery = (ids: string[]) => supabase
        .from("recipes")
        .select(retailWholesale ? "product_id,quantity_per_item,applies_when_takeaway_only,ingredients(id,name,base_unit,quantity_on_hand,avg_unit_cost)" : "product_id,quantity_per_item,ingredients(id,name,base_unit,quantity_on_hand)")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", selectedBranchId)
        .in("product_id", ids);
      const { data: recipeRows, error: recipeError } = retailWholesale
        ? await collectShiftRowsForIds<RecipeStockRow>(productIds,(batch,from,to)=>supabase.from("recipes").select("product_id,quantity_per_item,applies_when_takeaway_only,ingredients(id,name,base_unit,quantity_on_hand,avg_unit_cost)").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId).in("product_id",batch).order("product_id",{ascending:true}).order("id",{ascending:true}).range(from,to))
        : await recipeQuery(productIds);
      if(retailWholesale && recipeError) throw new Error("RW stock lookup failed.");

      if (!recipeError) {
        recipeRowsForStock = (recipeRows ?? []) as RecipeStockRow[];
        const ingredientCapsByProduct = new Map<string, number[]>();
        for (const row of recipeRowsForStock) {
          const requiredQty = Number(row.quantity_per_item);
          const ingredientRecord = Array.isArray(row.ingredients) ? row.ingredients[0] : row.ingredients;
          const ingredientOnHand = Number(ingredientRecord?.quantity_on_hand ?? 0);
          const ingredientName = String(ingredientRecord?.name ?? "");
          const targetProduct = String(row.product_id);
          if (ingredientName && !ingredientName.startsWith(FALLBACK_INGREDIENT_PREFIX)) {
            hasIngredientRecipeByProduct.set(targetProduct, true);
          }
          if (!Number.isFinite(requiredQty) || requiredQty <= 0) continue;
          const availableItems = Math.max(0, Math.floor(ingredientOnHand / requiredQty));
          if (!ingredientCapsByProduct.has(targetProduct)) {
            ingredientCapsByProduct.set(targetProduct, []);
          }
          ingredientCapsByProduct.get(targetProduct)?.push(availableItems);
        }

        for (const productId of productIds) {
          const caps = ingredientCapsByProduct.get(productId);
          if (!caps || caps.length === 0) {
            recipeStockByProduct.set(productId, null);
            continue;
          }
          recipeStockByProduct.set(productId, Math.min(...caps));
        }
      }
    }

    // RW stock is a verified single private piece mapping, not the minimum of an arbitrary food recipe.
    const verifiedRwProducts=new Set<string>();
    if(retailWholesale){
      const groups=new Map<string,RecipeStockRow[]>(), uses=new Map<string,number>();
      for(const r of recipeRowsForStock){
        groups.set(r.product_id,[...(groups.get(r.product_id)??[]),r]);
        const i=Array.isArray(r.ingredients)?r.ingredients[0]:r.ingredients;
        if(i?.id)uses.set(i.id,(uses.get(i.id)??0)+1);
      }
      const allowSignedStock = isSuphalakCounterScope(scope.session.tenant_id, scope.session.branch_id) && selectedBranchId === scope.session.branch_id;
      for(const p of productsData){
        const group=groups.get(p.id)??[],r=group[0],i=Array.isArray(r?.ingredients)?r.ingredients[0]:r?.ingredients;
        const quantity = normalizeVerifiedRwStockQuantity(i?.quantity_on_hand, allowSignedStock);
        if(p.stock_deduction_mode==="recipe_deduction"&&group.length===1&&i?.id&&uses.get(i.id)===1&&i.name?.startsWith(FALLBACK_INGREDIENT_PREFIX)&&i.base_unit==="piece"&&Number(r.quantity_per_item)===1&&r.applies_when_takeaway_only===false&&quantity!==null){
          verifiedRwProducts.add(p.id);
          recipeStockByProduct.set(p.id,quantity);
        }else recipeStockByProduct.set(p.id,null);
      }
    }
    const rwCostLines = new Map<string, Array<{ quantity: number; cost: unknown }>>();
    if (retailWholesale && canManageCatalog) {
      for (const row of recipeRowsForStock) {
        const ingredient = Array.isArray(row.ingredients) ? row.ingredients[0] : row.ingredients;
        const entries = rwCostLines.get(row.product_id) ?? [];
        entries.push({quantity: Number(row.quantity_per_item), cost: ingredient?.avg_unit_cost});
        rwCostLines.set(row.product_id, entries);
      }
    }
    const rwMedia = new Map<string, string>();
    if (retailWholesale) {
      try {
        for(let i=0;i<productIds.length;i+=200) {
          const assets=await loadProductMediaMap({tenantId:auth.tenantId!,branchId:selectedBranchId,productIds:productIds.slice(i,i+200)});
          for(const [id,asset] of assets) rwMedia.set(id,asset.thumbnail_url);
        }
      } catch {
        // Optional thumbnails must not block stock counting or catalog operations.
      }
    }
    productsForTable = productsData.map((row) => {
      const basePrice = Number(row.price);
      const stockUnits = recipeStockByProduct.has(row.id) ? (recipeStockByProduct.get(row.id) ?? null) : null;
      return {
        ...row,
        ...(retailWholesale&&!canManageCatalog ? {metadata:null} : {}),
        price: basePrice,
        ...(retailWholesale ? {
          rw_cost: canManageCatalog && verifiedRwProducts.has(row.id) ? estimateRetailStockCost(rwCostLines.get(row.id) ?? []) : null,
          rw_reference_cost: canManageCatalog ? explicitRetailPrice(row.metadata?.rw_reference_unit_cost) : null,
          rw_online_price: explicitRetailPrice(row.metadata?.rw_online_price),
          rw_wholesale_price: explicitRetailPrice(row.metadata?.rw_wholesale_price),
          rw_thumbnail: rwMedia.get(row.id) ?? null
        } : {}),
        stock_deduction_mode: row.stock_deduction_mode ?? "unit_only",
        delivery_price_preview: getPreferredDeliveryPrice(deliveryPriceMap, row.id, basePrice),
        stock_on_hand_units: stockUnits,
        has_ingredient_recipe: hasIngredientRecipeByProduct.get(row.id) === true,
        stock_on_hand_note:
          stockUnits === null ? t(lang, "pos_stock_no_ingredient_recipe") : t(lang, "pos_stock_recipe_calculated")
      };
    });

    if (categoriesRegistryResult.error && !isMissingTableError(categoriesRegistryResult.error as PostgrestErrorLike)) {
      throw new Error("Failed to load category registry.");
    }
    categoryList = mergeCategoryCountItems(
      [
        ...productsForTable.map((item) => ({ name: item.category ?? "", productCount: 1 })),
        ...(categoriesRegistryResult.error ? [] : categoriesRegistryResult.data ?? []).map((row) => ({
          name: String((row as { name?: string | null }).name ?? ""),
          productCount: 0
        }))
      ],
      th ? "th" : "en"
    );

    const productById = new Map(productsForTable.map((item) => [String(item.id), item]));
    const unitStockMap = new Map<string, number>();
    for (const row of recipeRowsForStock) {
      const ingredientRecord = Array.isArray(row.ingredients) ? row.ingredients[0] : row.ingredients;
      const ingredientName = String(ingredientRecord?.name ?? "");
      if (!ingredientName.startsWith(FALLBACK_INGREDIENT_PREFIX)) continue;
      if (Number(row.quantity_per_item ?? 0) <= 0) continue;
      const stockOnHand = Number(ingredientRecord?.quantity_on_hand ?? 0) / Number(row.quantity_per_item ?? 1);
      unitStockMap.set(String(row.product_id), Math.max(0, Math.floor(stockOnHand)));
    }

    unitStockList = Array.from(unitStockMap.entries())
      .map(([productId, stockOnHand]) => {
        const product = productById.get(productId);
        if (!product) return null;
        return {
          productId,
          sku: String(product.sku ?? ""),
          name: String(product.name ?? "-"),
          category: String(product.category ?? t(lang, "pos_stock_uncategorized")),
          stockOnHand
        };
      })
      .filter((item): item is { productId: string; sku: string; name: string; category: string; stockOnHand: number } => Boolean(item));

    const deliveryConfigData =
      deliveryConfigsResult.error && isMissingTableError(deliveryConfigsResult.error as PostgrestErrorLike)
        ? []
        : ((deliveryConfigsResult.data ?? []) as Array<{
            channel: string;
            commission_rate_pct: number;
            commission_vat_rate_pct: number;
            source_checked_at: string | null;
          }>);

    const configRows =
      deliveryConfigData.length > 0
        ? deliveryConfigData
        : DEFAULT_DELIVERY_CHANNEL_CONFIGS.filter((entry) => ["line_man", "grab", "shopee"].includes(entry.channel)).map((entry) => ({
            channel: entry.channel,
            commission_rate_pct: entry.commissionRatePct,
            commission_vat_rate_pct: entry.commissionVatRatePct,
            source_checked_at: entry.sourceCheckedAt
          }));

    deliveryRatesForAddProduct = configRows
      .filter((row): row is { channel: "line_man" | "grab" | "shopee"; commission_rate_pct: number; commission_vat_rate_pct: number; source_checked_at: string | null } =>
        row.channel === "line_man" || row.channel === "grab" || row.channel === "shopee"
      )
      .map((row) => ({
        channel: row.channel,
        channelLabel: row.channel === "line_man" ? "LINE MAN" : row.channel === "grab" ? "GrabFood" : "ShopeeFood",
        commissionRatePct: Number(row.commission_rate_pct ?? 0),
        commissionVatRatePct: Number(row.commission_vat_rate_pct ?? 0)
      }));
    }
  } catch {
    rwCatalogEnabled=false;
    rwBranchStockEnabled=false;
    if(retailWholesale) {
      canManageCatalog = false;
      rwDataWarning = th ? "โหลดข้อมูลสินค้าไม่ครบ กรุณาตรวจสอบการเชื่อมต่อก่อนปรับสต๊อก" : "Product data is incomplete. Check the connection before adjusting stock.";
    }
    deliveryRatesForAddProduct = DEFAULT_DELIVERY_CHANNEL_CONFIGS.filter(
      (entry) => entry.channel === "line_man" || entry.channel === "grab" || entry.channel === "shopee"
    ).map((entry) => ({
      channel: entry.channel as "line_man" | "grab" | "shopee",
      channelLabel: entry.channel === "line_man" ? "LINE MAN" : entry.channel === "grab" ? "GrabFood" : "ShopeeFood",
      commissionRatePct: Number(entry.commissionRatePct ?? 0),
      commissionVatRatePct: Number(entry.commissionVatRatePct ?? 0)
    }));
  }

  const suphalakCatalogSearchEnabled=retailWholesale&&!rwAtomicUat&&isSuphalakCatalogSearchScope(scope.session.tenant_id,selectedBranchId);
  const suphalakBranch002PhotoPicker=retailWholesale&&rwCatalogEnabled&&canManageCatalog&&!rwDataWarning&&
    (selectedBranchId===scope.session.branch_id||delegatedCatalogAccess)&&isSuphalakBranch002PhotoScope({tenantId:scope.session.tenant_id,branchId:scope.session.branch_id,userId:scope.session.user_id,branchRole:scope.session.role},selectedBranchId);

  if(initialParams.view==="phone-stock"){
    if(!retailWholesale || rwAtomicUat || !mobileEnabled || !selectedBranchId ||
        selectedBranchId!==scope.session.branch_id || initialParams.branch_id!==selectedBranchId ||
        rwDataWarning || !canManageCatalog) {
      return <main className="p-5" role="alert">{rwDataWarning || (th?"สาขานี้ยังไม่พร้อมใช้งานสต๊อกมือถือ หรือบัญชีไม่มีสิทธิ์จัดการสินค้า":"Mobile inventory unavailable for this branch or account.")}</main>;
    }
    return <MobileStock key={selectedBranchId} th={th} branchId={selectedBranchId} branchName={selectedBranchName}
      catalog={rwCatalogEnabled} stock={rwBranchStockEnabled} suphalakCatalogSearchEnabled={suphalakCatalogSearchEnabled} suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker} referenceCostEnabled={rwCatalogEnabled&&!rwDataWarning&&process.env.RW_REFERENCE_COST_ENABLED==="true"} categories={categoryList} units={rwUnitOptions}
      products={productsForTable.map(({id,sku,name,is_active,sell_unit,stock_on_hand_units,rw_cost,rw_reference_cost,category,price,updated_at,special_price,rw_online_price,rw_wholesale_price,is_recommended,rw_thumbnail})=>
        ({id,sku,name,is_active,sell_unit,stock_on_hand_units,rw_cost,rw_reference_cost,category,price,updated_at,special_price,rw_online_price,rw_wholesale_price,is_recommended,rw_thumbnail}))}/>;
  }

  if(mobileCount){
    const enabled=rwBranchStockEnabled&&!rwDataWarning&&canManageCatalog&&selectedBranchId===scope.session.branch_id;
    return <main className="mx-auto min-h-0 w-full max-w-lg space-y-4 overflow-y-auto p-4">
      <Link href="/preview/pos/stock" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm">{th?"กลับจัดการสินค้า":"Back to inventory"}</Link>
      <header className="rounded-xl border border-blue-200 bg-blue-50 p-4"><h2 className="text-xl font-extrabold">{th?"ตรวจนับสต๊อกสินค้า":"Mobile stock count"}</h2><p className="mt-2 text-sm">{selectedBranchName}</p></header>
      {!enabled&&<p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">{th?"ยังไม่สามารถตรวจนับได้ หรือข้อมูลสินค้ายังไม่ครบ":"Count is unavailable or inventory data is incomplete."}</p>}
      {enabled&&<RwBranchStockAdjustment key={selectedBranchId} th={th} branchId={selectedBranchId} products={productsForTable} enabled={enabled} mobile/>}
    </main>;
  }

  return (
    <section className={retailWholesale ? "rw-stock-layout flex h-full min-h-0 w-full flex-col overflow-y-auto bg-white" : "pos-section-card w-full min-w-0 max-h-full self-start overflow-x-hidden overflow-y-auto rounded-2xl border border-slate-300 bg-white"}>
      <div className="border-b border-slate-200 bg-[linear-gradient(130deg,#f8fbff_0%,#f2f7ff_34%,#fff7ed_100%)] px-4 py-3 lg:px-6 lg:py-4">
        <div className={retailWholesale?"grid min-w-0 grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,420px)] md:items-start":"grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] items-start gap-3"}>
          <div>
            <PosBackButton lang={lang} href="/preview/pos/more" label={lang === "th" ? "กลับเมนูเพิ่มเติม" : "Back to More"} className="mb-3" />
            <h2 className="mt-1 text-xl font-extrabold text-slate-900 lg:text-2xl">
              {retailWholesale ? (th ? "จัดการสินค้าและสต๊อก · ค้าปลีก–ค้าส่ง" : "Retail & Wholesale Inventory") : t(lang, "pos_stock_title")}
            </h2>
            {customStockMode==="mixed"?<Link href="/preview/pos/stock/custom"
              className="mt-2 inline-flex min-h-10 items-center rounded-xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-bold text-emerald-800 hover:bg-emerald-100">
              สต๊อกกรอบแว่น / เลนส์ (CUSTOM)
            </Link>:null}
          </div>

          <div className={retailWholesale?"lg:pt-1 [&>div]:mt-0":"min-w-0 lg:pt-1 [&>div]:mt-0 [&_select]:max-w-full"}>
            <StockBranchSelector
              th={th}
              canManageCatalog={retailWholesale?canSelectBranch:canManageCatalog}
              branchOptions={branchOptions}
              selectedBranchId={selectedBranchId}
            />
            {branchScopeWarning ? <p className="mt-1 text-xs font-semibold text-amber-700">{branchScopeWarning}</p> : null}
          </div>

          <div className={retailWholesale?"rw-stock-header-actions flex min-w-0 flex-wrap items-center justify-start gap-2 md:col-span-2 md:justify-end":"flex min-w-0 flex-wrap items-center justify-end gap-2"}>
            <details className="group relative">
              <summary className="inline-flex min-h-10 cursor-pointer list-none items-center rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 shadow-sm transition hover:bg-slate-50">
                <span className="group-open:hidden">{th ? "แสดงสรุป" : "Show Summary"}</span>
                <span className="hidden group-open:inline">{th ? "ซ่อนสรุป" : "Hide Summary"}</span>
              </summary>
              <div className="absolute right-0 top-full z-50 mt-2 grid w-80 grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[11px] text-slate-500">{t(lang, "pos_stock_total_products")}</p>
                  <p className="mt-0.5 text-2xl font-extrabold leading-none text-slate-900">{totalProducts}</p>
                </div>
                {!delegatedCatalogAccess&&<div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                  <p className="text-[11px] text-amber-700">{t(lang, "pos_stock_low_ingredients")}</p>
                  <p className="mt-0.5 text-2xl font-extrabold leading-none text-amber-900">{lowStockCount}</p>
                </div>}
              </div>
            </details>
            {!warehouseView&&retailWholesale&&!rwAtomicUat&&canManageCatalog&&mobileEnabled&&selectedBranchId&&!delegatedCatalogAccess&&
              <div className="flex flex-wrap items-center gap-2">

                <RwMobileCountQrDialog th={th} branchName={selectedBranchName} phoneStock qrImage={await QRCode.toDataURL("https://pos.cuttingpointinnovation.com/mobile/stock?branch_id="+encodeURIComponent(selectedBranchId),{width:280,margin:4,errorCorrectionLevel:"M"})} url={"https://pos.cuttingpointinnovation.com/mobile/stock?branch_id="+encodeURIComponent(selectedBranchId)}/>
              </div>}

            {!warehouseView&&retailWholesale&&canManageCatalog&&<Link data-rw-key="W" aria-keyshortcuts="W" href={`/preview/pos/stock?branch_id=${encodeURIComponent(selectedBranchId)}&view=bulk-add`} className="inline-flex min-h-10 items-center rounded-xl border border-blue-300 bg-white px-4 text-sm font-bold text-blue-800 hover:bg-blue-50">{th?"+ เพิ่มสินค้าหลายรายการ":"+ Add multiple products"}<kbd aria-hidden="true" className="ml-1.5 rounded border border-current px-1 text-xs">W</kbd></Link>}
            {!warehouseView ? retailWholesale ? <RwProductPopup key={selectedBranchId} delegatedCatalogAccess={delegatedCatalogAccess} referenceCostEnabled={rwCatalogEnabled&&!rwDataWarning&&process.env.RW_REFERENCE_COST_ENABLED==="true"} th={th} branchId={selectedBranchId} categories={categoryList} unitOptions={rwUnitOptions} disabled={!canManageCatalog} enabled={rwCatalogEnabled} buttonLabel={th?`เพิ่มสินค้า (${selectedBranchName})`:`Add Product (${selectedBranchName})`} suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}/> : <AddProductPopupButton
              th={th}
              categories={categoryList}
              ingredients={ingredientList}
              deliveryRates={deliveryRatesForAddProduct}
              branchId={selectedBranchId}
              disabled={!canManageCatalog}
              buttonLabel={th ? `เพิ่มสินค้า (${selectedBranchName})` : `Add Product (${selectedBranchName})`}
            /> : null}
          </div>
        </div>

        {retailWholesale ? <nav aria-label={th ? "ประเภทสต๊อก" : "Inventory scope"} className="mt-3 flex flex-wrap gap-2">
          <Link href={`/preview/pos/stock?branch_id=${encodeURIComponent(selectedBranchId)}`} aria-current={!warehouseView?"page":undefined} style={{color:!warehouseView?"#fff":"#1e293b",backgroundColor:!warehouseView?"#1d4ed8":"#fff"}} className={`rounded-lg border px-4 py-2 text-sm font-bold ${!warehouseView?"border-blue-600 bg-blue-600 text-white":"border-slate-300 bg-white text-slate-700"}`}>{th?"สต๊อกร้าน / สาขา":"Branch stock"}</Link>
          <Link href={`/preview/pos/stock?branch_id=${encodeURIComponent(delegatedCatalogAccess?scope.session.branch_id:selectedBranchId)}&stock_scope=warehouse`} aria-current={warehouseView?"page":undefined} style={{color:warehouseView?"#fff":"#1e293b",backgroundColor:warehouseView?"#1d4ed8":"#fff"}} className={`rounded-lg border px-4 py-2 text-sm font-bold ${warehouseView?"border-blue-600 bg-blue-600 text-white":"border-slate-300 bg-white text-slate-700"}`}>{th?"สต๊อกคลังสินค้า":"Warehouse stock"}</Link>
        </nav>:null}
        {!warehouseView ? <div
          id="stock-page-action-toolbar"
          className="mt-2 flex min-h-9 min-w-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200/80 pt-2"
          aria-label={th ? "เครื่องมือจัดการสินค้า" : "Product management tools"}
        /> : null}
      </div>

      {warehouseView ? <RwWarehouseLockedWorkspace th={th}/> : <div className={retailWholesale?"min-w-0 flex-1 px-2 py-2":"grid min-w-0 grid-cols-1 gap-3 px-4 py-3 lg:px-6 lg:py-3"}>
        {rwDataWarning ? <p role="alert" className="mb-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">{rwDataWarning}</p>:null}
        <div id="stock-products-table-area" className="w-full min-w-0">
          <StockProductsTable
            key={selectedBranchId}
            delegatedCatalogAccess={delegatedCatalogAccess}
            th={th}
            products={productsForTable}
            categoryList={categoryList}
            ingredientList={ingredientList}
            pos118IngredientPricing={canManageCatalog && !retailWholesale && await isPos118IngredientEditorEnabled(scope, selectedBranchId).catch(() => false)}
            pos118MenuChoiceManager={canManageCatalog && !retailWholesale && await isPos118MenuChoiceManagerEnabled(scope, selectedBranchId).catch(() => false)}
            deliveryRates={deliveryRatesForAddProduct}
            unitStockList={unitStockList}
            allowNegativeStock={allowNegativeStock}
            inventorySettingsReady={inventorySettingsReady}
            inventorySettingsMessage={inventorySettingsMessage}
            branchId={selectedBranchId}
            branchOptions={branchOptions}
            canManageCatalog={canManageCatalog}
            retailWholesale={retailWholesale}
            rwAdvancedFiltersEnabled={retailWholesale && isSuphalakCounterScope(scope.session.tenant_id, scope.session.branch_id) && selectedBranchId === scope.session.branch_id}
            rwAtomicUat={rwAtomicUat}
            rwCatalogEnabled={rwCatalogEnabled}
            suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}
            suphalakCatalogSearchEnabled={suphalakCatalogSearchEnabled}
            rwUnitOptions={rwUnitOptions}
            rwBatchEnabled={rwCatalogEnabled&&process.env.RW_CATALOG_BATCH_ENABLED==="true"}
            rwDataIncomplete={!!rwDataWarning}
            rwBranchStockEnabled={rwBranchStockEnabled&&!rwDataWarning}
             rwReferenceCostEnabled={rwCatalogEnabled&&!rwDataWarning&&process.env.RW_REFERENCE_COST_ENABLED==="true"}
             rwArchiveEnabled={selectedBranchId===scope.session.branch_id&&rwCatalogEnabled&&rwBranchStockEnabled&&!rwDataWarning&&process.env.RW_CATALOG_ARCHIVE_ENABLED==="true"&&process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED==="true"}
          />
        </div>
      </div>}

      <style>{`
        #stock-products-table-area > div > div:last-of-type:not(.fixed) {
          border-color: #bfdbfe !important;
          background: #ffffff !important;
          box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
        }
        #stock-products-table-area > div > div:last-of-type:not(.fixed) > span {
          color: #334155 !important;
          font-weight: 700 !important;
        }
        #stock-products-table-area > div > div:last-of-type:not(.fixed) > div:last-child > strong {
          min-width: 6rem;
          border: 1px solid #e2e8f0;
          border-radius: 0.5rem;
          background: #f1f5f9;
          padding: 0.5rem 0.75rem;
          color: #334155;
          font-weight: 800;
        }
        #stock-products-table-area > div > div:last-of-type:not(.fixed) > div:last-child > button {
          min-height: 2.25rem;
          padding-left: 1rem;
          padding-right: 1rem;
          font-weight: 700;
        }
        #stock-products-table-area > div > div:last-of-type:not(.fixed) > div:last-child > button:last-child:not(:disabled) {
          border-color: #2563eb !important;
          background: #2563eb !important;
          color: #ffffff !important;
          box-shadow: 0 2px 6px rgba(37, 99, 235, 0.24);
        }
        #stock-products-table-area > div > div:last-of-type:not(.fixed) > div:last-child > button:last-child:not(:disabled):hover {
          background: #1d4ed8 !important;
        }
      `}</style>
    </section>
  );
}
