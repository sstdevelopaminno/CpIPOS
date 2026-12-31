import { appendAuditLog } from "@/lib/audit-log";
import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePosSessionForNonSaleRecovery } from "@/lib/pos-session-guard";
import { getPreparedCustomPaymentAmount } from "@/lib/prepared-custom-payment";
import { loadPosSubscriptionCenter, SUBSCRIPTION_SLIP_BUCKET } from "@/lib/services/pos-subscription-center-service";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { dispatchSupportPush } from "@/lib/services/support-chat/support-push";
import { scanSubscriptionSlip, type SubscriptionSlipScanResult } from "@/lib/payments/subscription-slip-ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SLIP = 4 * 1024 * 1024;
const FILE_TYPES: Record<string,string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"
};

function str(value: FormDataEntryValue | null, max: number): string {
  return typeof value === "string" ? value.trim().slice(0,max) : "";
}
function actualMime(buffer: Buffer): string | null {
  if (buffer.length >= 4 && buffer.subarray(0,4).toString("ascii") === "%PDF") return "application/pdf";
  if (buffer.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0]===255 && buffer[1]===216 && buffer[2]===255) return "image/jpeg";
  if (buffer.length >= 12 && buffer.subarray(0,4).toString("ascii")==="RIFF"
    && buffer.subarray(8,12).toString("ascii")==="WEBP") return "image/webp";
  return null;
}

