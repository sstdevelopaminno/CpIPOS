import { NextResponse } from "next/server";
import { appendAuditLog } from "@/lib/audit-log";
import {
  PosGuardError,
  getTenantBranchScopeFromSession,
  requirePermission,
  requirePosSession,
  updateCachedPosSessionShift,
  withPosSessionCookie
} from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getOpticalShiftUiPolicy } from "@/lib/server/optical-shift-ui-policy";
import { resolveOpticalDailyShift, nextOpticalMidnightUtc } from "@/lib/pos-optical-daily-shift";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import { requireMobileCounterSession } from "@/lib/server/mobile-counter-pilot-guard";

function isMissingSessionShiftColumnError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const message = String(error.message ?? "").toLowerCase();
  if (message.includes("pos_sessions.shift_id") || message.includes("column shift_id")) return true;
  return message.includes("could not find the 'shift_id' column");
}

function isMissingShiftDeviceCodeColumnError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const message = String(error.message ?? "").toLowerCase();
  if (message.includes("shifts.device_code") || message.includes("column device_code")) return true;
  return message.includes("could not find the 'device_code' column");
}

function shouldUseLegacyShiftInsert(error: { message?: string } | null | undefined) {
  const message = String(error?.message ?? "").toLowerCase();
  return (
    message.includes("could not find the 'device_code' column") ||
    message.includes("could not find the 'metadata' column") ||
    message.includes("column device_code") ||
    message.includes("column metadata")
  );
}

function isUniqueViolationError(error: { code?: string; message?: string } | null | undefined) {
  return error?.code === "23505" || String(error?.message ?? "").toLowerCase().includes("duplicate key value");
}

