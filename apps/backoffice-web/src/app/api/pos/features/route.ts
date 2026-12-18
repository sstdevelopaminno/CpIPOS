import { isRetailWholesaleProfile, resolveRetailRuntimeModes } from "@/lib/retail-wholesale/profile";
import { CUSTOM_RESTAURANT_FRANCHISE_FEATURE, hasExplicitRestaurantGrant } from "@/lib/custom-restaurant/entitlement";
import { restaurantCheckoutReady } from "@/lib/server/custom-restaurant-release";
import { isFeatureUnlockEnabled } from "@/lib/feature-unlock";
import { isCustomRestaurantCashierModeEnabled, hasCustomSalesModeFeatureGrant, hasCustomRecyclingManagementMenuGrant, hasCustomGroceryModuleGrant, hasCustomGroceryNotificationSettingsGrant } from "@/lib/custom-sales-entitlements";
import { fail, ok } from "@/lib/http";
import { allPosMenuFeatureCodes } from "@/lib/pos-feature-map";
import { requirePosSession, PosGuardError } from "@/lib/pos-session-guard";
import { isDineInLinkedFeature, normalizePosSalesModes, normalizeCustomPosSalesModes, resolvePosSalesModePolicy } from "@/lib/pos-sales-modes";
import { readThroughRuntimeCache } from "@/lib/route-runtime-cache";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getTenantPosMenuOverrides, isTenantCustomPosPackage } from "@/lib/server/pos-menu-policy-service";
import { getInternalItTestMode } from "@/lib/server/internal-it-test-store";
import { hasFinancePackageAccess } from "@/lib/server/finance-package-access";
import { isCustomPosMenuVisible } from "@/lib/pos-menu-policy";
import { OPTICAL_MORE_FEATURES } from "@/lib/server/optical-more-feature-access";
import { hasVerifiedPaidGraceAccess, type PaidGraceFeatureRuntime } from "@/lib/paid-grace-feature-access";

type ContractRow = {
  package_id: string | null;
  status: string | null;
  ended_at: string | null;
  metadata: Record<string, unknown> | null;
};

type PackageFeatureRow = {
  feature_code: string;
  included: boolean | null;
};

type PackagePolicyRow = {
  code: string;
  metadata: Record<string, unknown> | null;
};

type FeatureOverrideRow = {
  feature_code: string;
  branch_id: string | null;
  is_enabled: boolean | null;
};

async function contractAllowsAccess(tenantId: string, contract: ContractRow | null): Promise<boolean> {
  if (!contract || (contract.status !== "active" && contract.status !== "trial")) return false;

  const endMs = contract.ended_at ? Date.parse(contract.ended_at) : NaN;
  if (!Number.isFinite(endMs) || endMs > Date.now()) return true;

  // This endpoint powers the entire POS menu. A paid invoice may become due
  // before the authorized grace window ends; the contract end is not itself
  // a reason to remove the store's existing package feature entitlements.
  // Keep expired trials strict. Applies to every paid plan and billing cadence.
  if (contract.status === "trial") return false;
  const { data: runtime, error } = await getSupabaseServiceClient()
    .from("tenant_subscription_runtime")
    .select("lifecycle_status,access_locked,lock_reason,expires_at")
    .eq("tenant_id", tenantId)
    .maybeSingle<PaidGraceFeatureRuntime>();
  // Do not present all features as "not included" on a transient DB failure.
  // The caller surfaces a retryable load failure instead of false locks.
  if (error) throw new Error("pos_menu_subscription_runtime_unavailable");
  return hasVerifiedPaidGraceAccess({ status: contract.status ?? "", ended_at: contract.ended_at }, runtime);
}

