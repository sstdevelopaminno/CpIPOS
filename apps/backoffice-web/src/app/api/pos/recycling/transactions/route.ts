import { fail, ok } from "@/lib/http";
import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { PosGuardError, requireActiveShift, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import {parseRecyclingDocumentTime} from "@/lib/recycling-document-time";
import {canManageRecyclingCashierDate,recyclingCashierDateReady} from "@/lib/server/recycling-cashier-date-service";
import { nextOpticalMidnightUtc } from "@/lib/pos-optical-daily-shift";

type TransactionPayload = {
  request_id?: unknown;
  direction?: unknown;
  settlement?: unknown;
  counterparty_name?: unknown;
  lines?: unknown;
  document_time?: unknown;
  document_reason?: unknown;
};

import { UUID, readLine, isRecyclingDirection, isRecyclingSettlement } from "@/lib/recycling-transaction-input";

export async function POST(request: Request) {
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "sale:create");
    await requireTenantFeature(scope.session.tenant_id, "core_pos_sales", scope.session.branch_id);
    if (!await isAuthorizedRecyclingTenant(scope.session.tenant_id)) {
      return fail("recycling_not_authorized", "This tenant does not have the active CUSTOM Recycling entitlement.", 403);
    }
    // A reviewed migration alone does not authorize new financial writes.
    // Deliberately fail closed until independent UAT, finance reconciliation
    // and a controlled release enable the write path.
    if (process.env.RECYCLING_TRANSACTION_WRITES_ENABLED !== "1") {
      return fail("recycling_uat_only",
        "Recycling transaction writes are disabled pending accounting UAT. No transaction was recorded.", 503);
    }
    const { shift } = await requireActiveShift(scope);
    // The server-side shift row is authoritative. Recycling never posts into
    // a general POS shift and never posts into yesterday's open shift even if
    // the minute-based close worker is still running.
    const verifiedShift=await getSupabaseServiceClient().from("shifts")
      .select("opened_at,metadata,status")
      .eq("id",shift.id).eq("tenant_id",scope.session.tenant_id)
      .eq("branch_id",scope.session.branch_id).maybeSingle();
    if(verifiedShift.error || !verifiedShift.data) {
      return fail("recycling_shift_verification_unavailable","Unable to verify Recycling shift.",503);
    }
    if(verifiedShift.data.status!=="open" ||
        (verifiedShift.data.metadata as Record<string,unknown>|null)?.business_shift_mode!=="recycling_daily"){
      return fail("recycling_shift_mode_required","กรุณาเปิดกะ CUSTOM Recycling แยกจากโหมดขายทั่วไป",409);
    }
    const cutoff=nextOpticalMidnightUtc(new Date(verifiedShift.data.opened_at),"Asia/Bangkok");
    if(!cutoff || Date.now()>=cutoff.getTime()){
      return fail("recycling_shift_daily_cutoff","กะของเมื่อวานสิ้นสุดแล้ว กำลังรอสรุปและเปิดกะวันใหม่",409);
    }
    const raw = await request.json().catch(() => null) as TransactionPayload | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        typeof raw.request_id !== "string" || !UUID.test(raw.request_id) ||
        !isRecyclingDirection(raw.direction) ||
        !isRecyclingSettlement(raw.settlement)) {
      return fail("invalid_recycling_transaction", "Invalid transaction request.", 422);
    }
    if (raw.settlement === "bank_transfer") {
      return fail("recycling_bank_transfer_verification_required",
        "Bank transfers require a verified transfer record and independent reconciliation; no transaction was posted.", 409);
    }
    // Empty customer/supplier is allowed for walk-in counter purchases.
    // Keep the server's atomic posting contract non-empty and print "-" on receipts.
    const enteredName=typeof raw.counterparty_name==="string" ? raw.counterparty_name.trim() : "";
    const counterparty=enteredName || "-";
    if (counterparty.length>240) {
      return fail("counterparty_too_long","Customer/supplier name is too long.",422);
    }
    if (!Array.isArray(raw.lines) || raw.lines.length < 1 || raw.lines.length > 100) {
      return fail("invalid_recycling_lines", "Cart must contain 1–100 line items.", 422);
    }
    const lines = raw.lines.map(readLine);
    if (lines.some((line) => line === null)) {
      return fail("invalid_recycling_line", "Invalid barcode, quantity, unit or expected price.", 422);
    }
    const hasOverride=raw.document_time!==undefined||raw.document_reason!==undefined;
    const documentAt=hasOverride?parseRecyclingDocumentTime(raw.document_time,new Date()):null;
    const documentReason=typeof raw.document_reason==="string"?raw.document_reason.trim():"";
    if(hasOverride){
      if(!recyclingCashierDateReady()||!["owner","manager"].includes(scope.session.role)||!await canManageRecyclingCashierDate(scope.session.tenant_id,scope.session.branch_id,scope.session.user_id))return fail("recycling_cashier_date_disabled","ไม่มีสิทธิ์หรือระบบเปลี่ยนวันเวลายังไม่เปิดใช้งาน",403);
      if(!documentAt||documentReason.length<10||documentReason.length>500)return fail("recycling_correction_invalid","วันเวลาหรือเหตุผลไม่ถูกต้อง",422);
    }
    const db = getSupabaseServiceClient();
    // Atomic RPC is the ONLY path for posting a purchase/sale. It prices from
    // the server-side catalog, locks stock, records documents and balances its
    // accounting subledger in the same Postgres transaction.
    // Use the installed VAT-aware atomic RPC for every transaction. It applies
    // VAT only for a configured sale and requires an active verified issuer
    // and the correct chart. Never fall back to the legacy untaxed RPC.
    const args = {
      p_tenant_id: scope.session.tenant_id,
      p_branch_id: scope.session.branch_id,
      p_shift_id: shift.id,
      p_user_id: scope.session.user_id,
      p_request_id: raw.request_id,
      p_direction: raw.direction,
      p_settlement: raw.settlement,
      p_counterparty_name: counterparty,
      p_lines: lines
    };
    const {data,error}=hasOverride?await db.rpc("recycling_post_transaction_with_document_time",{...args,p_document_at:documentAt,p_reason:documentReason}):await db.rpc("recycling_post_transaction_vat",args);
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") {
        return fail("recycling_migration_required",
          "ระบบบันทึกธุรกรรม Recycling ไม่พร้อมใช้งาน ยังไม่มีการบันทึกบิล", 503);
      }
      // Preserve the exact server-side financial refusal: never bypass the
      // cash-drawer guard or fabricate opening cash to make a purchase pass.
      const safeCodes = [
        "recycling_cash_drawer_insufficient",
        "recycling_shift_opening_cash_invalid",
        "recycling_mixed_legacy_shift_requires_reconciliation",
        "recycling_request_key_reused",
        "recycling_stock_insufficient","recycling_price_changed_refresh_cart",
        "recycling_price_missing","recycling_shift_closed","recycling_contract_not_authorized",
        "recycling_subscription_inactive","recycling_line_amount_too_small",
        "recycling_unit_mismatch","recycling_product_not_found","recycling_counterparty_required",
        "recycling_branch_invalid","recycling_user_not_in_branch",
        "recycling_below_gram_precision","recycling_invalid_line","recycling_invalid_unit",
        "recycling_quantity_must_be_positive","recycling_piece_must_be_whole",
        "recycling_line_amount_too_small","recycling_ledger_not_balanced",
        "recycling_vat_registration_not_verified",
        "recycling_vat_account_not_ready",
        "recycling_vat_settings_invalid",
        "recycling_vat_settings_unsupported",
        "recycling_tax_snapshot_immutable",
        "recycling_cashier_date_disabled","recycling_correction_invalid","recycling_correction_forbidden",
        "recycling_correction_requires_adjustment","recycling_correction_period_locked","recycling_correction_conflict","recycling_correction_unavailable"
      ];
      const matched = safeCodes.find(code => error.message.includes(code));
      if (matched) return fail(matched, matched, 409);
      console.error("[recycling-post] transaction rejected", { code: error.code });
      return fail("recycling_post_failed",
        "บันทึกใบรับซื้อ–ขายออกไม่สำเร็จ กรุณาตรวจสอบกะ ยอดเงินสด และแจ้งฝ่าย IT พร้อมรหัส recycling_post_failed โดยยังไม่มีการบันทึกบิล", 500);
    }
    return ok({ transaction: data, display_confirmed_at: new Date().toISOString() });
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof FeatureGateError) {
      return fail(error.code, error.message, error.status);
    }
    return fail("recycling_post_failed", "Unable to record the transaction.", 500);
  }
}