export async function POST(request: Request) {
  try {
    const mobile = process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT === "true";
    if (mobile && (process.env.MOBILE_COUNTER_SHIFT_ENABLED !== "true" ||
        request.headers.get("origin") !== process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim() ||
        new URL(request.url).origin !== process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim())) {
      return NextResponse.json({data:null,error:{code:"mobile_shift_not_released"}},{status:403});
    }
    const scope = mobile ? (await requireMobileCounterSession()).scope : await requirePosSession();
    requirePermission(scope, "shift:open");
    const body = (await request.json().catch(() => null)) as {
      opening_cash?: number | string | null; business_mode?: string;
      fund_source?: string; fund_reference?: string; cash_count_confirmed?: boolean;
    } | null;
    const openingCashRaw = body?.opening_cash;
    const openingCash =
      openingCashRaw === undefined || openingCashRaw === null || openingCashRaw === ""
        ? null
        : Number(openingCashRaw);
    if (openingCash !== null && (!Number.isFinite(openingCash) || openingCash < 0)) {
      return NextResponse.json(
        { data: null, error: { code: "invalid_opening_cash", message: "opening_cash must be zero or positive." } },
        { status: 422 }
      );
    }

    const sessionScope = getTenantBranchScopeFromSession(scope);
    if (mobile && (!sessionScope.deviceCode || openingCash === null ||
        !Number.isSafeInteger(Math.round(openingCash * 100)) ||
        Math.abs(openingCash * 100 - Math.round(openingCash * 100)) > 0.00001 ||
        openingCash > 99_999_999.99 || body?.business_mode === "recycling")) {
      return NextResponse.json({data:null,error:{code:"mobile_shift_invalid"}},{status:422});
    }
    const recyclingRequested = body?.business_mode === "recycling";
    const recyclingEnabled = await isAuthorizedRecyclingTenant(sessionScope.tenantId);
    const fundSource=String(body?.fund_source??"").trim();
    const fundReference=String(body?.fund_reference??"").trim();
    if(recyclingRequested){
      // References are audit hints only: the opening cash must have been
      // physically counted. Never auto-withdraw from a bank or create GL entries.
      if(!["counted_cash","withdrawn_cash"].includes(fundSource) ||
         body?.cash_count_confirmed!==true || openingCash===null ||
         !Number.isSafeInteger(Math.round(openingCash*100)) ||
         Math.abs(openingCash*100-Math.round(openingCash*100))>0.00001 ||
         openingCash>99_999_999.99 ||
         fundReference.length>80 || /[\r\n]/.test(fundReference) ||
         (fundSource==="withdrawn_cash"&&fundReference.length<3)){
        return NextResponse.json({data:null,error:{code:"recycling_fund_not_confirmed",
          message:"กรุณานับเงินสดที่ได้รับจริง ยืนยันยอด และระบุเลขที่หลักฐานการเบิกเงินเมื่อใช้เงินสดที่เบิกจากบัญชี"}},{status:422});
      }
    }
    if (recyclingRequested && !recyclingEnabled) {
      return NextResponse.json({data:null,error:{code:"recycling_shift_not_authorized",
        message:"CUSTOM Recycling entitlement is not active."}},{status:403});
    }
    if (!recyclingRequested && recyclingEnabled) {
      return NextResponse.json({data:null,error:{code:"recycling_general_shift_disabled",
        message:"ร้าน CUSTOM Recycling ใช้กะรายวันเท่านั้น ห้ามเปิดกะ POS ทั่วไปจากระบบต่อกะเวลา 13:00/18:00"}},{status:409});
    }
    const opticalShift=await getOpticalShiftUiPolicy(sessionScope.tenantId);
    if (mobile && (opticalShift.enabled || recyclingEnabled)) {
      return NextResponse.json({data:null,error:{code:"mobile_shift_mode_denied"}},{status:403});
    }
    if (recyclingRequested && opticalShift.enabled) {
      return NextResponse.json({data:null,error:{code:"recycling_optical_shift_conflict",
        message:"Cannot auto-open a Recycling shift on an Optical daily-shift terminal."}},{status:409});
    }
    if(opticalShift.enabled && (!opticalShift.timeZone||!opticalShift.country)) {
      return NextResponse.json({data:null,error:{code:"optical_daily_shift_policy_incomplete",message:"IT must configure Optical store timezone and country."}},{status:409});
    }
    const supabase = getSupabaseServiceClient();

    type OpenShiftSummary = {
      id: string;
      status: string;
      opened_at: string;
      opening_cash: number | null;
      device_code: string | null;
    };

    async function findExistingOpenShift() {
      let existingQuery = supabase
        .from("shifts")
        .select("id,status,opened_at,opening_cash,device_code")
        .eq("tenant_id", sessionScope.tenantId)
        .eq("branch_id", sessionScope.branchId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(1);
      if (sessionScope.deviceCode) {
        existingQuery = existingQuery.eq("device_code", sessionScope.deviceCode);
      } else if (recyclingRequested) {
        existingQuery = existingQuery.is("device_code", null);
      }
      let { data, error } = await existingQuery.maybeSingle<OpenShiftSummary>();
      if (!mobile && !recyclingRequested && isMissingShiftDeviceCodeColumnError(error)) {
        const fallbackExisting = await supabase
          .from("shifts")
          .select("id,status,opened_at,opening_cash")
          .eq("tenant_id", sessionScope.tenantId)
          .eq("branch_id", sessionScope.branchId)
          .eq("status", "open")
          .order("opened_at", { ascending: false })
          .limit(1)
          .maybeSingle<Omit<OpenShiftSummary, "device_code">>();
        data = fallbackExisting.data ? { ...fallbackExisting.data, device_code: null } : null;
        error = fallbackExisting.error;
      }
      return { data: data ?? null, error };
    }

    async function bindSessionToShift(shiftId: string) {
      if (mobile) {
        const shift = await supabase.from("shifts").select("id").eq("id",shiftId)
          .eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id)
          .eq("device_code",scope.session.device_code!).eq("status","open").maybeSingle();
        if (shift.error || !shift.data) return NextResponse.json({data:null,error:{code:"mobile_counter_shift_mismatch"}},{status:409});
        const bound = await supabase.from("pos_sessions").update({shift_id:shiftId})
          .eq("id",scope.session.id).eq("tenant_id",scope.session.tenant_id)
          .eq("branch_id",scope.session.branch_id).eq("device_id",scope.session.device_id!)
          .eq("device_code",scope.session.device_code!).eq("status","active")
          .gt("expires_at",new Date().toISOString()).select("id").maybeSingle();
        if (bound.error || !bound.data) return NextResponse.json({data:null,error:{code:"session_update_failed"}},{status:409});
        updateCachedPosSessionShift(scope.session.id,shiftId);
        return null;
      }
      const { error } = await supabase.from("pos_sessions").update({ shift_id: shiftId }).eq("id", scope.session.id);
      if (error && !isMissingSessionShiftColumnError(error)) {
        return NextResponse.json(
          { data: null, error: { code: "session_update_failed", message: error.message } },
          { status: 500 }
        );
      }
      updateCachedPosSessionShift(scope.session.id, shiftId);
      return null;
    }

    async function reuseExistingShift(existingOpenShift: OpenShiftSummary) {
      if (mobile && existingOpenShift.device_code !== sessionScope.deviceCode) {
        return NextResponse.json({data:null,error:{code:"mobile_counter_shift_mismatch"}},{status:409});
      }
      // In a concurrent unique-constraint race, never bind a recycled session
      // to a generic shift (or vice versa) without re-checking persisted mode.
      const identity = await supabase.from("shifts").select("metadata")
        .eq("id", existingOpenShift.id).eq("tenant_id", sessionScope.tenantId)
        .eq("branch_id", sessionScope.branchId).eq("status", "open").maybeSingle();
      if (identity.error || !identity.data) {
        return NextResponse.json({data:null,error:{code:"shift_mode_lookup_failed",
          message:"ไม่สามารถยืนยันประเภทกะที่เปิดอยู่ได้"}},{status:503});
      }
      const activeMode = (identity.data.metadata as Record<string,unknown>|null)?.business_shift_mode;
      if ((recyclingRequested && activeMode !== "recycling_daily") ||
          (!recyclingRequested && activeMode === "recycling_daily")) {
        return NextResponse.json({data:null,error:{code:"recycling_shift_mode_conflict",
          message:"พบกะคนละประเภทในเครื่องนี้ กรุณาตรวจสอบรายการก่อนดำเนินการ"}},{status:409});
      }
      if (recyclingRequested) {
        const cutoff = nextOpticalMidnightUtc(new Date(existingOpenShift.opened_at), "Asia/Bangkok");
        if (!cutoff || Date.now() >= cutoff.getTime()) {
          return NextResponse.json({data:null,error:{code:"recycling_previous_day_shift_pending_close",
            message:"กะ Recycling จากวันก่อนยังรอปิดและตรวจสอบยอด"}},{status:409});
        }
      }
      const bindErrorResponse = await bindSessionToShift(existingOpenShift.id);
      if (bindErrorResponse) return bindErrorResponse;
      const response = NextResponse.json(
        {
          data: {
            shift: existingOpenShift,
            session_shift_id: existingOpenShift.id,
            reused_existing_shift: true
          },
          error: null
        },
        { status: 200 }
      );
      return withPosSessionCookie(response, scope.session.id);
    }

    const existingLookup = await findExistingOpenShift();
    if (existingLookup.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_query_failed", message: existingLookup.error.message } },
        { status: 500 }
      );
    }
    if (existingLookup.data) {
      const metaResult = await supabase.from("shifts").select("metadata")
        .eq("id",existingLookup.data.id).eq("tenant_id",sessionScope.tenantId)
        .eq("branch_id",sessionScope.branchId).maybeSingle();
      if(metaResult.error || !metaResult.data)
        return NextResponse.json({data:null,error:{code:"shift_metadata_unavailable",
          message:"Cannot verify shift business mode."}},{status:503});
      const oldMode=(metaResult.data.metadata as Record<string,unknown>|null)?.business_shift_mode;
      if (recyclingRequested && oldMode!=="recycling_daily") {
        return NextResponse.json({data:null,error:{code:"recycling_existing_legacy_shift_requires_review",
          message:"An ordinary POS shift is still open on this terminal; close and reconcile it before opening Recycling."}},{status:409});
      }
      if (!recyclingRequested && oldMode==="recycling_daily") {
        return NextResponse.json({data:null,error:{code:"recycling_shift_not_general_pos",
          message:"Recycling shift cannot be reused for ordinary POS sales."}},{status:409});
      }
      if (recyclingRequested) {
        const cutoff=nextOpticalMidnightUtc(new Date(existingLookup.data.opened_at),"Asia/Bangkok");
        if(!cutoff || Date.now()>=cutoff.getTime())
          return NextResponse.json({data:null,error:{code:"recycling_previous_day_shift_pending_close",
            message:"Yesterday's Recycling shift is pending the midnight close worker; retry after its reconciliation."}},{status:409});
      }
      if(opticalShift.enabled && opticalShift.country && opticalShift.timeZone) {
        const {data:old,error:oldError}=await supabase.from("shifts")
          .select("metadata").eq("id",existingLookup.data.id)
          .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId).maybeSingle();
        if(oldError||!old || (old.metadata as Record<string,unknown>|null)?.business_shift_mode!=="optical_daily") {
          return NextResponse.json({data:null,error:{code:"optical_existing_legacy_shift_requires_review",
            message:"Existing legacy shift requires manager close/reconciliation before a daily Optical shift can open."}},{status:409});
        }
        const day=resolveOpticalDailyShift({openedAt:existingLookup.data.opened_at,
          country:opticalShift.country,approvedTimeZone:opticalShift.timeZone});
        if(!day||Date.now()>=day.cutoffAt.getTime()) {
          return NextResponse.json({data:null,error:{code:"optical_existing_overdue_shift_requires_close",
            message:"Previous Optical business day is overdue; close/reconcile that shift before opening a new one."}},{status:409});
        }
      }
      return reuseExistingShift(existingLookup.data);
    }

    // A previously closed Recycling shift is history, not a lock. The
    // existing-open lookup and unique partial indexes protect concurrent opens.
    // Only an explicit authenticated request with counted cash reaches here.
    const createResult = await supabase
      .from("shifts")
      .insert({
        tenant_id: sessionScope.tenantId,
        branch_id: sessionScope.branchId,
        device_code: sessionScope.deviceCode,
        opened_by: sessionScope.userId,
        status: "open",
        opening_cash: openingCash,
        metadata: {
          opened_via: "pos_session_gate",
          session_id: scope.session.id,
          ...(opticalShift.enabled ? {business_shift_mode:"optical_daily",optical_timezone:opticalShift.timeZone,
            optical_country:opticalShift.country,optical_currency:opticalShift.currency}: {}),
          ...(recyclingRequested ? {business_shift_mode:"recycling_daily",recycling_timezone:"Asia/Bangkok",
            cash_count_required:true, opened_via:"recycling_shift_menu",
            ...(fundSource?{
              recycling_fund_source:fundSource,recycling_fund_reference:fundReference||null,
              recycling_cash_count_confirmed:true,
              recycling_finance_link_status:"reference_only_pending_accounting_reconciliation"
            }:{})
          } : {})
        }
      })
      .select("id,status,opened_at,opening_cash,device_code")
      .single<{ id: string; status: string; opened_at: string; opening_cash: number | null; device_code: string | null }>();

    let createdShift = createResult.data
      ? {
          ...createResult.data,
          device_code: createResult.data.device_code ?? null
        }
      : null;
    let createError = createResult.error;

    if (!mobile && (isMissingShiftDeviceCodeColumnError(createResult.error) || shouldUseLegacyShiftInsert(createResult.error))) {
      // Do not create an untagged Optical shift if the old DB lacks metadata.
      if(recyclingRequested) return NextResponse.json({data:null,error:{code:"recycling_shift_metadata_required",
        message:"Recycling daily shifts require the metadata-enabled shift schema."}},{status:409});
      if(opticalShift.enabled) return NextResponse.json({data:null,error:{code:"optical_shift_metadata_required",message:"Optical shift requires the metadata-enabled shifts schema."}},{status:409});
      const legacyCreateResult = await supabase
        .from("shifts")
        .insert({
          tenant_id: sessionScope.tenantId,
          branch_id: sessionScope.branchId,
          opened_by: sessionScope.userId,
          status: "open",
          opening_cash: openingCash ?? 0
        })
        .select("id,status,opened_at,opening_cash")
        .single<{ id: string; status: string; opened_at: string; opening_cash: number | null }>();
      createdShift = legacyCreateResult.data ? { ...legacyCreateResult.data, device_code: null } : null;
      createError = legacyCreateResult.error;
    }

    if (isUniqueViolationError(createError)) {
      const conflictLookup = await findExistingOpenShift();
      if (conflictLookup.data) {
        return reuseExistingShift(conflictLookup.data);
      }
    }

    if (createError || !createdShift) {
      return NextResponse.json(
        { data: null, error: { code: "shift_open_failed", message: createError?.message ?? "Unable to open shift." } },
        { status: 500 }
      );
    }

    const bindErrorResponse = await bindSessionToShift(createdShift.id);
    if (bindErrorResponse) return bindErrorResponse;

    void appendAuditLog({
      tenantId: sessionScope.tenantId,
      branchId: sessionScope.branchId,
      actorUserId: sessionScope.userId,
      actorRole: sessionScope.role as "owner" | "manager" | "staff" | "accountant",
      action: "pos_shift_opened",
      targetTable: "shifts",
      targetId: createdShift.id,
      metadata: {
        opening_cash: createdShift.opening_cash,
        ...(recyclingRequested?{
          fund_source:fundSource||null,
          fund_reference:fundReference||null,
          finance_link_status:"reference_only_pending_accounting_reconciliation"
        }:{}),
        device_code: createdShift.device_code,
        pos_session_id: scope.session.id
      }
    });

    // A print failure must not turn a committed shift into a failed mutation.
    const rwPrintStatus = mobile ? "not_enabled" : opticalShift.enabled ? await (async()=>{
      try{
        const {tryOpticalShiftTransition}=await import("@/lib/printing/optical-shift-print-service");
        const {opticalRuntimeFromHeader}=await import("@/lib/printing/optical-runtime-printer-binding");
        return await tryOpticalShiftTransition({auth:{tenantId:sessionScope.tenantId,branchId:sessionScope.branchId,userId:sessionScope.userId,branchRole:sessionScope.role as "owner"|"manager"|"staff"|"accountant",platformRole:"tenant_user"},shiftId:createdShift.id,deviceCode:scope.session.device_code,runtime:opticalRuntimeFromHeader(request.headers.get("x-optical-print-runtime")),kind:"open",requestId:"auto-first",autoFirst:true});
      }catch{return "unknown" as const;}
    })() : !recyclingRequested && !opticalShift.enabled ? await (async () => {
      try {
        const { queueRwShiftTransition } = await import("@/lib/printing/routed-print-service");
        return await queueRwShiftTransition({auth:{tenantId:sessionScope.tenantId,branchId:sessionScope.branchId,userId:sessionScope.userId,branchRole:sessionScope.role as "owner"|"manager"|"staff"|"accountant",platformRole:"tenant_user"},shiftId:createdShift.id,runtimeDeviceCode:scope.session.device_code,session:scope.session,kind:"open",operator:scope.user.full_name,allowMain:true});
      } catch { return "unknown"; }
    })() : "not_enabled";
    const response = NextResponse.json(
      {
        data: {
          ...(rwPrintStatus !== "not_enabled" ? {rw_shift_print_status:rwPrintStatus} : {}),
          shift: createdShift,
          session_shift_id: createdShift.id
        },
        error: null
      },
      { status: 201 }
    );
    return withPosSessionCookie(response, scope.session.id);
  } catch (error) {
    if (error instanceof PosGuardError) {
      return NextResponse.json({ data: null, error: { code: error.code, message: error.message } }, { status: error.status });
    }
    return NextResponse.json(
      { data: null, error: { code: "pos_shift_open_failed", message: error instanceof Error ? error.message : "Unknown error." } },
      { status: 500 }
    );
  }
}