async function loadTenantFeatureSnapshot(tenantId: string, branchId: string, menuPolicy: Record<string, boolean>) {
  const supabase = getSupabaseServiceClient();
  const { data: contract, error: contractError } = await supabase
    .from("tenant_subscription_contracts")
    .select("package_id,status,ended_at,metadata")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<ContractRow>();

  if (contractError) {
    throw new Error(`feature_contract_query_failed:${contractError.message}`);
  }

  const metadata = contract?.metadata && typeof contract.metadata === "object" ? contract.metadata : {};
  if (await getInternalItTestMode(tenantId) === "full") {
    return {
      features: Object.fromEntries(allPosMenuFeatureCodes().map(feature => [feature, true])),
      salesModes: {
        ...normalizePosSalesModes(metadata.sales_modes),
        optical_retail: (metadata.sales_modes && typeof metadata.sales_modes === "object"
          && !Array.isArray(metadata.sales_modes)
          && (metadata.sales_modes as Record<string, unknown>).optical_retail !== false)
      },
      isCustom: true,
      internalTestFull: true
    };
  }
  const featureCodes = allPosMenuFeatureCodes();
  // Menu identity is independent of whether features are currently licensed.
  const customMenuIdentity = await isTenantCustomPosPackage(tenantId);

  if (isFeatureUnlockEnabled()) {
    return {
      features: Object.fromEntries(featureCodes.map((feature) => [feature, true])),
      salesModes: normalizePosSalesModes(metadata.sales_modes),
      isCustom: customMenuIdentity
    };
  }

  if (!featureCodes.length || !contract?.package_id || !await contractAllowsAccess(tenantId, contract ?? null)) {
    return {
      features: Object.fromEntries(featureCodes.map((feature) => [feature, false])),
      salesModes: normalizeCustomPosSalesModes(metadata.sales_modes),
      isCustom: customMenuIdentity
    };
  }

  // IMPORTANT: load the package feature matrix and all tenant/branch overrides in
  // bulk. The previous implementation called hasBranchFeatureSafe() once per menu
  // item, which produced three Supabase REST reads for every feature. In a
  // serverless runtime that multiplied a single /api/pos/features request into
  // dozens of edge/postgrest log events and was the largest source of Log
  // Ingestion usage.
  const [packageResult, overrideResult, packagePolicyResult] = await Promise.all([
    supabase
      .from("subscription_package_features")
      .select("feature_code,included")
      .eq("package_id", contract.package_id)
      .in("feature_code", featureCodes),
    supabase
      .from("tenant_feature_subscriptions")
      .select("feature_code,branch_id,is_enabled")
      .eq("tenant_id", tenantId)
      .in("feature_code", [...featureCodes, CUSTOM_RESTAURANT_FRANCHISE_FEATURE])
      .or(`branch_id.is.null,branch_id.eq.${branchId}`),
    supabase
      .from("subscription_packages")
      .select("code,metadata")
      .eq("id", contract.package_id)
      .maybeSingle<PackagePolicyRow>()
  ]);

  if (packageResult.error) {
    throw new Error(`plan_feature_query_failed:${packageResult.error.message}`);
  }
  if (overrideResult.error) {
    throw new Error(`feature_override_query_failed:${overrideResult.error.message}`);
  }
  if (packagePolicyResult.error) {
    throw new Error(`package_policy_query_failed:${packagePolicyResult.error.message}`);
  }

  const isCustom = String(packagePolicyResult.data?.code ?? "").toLowerCase() === "custom";
  const selectedModes = isCustom
    ? normalizeCustomPosSalesModes(metadata.sales_modes)
    : resolvePosSalesModePolicy(metadata, packagePolicyResult.data?.metadata);
  const rwSelected = isRetailWholesaleProfile(packagePolicyResult.data?.code, metadata.sales_modes);
  const salesModes = resolveRetailRuntimeModes(packagePolicyResult.data?.code, metadata.sales_modes, selectedModes);
  const packageFeatures = new Map<string, boolean>();
  for (const row of (packageResult.data ?? []) as PackageFeatureRow[]) {
    packageFeatures.set(String(row.feature_code), Boolean(row.included));
  }

  const tenantOverrides = new Map<string, boolean>();
  const branchOverrides = new Map<string, boolean>();
  for (const row of (overrideResult.data ?? []) as FeatureOverrideRow[]) {
    const featureCode = String(row.feature_code ?? "").trim();
    if (!featureCode) continue;
    if (row.branch_id) {
      branchOverrides.set(featureCode, Boolean(row.is_enabled));
    } else {
      tenantOverrides.set(featureCode, Boolean(row.is_enabled));
    }
  }

  const features = Object.fromEntries(
    featureCodes.map((feature) => {
      let enabled = packageFeatures.get(feature) ?? false;
      if (tenantOverrides.has(feature)) enabled = tenantOverrides.get(feature) ?? false;
      if (branchOverrides.has(feature)) enabled = branchOverrides.get(feature) ?? false;
      if (salesModes.dine_in && isDineInLinkedFeature(feature)) enabled = true;
      return [feature, enabled];
    })
  );

  // The grocery/general-sale mode uses the secured scanner feature.
  // Growth/Business allow IT to select this mode even when barcode_scanner_mode
  // is not included by the package feature matrix. The selected mode supplies
  // only its scanner dependency; explicit tenant/branch feature denials still win.
  if (salesModes.general_sale) {
    const branchDecision = branchOverrides.get("barcode_scanner_mode");
    const tenantDecision = tenantOverrides.get("barcode_scanner_mode");
    if (branchDecision === true || (branchDecision === undefined && tenantDecision !== false)) {
      features.barcode_scanner_mode = true;
    }
  }

  if (isCustom && salesModes.optical_retail) {
    // IT-enabled management menus unlock only their own feature; explicit
    // feature denials and backend provisioning quotas remain authoritative.
    for (const [feature, menu] of [
      ["user_management", "settings.users"],
      ["branch_management", "settings.branches"],
      ["stock_management", "more.stock"]
    ] as const) {
      if (menuPolicy[menu] === true && !tenantOverrides.has(feature) && !branchOverrides.has(feature)) {
        features[feature] = true;
      }
    }
    // Keep the sidebar in sync with the verified server-side cashier feature gate.
    // An active/trial IT-approved CUSTOM Optical contract includes core POS sales.
    // An explicit tenant/branch grant or denial must continue to win.
    if (!tenantOverrides.has("core_pos_sales") && !branchOverrides.has("core_pos_sales")) {
      features.core_pos_sales = true;
    }
    if (!tenantOverrides.has("barcode_scanner_mode") && !branchOverrides.has("barcode_scanner_mode")) {
      features.barcode_scanner_mode = true;
    }
  }
  // CUSTOM Recycling follows the same explicit IT management-menu approval as
  // Optical. Do not grant these features for ordinary packages or other CUSTOM modes.
  if (isCustom && salesModes.recycling) {
    for (const [feature,menu] of [
      ["user_management","settings.users"],
      ["branch_management","settings.branches"]
    ] as const) {
      if (hasCustomRecyclingManagementMenuGrant({
        packageCode:packagePolicyResult.data?.code,rawModes:metadata.sales_modes,
        featureCode:feature,menuEnabled:menuPolicy[menu]===true,
        explicitFeatureOverride:tenantOverrides.has(feature)||branchOverrides.has(feature)
      })) features[feature]=true;
    }
  }
  // Keep pre-entry cashier validation, actual server feature gates, and
  // the browser snapshot consistent for explicit IT-authorized CUSTOM modes.
  // Never override a denied tenant/branch feature.
  if (isCustom && (salesModes.general_sale || salesModes.optical_retail || salesModes.recycling || isCustomRestaurantCashierModeEnabled(metadata.sales_modes))) {
    for (const feature of ["core_pos_sales", "barcode_scanner_mode", "stock_management"] as const) {
      // Match hasBranchFeature(): a branch override supersedes a tenant
      // override. Any explicit override has already been applied above.
      if (tenantOverrides.has(feature) || branchOverrides.has(feature)) continue;
      if (hasCustomSalesModeFeatureGrant("custom", metadata.sales_modes, feature)) {
        features[feature] = true;
      }
    }
  }
  // Mirror the backend's exact grant, preserving every explicit feature row.
  // Do not merely remove the lock icon while the page/API still returns 403.
  if (isCustom && salesModes.general_sale && !salesModes.optical_retail && !salesModes.recycling) {
    for (const feature of ["stock_management", "receipt_reprint_history", "advanced_sales_reports", "branch_management", "user_management", "customer_facing_display"] as const) {
      if (hasCustomGroceryModuleGrant({
        packageCode: packagePolicyResult.data?.code,
        rawModes: metadata.sales_modes,
        featureCode: feature,
        menuPolicy,
        explicitFeatureDecision: packageFeatures.has(feature) || tenantOverrides.has(feature) || branchOverrides.has(feature)
      })) features[feature] = true;
    }
  }
  // Separate settings-only capability: never mark qr_table_ordering itself true.
  features.grocery_notification_settings = hasCustomGroceryNotificationSettingsGrant({
    packageCode: packagePolicyResult.data?.code,
    rawModes: metadata.sales_modes,
    menuPolicy,
    explicitFeatureDecision: packageFeatures.has("qr_table_ordering") ||
      tenantOverrides.has("qr_table_ordering") || branchOverrides.has("qr_table_ordering")
  });
  // A separate opt-in capability, not a package-wide entitlement or menu.
  // No catalog read for other stores; a missing/inactive catalog or error stays off.
  if (isCustom && isCustomRestaurantCashierModeEnabled(metadata.sales_modes) &&
      hasExplicitRestaurantGrant((overrideResult.data ?? []) as FeatureOverrideRow[], branchId)) {
    try {
      const catalog = await supabase.from("package_feature_catalog").select("is_active")
        .eq("code", CUSTOM_RESTAURANT_FRANCHISE_FEATURE).maybeSingle<{ is_active: boolean }>();
      features[CUSTOM_RESTAURANT_FRANCHISE_FEATURE] = !catalog.error && catalog.data?.is_active === true;
    } catch {
      features[CUSTOM_RESTAURANT_FRANCHISE_FEATURE] = false;
    }
  }
  const opticalMoreAccess = Object.fromEntries(
    Object.entries(OPTICAL_MORE_FEATURES).map(([key, cfg]) => [
      cfg.route,
      isCustom && salesModes.optical_retail &&
        isCustomPosMenuVisible(key, menuPolicy, true) &&
        tenantOverrides.get(cfg.feature) !== false && branchOverrides.get(cfg.feature) !== false
    ])
  );
  const retailWholesale = isRetailWholesaleProfile(packagePolicyResult.data?.code, metadata.sales_modes)
    && features.core_pos_sales === true && features.barcode_scanner_mode === true
    && isCustomPosMenuVisible("main.sales", menuPolicy, true);
  // Keep legacy engine readers working without persisting or exposing SD as
  // a second licence. Denied RW must not fall back to the ordinary SD cashier.
  const runtimeSalesModes = rwSelected && !retailWholesale ? { ...salesModes, general_sale: false } : salesModes;
  const selectedSalesModes = { ...selectedModes, general_sale: rwSelected ? false : selectedModes.general_sale, retail_wholesale: rwSelected };
  return { features, salesModes: runtimeSalesModes, selectedSalesModes, isCustom, opticalMoreAccess, retailWholesale };
}