export async function POST(request: Request) {
  try {
    const scope = await requirePosSessionForNonSaleRecovery();
    if (scope.session.role !== "owner") {
      return fail("owner_required","Only the store owner can submit subscription requests.",403);
    }
    const length = Number(request.headers.get("content-length") || 0);
    if (length > MAX_SLIP + 12000) return fail("upload_too_large","Evidence must be no larger than 4 MB.",413);
    const form = await request.formData().catch(() => null);
    if (!form) return fail("invalid_form","Unable to read renewal request.",422);
    const requestKey = str(form.get("request_key"),40);
    if (!UUID.test(requestKey)) return fail("request_key_invalid","A valid request identifier is required.",422);
    const kind = str(form.get("kind"),24);
    if (!["renewal_intent","payment_notice","custom_quote_request","ai_addon_payment"].includes(kind)) {
      return fail("invalid_kind","Select a valid subscription request.",422);
    }
    const desiredPackage = str(form.get("package_id"),50);
    const billingInterval = str(form.get("billing_interval"),12);
    const isAiAddon = kind === "ai_addon_payment";
    const isPayment = kind === "payment_notice" || isAiAddon;
    if (!["monthly","yearly"].includes(billingInterval)) return fail("invalid_interval","Choose a billing interval.",422);

    const db = getPrimarySupabaseServiceClient();
    type PendingRequest = {id:string;tenant_id:string;status:string;requested_package_id:string|null;
      amount_reported:number|null;evidence_url:string|null;metadata:Record<string,unknown>|null};
    const idempotent = await db.from("tenant_subscription_payment_requests")
      .select("id,tenant_id,status,requested_package_id,amount_reported,evidence_url,metadata")
      .eq("id",requestKey).maybeSingle<PendingRequest>();
    if (idempotent.error) throw new Error("Unable to check existing subscription request.");
    const existingById = idempotent.data;
    if (existingById?.tenant_id && existingById.tenant_id !== scope.session.tenant_id) {
      return fail("request_conflict","Request identifier conflicts with another store.",409);
    }
    const upgradingRenewal = Boolean(existingById && kind==="payment_notice" &&
      ["pending","under_review"].includes(existingById.status) &&
      existingById.metadata?.kind==="renewal_intent" && !existingById.evidence_url);
    const completingItPreparedPayment = Boolean(existingById && kind==="payment_notice" &&
      ["pending","under_review"].includes(existingById.status) &&
      existingById.metadata?.kind==="payment_notice" &&
      (existingById.metadata?.source==="it_tenant_control" ||
       existingById.metadata?.source==="it_custom_agreement") &&
      !existingById.evidence_url && existingById.amount_reported == null);
    const upgrading = upgradingRenewal || completingItPreparedPayment;
    if (existingById && !upgrading) {
      return ok({ id:existingById.id, status:existingById.status, already_submitted:true });
    }

    const snapshot = await loadPosSubscriptionCenter(scope.session.tenant_id);
    if (snapshot.contract.is_internal_demo) return fail("internal_demo","Internal demo stores are not charged for subscriptions.",422);
    const canonicalDue = snapshot.billing_due;
    if (!isAiAddon && kind === "payment_notice" && canonicalDue?.support_required) {
      return fail("subscription_support_required","รอบนี้ไม่สามารถชำระด้วยตนเองได้ กรุณาติดต่อ Support เพื่อให้ฝ่าย IT ตรวจสอบ",423);
    }
    // A pending renewal itself disables self-service checkout in the canonical due
    // state. Permit evidence upload ONLY to that exact existing open request; this
    // does not permit a new request, change its package, or bypass Support lock.
    const completingCanonicalOpenRequest = upgrading &&
      canonicalDue?.open_request_id === requestKey &&
      ["pending", "under_review"].includes(canonicalDue?.open_request_status ?? "");
    if (!isAiAddon && kind === "payment_notice" &&
      canonicalDue?.self_service_payment_allowed === false && !completingCanonicalOpenRequest) {
      return fail("subscription_self_service_locked","การชำระด้วยตนเองถูกปิดสำหรับสถานะรอบบิลปัจจุบัน กรุณาติดต่อ Support",423);
    }
    const target = snapshot.packages.find(item=>item.id===desiredPackage);
    if (!target) return fail("package_unavailable","Choose an available subscription package.",422);
    const isCustomTarget = target.contact_sales === true || target.quota_mode === "custom" || target.code === "custom";
    if (isAiAddon) {
      if (target.id !== snapshot.contract.package_id) {
        return fail("ai_addon_current_package_required","AI Add-on must match the store's current package.",422);
      }
      if (!target.ai_addon_available || !target.ai_addon_monthly_price || target.ai_addon_monthly_price <= 0) {
        return fail("ai_addon_unavailable","This package does not have an AI Add-on configured by IT.",422);
      }
      if (!target.ai_addon_monthly_requests && !target.ai_addon_monthly_tokens && !target.ai_addon_monthly_cost_usd) {
        return fail("ai_addon_quota_missing","IT has not configured quota for this AI Add-on.",422);
      }
    }
    if (!isAiAddon && kind === "custom_quote_request" && !isCustomTarget) {
      return fail("custom_package_required","CUSTOM request can only target the CUSTOM package.",422);
    }
    if (!isAiAddon && isCustomTarget && kind === "renewal_intent") {
      return fail("custom_requires_it_agreement","CUSTOM must be requested first so IT can agree the price and limits.",422);
    }
    if (!isAiAddon && isCustomTarget && kind === "payment_notice" && !completingItPreparedPayment) {
      return fail("custom_requires_it_agreement","Wait for IT to approve the CUSTOM terms before sending payment evidence.",409);
    }
    // An IT-prepared current CUSTOM invoice must agree with canonical billing.
    // This never opens a new self-service payment or changes the sales gate.
    if (completingItPreparedPayment && isCustomTarget && target.id === snapshot.contract.package_id) {
      const prepared = snapshot.requests.find(row => row.id === requestKey);
      if (!completingCanonicalOpenRequest ||
          getPreparedCustomPaymentAmount(prepared, canonicalDue, snapshot.contract.package_id) === null) {
        return fail("custom_payment_amount_unverified","ยังตรวจสอบยอดชำระของรายการนี้ไม่ได้ กรุณาติดต่อฝ่าย IT ก่อนโอนเงิน",409);
      }
    }
    if (!isAiAddon && kind !== "custom_quote_request" && billingInterval === "yearly" && !target.yearly_price &&
      !(target.id === snapshot.contract.package_id && snapshot.contract.billing_interval === "yearly" && snapshot.contract.amount_per_cycle)) {
      return fail("yearly_unavailable","Annual price is not configured for this package.",422);
    }

    const existing = await db.from("tenant_subscription_payment_requests").select("id")
      .eq("tenant_id",scope.session.tenant_id).in("status",["pending","under_review"])
      .limit(1).maybeSingle<{id:string}>();
    if (existing.error) throw new Error("Unable to check open requests.");
    if (existing.data && (!upgrading || existing.data.id!==requestKey)) {
      return fail("open_request_exists","This store already has an open subscription request.",409);
    }
    if (upgrading && (existingById?.requested_package_id!==target.id ||
      existingById.metadata?.billing_interval!==billingInterval)) {
      return fail("renewal_selection_locked","Use the package and interval from your pending request.",409);
    }

    const canonicalCurrentAmount = canonicalDue && (canonicalDue.payable_now || completingCanonicalOpenRequest)
      ? Number(canonicalDue.outstanding > 0 ? canonicalDue.outstanding : canonicalDue.amount_due)
      : null;
    let expected = isAiAddon
      ? target.ai_addon_monthly_price
      : kind === "custom_quote_request"
        ? null
        : kind === "payment_notice" &&
            target.id===snapshot.contract.package_id &&
            billingInterval === snapshot.contract.billing_interval &&
            Number.isFinite(canonicalCurrentAmount) &&
            Number(canonicalCurrentAmount) > 0
          ? Number(canonicalCurrentAmount)
          : target.id===snapshot.contract.package_id && billingInterval === snapshot.contract.billing_interval
            ? snapshot.contract.amount_per_cycle
            : billingInterval==="yearly" ? target.yearly_price : target.monthly_price;
    // IT-approved per-store promotions affect only the existing package/interval
    // and the exact renewal start date. Never discount an AI addon or a changed package.
    if (!upgrading && !isAiAddon && kind !== "custom_quote_request" &&
        target.id === snapshot.contract.package_id &&
        billingInterval === snapshot.contract.billing_interval &&
        snapshot.contract.amount_per_cycle != null) {
      const quoteStart = canonicalDue?.next_period_start ||
        new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
      const quote = await db.rpc("tenant_discount_quote",{
        p_tenant_id:scope.session.tenant_id,p_package_id:target.id,
        p_start_date:quoteStart,p_base_amount:snapshot.contract.amount_per_cycle
      });
      if (quote.error) throw new Error("subscription_discount_quote_failed:" + quote.error.message);
      const priced = Number((quote.data as {amount_due?:number}|null)?.amount_due);
      // An open canonical invoice remains authoritative when collecting its slip.
      if (!(kind === "payment_notice" && Number.isFinite(canonicalCurrentAmount) && Number(canonicalCurrentAmount)>0) &&
          Number.isFinite(priced) && priced>0) expected=priced;
    }
    if (isPayment && !snapshot.issuer.account_number && !snapshot.issuer.promptpay_id) {
      return fail("receiving_account_not_configured","Company receiving account is not configured. Contact Support.",422);
    }

    const note = str(form.get("note"),500);
    const expectedForScanRaw = upgrading ? existingById?.metadata?.expected_amount ?? expected : expected;
    const expectedForScan = expectedForScanRaw == null || !Number.isFinite(Number(expectedForScanRaw))
      ? null
      : Number(expectedForScanRaw);

    const evidence = form.get("slip");
    let filePath: string | null = null;
    let fileBuffer: Buffer | null = null;
    let fileMime: "image/jpeg" | "image/png" | "image/webp" | null = null;
    let slipScan: SubscriptionSlipScanResult | null = null;
    if (isPayment) {
      if (!(evidence instanceof File) || evidence.size<=0 || evidence.size>MAX_SLIP || !FILE_TYPES[evidence.type]) {
        return fail("slip_required","แนบสลิป JPG, PNG หรือ WebP ขนาดไม่เกิน 4 MB",422);
      }
      fileBuffer=Buffer.from(await evidence.arrayBuffer());
      const detectedMime=actualMime(fileBuffer);
      if (!detectedMime || detectedMime !== evidence.type || !FILE_TYPES[detectedMime]) {
        return fail("slip_type_invalid","ไฟล์สลิปไม่ตรงกับชนิดไฟล์ที่ระบุ",422);
      }
      fileMime = detectedMime as "image/jpeg" | "image/png" | "image/webp";
      filePath = scope.session.tenant_id + "/" + requestKey + "/slip." + FILE_TYPES[fileMime];
      slipScan = await scanSubscriptionSlip({
        buffer: fileBuffer,
        mimeType: fileMime,
        expectedAmount: expectedForScan,
        expectedPayeeName: snapshot.issuer.account_name || snapshot.issuer.name || "",
        expectedAccountNumber: snapshot.issuer.account_number || "",
        expectedPromptPayId: snapshot.issuer.promptpay_id || ""
      });
    }

    const amountReported = isPayment && slipScan?.parsed.amount != null
      && Number.isFinite(slipScan.parsed.amount) && slipScan.parsed.amount > 0
      && slipScan.parsed.amount <= 10_000_000
      ? Math.round(slipScan.parsed.amount * 100) / 100
      : null;

    if (filePath && fileBuffer && fileMime) {
      const upload=await db.storage.from(SUBSCRIPTION_SLIP_BUCKET).upload(filePath,fileBuffer,{
        contentType:fileMime,cacheControl:"0",upsert:false
      });
      if (upload.error) {
        console.error("[pos-subscription] evidence upload failed",upload.error.message);
        return fail("slip_upload_failed","Unable to store your slip securely. Please try again.",503);
      }
    }

    const type = isAiAddon ? "ai_addon_purchase"
      : !snapshot.contract.package_id ? "new_subscription"
      : snapshot.contract.status==="trial" ? "trial_conversion"
      : snapshot.contract.package_id!==target.id ? "package_change" : "renewal";
    const metadata = {
      ...(upgrading ? existingById?.metadata ?? {} : {}),
      kind,
      billing_interval: isAiAddon || kind === "custom_quote_request" ? "monthly" : billingInterval,
      expected_amount: kind === "custom_quote_request"
        ? null
        : upgrading ? existingById?.metadata?.expected_amount ?? expected : expected,
      ai_addon_code: isAiAddon ? `${target.code}-ai-addon` : null,
      ai_addon_name: isAiAddon ? `CpiPOS AI Add-on · ${target.name}` : null,
      ai_addon_requests: isAiAddon ? target.ai_addon_monthly_requests : null,
      ai_addon_tokens: isAiAddon ? target.ai_addon_monthly_tokens : null,
      ai_addon_cost_usd: isAiAddon ? target.ai_addon_monthly_cost_usd : null,
      source:upgrading ? String(existingById?.metadata?.source??"pos_subscription_center") : "pos_subscription_center",
      checkout_source:"pos_subscription_center",
      ...(!isAiAddon && kind==="payment_notice" && target.id===snapshot.contract.package_id &&
        billingInterval===snapshot.contract.billing_interval &&
        canonicalDue?.billing_cycle_id && canonicalDue.support_required===false &&
        Number.isFinite(canonicalCurrentAmount) &&
        Number(canonicalCurrentAmount)>0 && Number(expectedForScan)===Number(canonicalCurrentAmount)
        ? {billing_cycle_id:canonicalDue.billing_cycle_id} : {}),
      submitted_by:scope.session.user_id,
      payer_name:kind === "custom_quote_request" ? "" : slipScan?.parsed.payer_name ?? "",
      transfer_reference:kind === "custom_quote_request" ? "" :
        slipScan?.parsed.reference_no ?? slipScan?.parsed.transaction_id ?? "",
      transfer_at:kind === "custom_quote_request" ? "" : slipScan?.parsed.transfer_datetime ?? "",
      slip_ai: isPayment && slipScan ? {
        version: "subscription-slip-ai-v1",
        status: slipScan.status,
        model: slipScan.model,
        parsed: slipScan.parsed,
        checks: slipScan.checks,
        error_message: slipScan.error_message
      } : null,
      note:kind === "custom_quote_request" ? "CUSTOM package request" : note
    };
    const inserted = upgrading
      ? await db.from("tenant_subscription_payment_requests").update({
          amount_reported:amountReported,evidence_url:filePath,metadata,updated_at:new Date().toISOString()
        }).eq("id",requestKey).eq("tenant_id",scope.session.tenant_id)
          .eq("requested_package_id",target.id).in("status",["pending","under_review"])
          .is("evidence_url",null)
          .select("id,status").maybeSingle<{id:string;status:string}>()
      : await db.from("tenant_subscription_payment_requests").insert({
          id:requestKey,tenant_id:scope.session.tenant_id,requested_package_id:target.id,
          request_type:type,amount_reported:amountReported,status:"pending",currency:"THB",
          evidence_url:filePath,metadata
        }).select("id,status").maybeSingle<{id:string;status:string}>();
    if (inserted.error || !inserted.data) {
      if (filePath) await db.storage.from(SUBSCRIPTION_SLIP_BUCKET).remove([filePath]);
      if (inserted.error?.code==="23505") return fail("open_request_exists","Another subscription request is already open.",409);
      throw new Error("Unable to save subscription request.");
    }
    // POS self-service uses the same signed bank-slip authorization as LINE.
    // A saved slip is not a settlement; only exact canonical invoice + verified,
    // non-mock date/payee/amount/reference can trigger provisional POS access.
    let provisionalGranted=false;
    const canGrant=kind==="payment_notice" &&
      slipScan?.status==="verified" && slipScan.checks.passed && slipScan.model!=="mock" &&
      target.id===snapshot.contract.package_id &&
      billingInterval===snapshot.contract.billing_interval &&
      canonicalDue?.support_required===false &&
      Boolean(canonicalDue?.billing_cycle_id) &&
      Number.isFinite(canonicalCurrentAmount) && Number(canonicalCurrentAmount)>0 &&
      Number(expectedForScan)===Number(canonicalCurrentAmount);
    if(canGrant && slipScan){
      const verified=await db.rpc("grant_provisional_subscription_access",{
        p_request_id:inserted.data.id,
        p_scan:{status:slipScan.status,model:slipScan.model,parsed:slipScan.parsed,
          checks:slipScan.checks,error_message:slipScan.error_message},
        p_actor_id:scope.session.user_id
      });
      if(!verified.error && verified.data && typeof verified.data==="object"){
        provisionalGranted=(verified.data as {granted?:boolean}).granted===true;
      }else if(verified.error){
        console.warn("[pos-subscription] provisional grant requires IT review",{
          requestId:inserted.data.id,reason:verified.error.message.slice(0,120)
        });
        await db.from("tenant_subscription_payment_requests").update({
          auto_check_status:"needs_review",
          auto_check_reason:"provisional_grant_failed:"+verified.error.message.slice(0,140)
        }).eq("id",inserted.data.id).eq("tenant_id",scope.session.tenant_id);
      }
    }
    await appendAuditLog({
      tenantId:scope.session.tenant_id,actorUserId:scope.session.user_id,actorRole:"owner",
      action:isAiAddon
        ? "ai_addon_payment_reported"
        : kind==="payment_notice"
          ? "subscription_payment_reported"
          : kind==="custom_quote_request"
          ? "subscription_custom_package_requested"
          : "subscription_renewal_requested",
      targetTable:"tenant_subscription_payment_requests",targetId:inserted.data.id,module:"subscription",
      metadata:{
        kind,
        requested_package_id:target.id,
        billing_interval:isAiAddon || kind === "custom_quote_request" ? "monthly" : billingInterval,
        has_evidence:Boolean(filePath),
        slip_ai_status: slipScan?.status ?? null,
        slip_ai_amount_match: slipScan?.checks.amount_match ?? null,
        slip_ai_payee_match: slipScan?.checks.payee_match ?? null,
        slip_ai_confidence: slipScan?.parsed.confidence ?? null
      }
    });
    await dispatchSupportPush({
      audience: "it",
      kind: "request",
      title: `คำขอใหม่ · ${snapshot.store.name}`,
      body: isAiAddon
        ? "ลูกค้าแจ้งชำระ CpiPOS AI Add-on"
        : kind === "payment_notice"
          ? "ลูกค้าแจ้งชำระเงินแพ็กเกจ"
          : kind === "custom_quote_request"
          ? "ลูกค้าส่งคำขอแพ็กเกจ CUSTOM"
          : "ลูกค้าส่งคำขอต่ออายุแพ็กเกจ",
      url: "/it-admin/requests",
      tag: `subscription-request:${inserted.data.id}`
    }).catch(() => null);
    return ok({
      id:inserted.data.id,
      status:inserted.data.status,
      already_submitted:false,
      upgraded:Boolean(upgrading),
      provisional_access_granted:provisionalGranted,
      slip_scan: slipScan ? {
        status: slipScan.status,
        parsed: slipScan.parsed,
        checks: slipScan.checks
      } : null
    });
  } catch (error) {
    if (error instanceof PosGuardError) return fail(error.code,error.message,error.status);
    console.error("[pos-subscription] request failed",error);
    return fail("subscription_request_failed","Unable to submit the subscription request.",503);
  }
}