export async function GET(request: Request) {
  try {
    const scope = await requirePosSession();
    // Explicit UI refreshes must observe IT changes to sales modes immediately.
    // The normal shared server cache is kept for the startup/background traffic.
    const forceFresh = new URL(request.url).searchParams.get("refresh") === "1";
    const loader = async () => {
      const menuPolicy = await getTenantPosMenuOverrides(scope.session.tenant_id);
      const snapshot = await loadTenantFeatureSnapshot(scope.session.tenant_id, scope.session.branch_id, menuPolicy);
      return { snapshot, menuPolicy };
    };
    const bundle = forceFresh
      ? { value: await loader() }
      : await readThroughRuntimeCache({
          key: `pos-feature-bundle:${scope.session.tenant_id}:${scope.session.branch_id}`,
          ttlMs: 60_000,
          staleIfErrorMs: 5 * 60_000,
          loaderTimeoutMs: 4_000,
          timeoutCode: "pos_feature_bundle_timeout",
          loader
        });
    const { snapshot, menuPolicy } = bundle.value;
    // Finance is fail-closed, but a transient Finance entitlement lookup must not
    // take down the unrelated sales, shift, and device menus.
    let financeAccess = false;
    if (scope.session.role === "owner") {
      try {
        financeAccess = await hasFinancePackageAccess(scope.session.tenant_id);
      } catch {
        console.warn("[pos/features] finance entitlement unavailable; withholding Finance menu");
      }
    }

    const restaurantReady = snapshot.features[CUSTOM_RESTAURANT_FRANCHISE_FEATURE] === true &&
      await restaurantCheckoutReady(scope.session.tenant_id, scope.session.branch_id);
    const response = ok({
      tenant_id: scope.session.tenant_id,
      branch_id: scope.session.branch_id,
      features: { ...snapshot.features, custom_restaurant_checkout_ready: restaurantReady },
      menu_policy: menuPolicy,
      is_custom: snapshot.isCustom,
      finance_access: financeAccess,
      is_internal_test_full: "internalTestFull" in snapshot && snapshot.internalTestFull === true,
      // sales_modes is the legacy engine view; selected_sales_modes is the actual licence view.
      sales_modes: snapshot.salesModes,
      selected_sales_modes: "selectedSalesModes" in snapshot ? snapshot.selectedSalesModes : { ...snapshot.salesModes, retail_wholesale: false },
      retail_wholesale: "retailWholesale" in snapshot && snapshot.retailWholesale === true,
      optical_more_access: "opticalMoreAccess" in snapshot ? snapshot.opticalMoreAccess : {},
      sales_modes_source: "package_metadata + tenant_subscription_contracts.metadata.sales_modes"
    });

    // Feature entitlements change infrequently. A short private browser cache cuts
    // duplicate startup/navigation reads without allowing shared/CDN caching or
    // delaying IT entitlement changes for more than a few seconds.
    response.headers.set("Cache-Control", forceFresh
      ? "private, no-store, max-age=0"
      : "private, max-age=60, stale-while-revalidate=60");
    return response;
  } catch (error) {
    if (error instanceof PosGuardError) {
      return fail(error.code, error.message, error.status);
    }
    return fail("pos_features_failed", error instanceof Error ? error.message : "Unable to load POS features.", 500);
  }
}
