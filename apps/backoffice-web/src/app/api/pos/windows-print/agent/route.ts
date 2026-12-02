import {coreWindowsThermalLayout} from "@/lib/printing/windows-thermal-profile";
import {coreWindowsRendererHint,supportsCoreWindowsWarmRenderer} from "@/lib/printing/windows-core-print-scope";
import { createHash, randomBytes } from "node:crypto";
import { fail, ok } from "@/lib/http";
import { resolveWindowsAgentJob } from "@/lib/printing/windows-print-job-policy";
import { PosGuardError, requirePosSession } from "@/lib/pos-session-guard";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { claimPrintJobsStabilized } from "@/lib/printing/print-agent-claim-stabilized";
import { acknowledgePrintJob, failPrintJob } from "@/lib/printing/print-agent-service";

type RecordJson = Record<string, unknown>;
type AgentRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  device_id: string | null;
  device_code: string;
  agent_name: string;
  api_key_hash: string;
  status: "active" | "inactive" | "blocked";
  last_seen_at: string | null;
  last_claim_at: string | null;
  app_version: string | null;
  metadata: RecordJson;
};
type Body = {
  action?: "claim" | "ack" | "fail";
  job_id?: string;
  agent_attempt_id?: string;
  provider_job_id?: string;
  core_print_timing?: unknown;
  rw_print_timing?: unknown;
  error_code?: string;
  error_message?: string;
};

const AGENT_COLUMNS = "id,tenant_id,branch_id,device_id,device_code,agent_name,api_key_hash,status,last_seen_at,last_claim_at,app_version,metadata";
const HEARTBEAT_MAX_AGE_MS = 180_000;
const PRINT_JOB_MAX_AGE_MS = 150_000;
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): RecordJson {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordJson : {};
}
function storeNoCache(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(req: Request) {
  try {
    // Cookie-authenticated POS session is the credential. Never return an
    // evergreen print-agent API key to JavaScript, sessionStorage, or logs.
    const origin = req.headers.get("origin");
    if (origin !== new URL(req.url).origin) return storeNoCache(fail("windows_agent_origin_invalid", "Same-origin POS session required.", 403));
    const scope = await requirePosSession();
    const { session } = scope;
    if (!scope.permissions.includes("receipts:view") || !session.device_id || !session.device_code) {
      return storeNoCache(fail("windows_agent_device_required", "An authorized device-bound POS session is required.", 403));
    }
    const body = await req.json().catch(() => null) as Body | null;
    if (!body || !["claim", "ack", "fail"].includes(body.action ?? "")) {
      return storeNoCache(fail("windows_agent_action_invalid", "Invalid Windows print agent action.", 422));
    }
    const db = getPrimarySupabaseServiceClient();
    const [health, profileResult] = await Promise.all([
      db.from("pos_device_health_latest")
        .select("last_seen_at,runtime_version,peripheral_health,pos_session_id")
        .eq("tenant_id", session.tenant_id)
        .eq("branch_id", session.branch_id)
        .eq("pos_device_id", session.device_id)
        .like("runtime_version", "cpipos-windows%")
        .order("last_seen_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from("printer_profiles")
        .select("id,metadata,printer_role,paper_width_mm")
        .eq("tenant_id", session.tenant_id)
        .eq("branch_id", session.branch_id)
        .eq("enabled", true)
    ]);
    if (health.error || profileResult.error) throw new Error(health.error?.message ?? profileResult.error?.message);
    const recent = health.data?.last_seen_at && Date.now() - Date.parse(health.data.last_seen_at) <= HEARTBEAT_MAX_AGE_MS;
    const connectedPrinter = asRecord(health.data?.peripheral_health);
    if (!recent || connectedPrinter.selected_printer_valid !== true ||
        typeof connectedPrinter.selected_printer !== "string" ||
        !connectedPrinter.selected_printer.trim()) {
      return storeNoCache(fail("windows_agent_offline", "Windows runtime must be online with a valid installed printer.", 409));
    }
    // An explicit printer assignment is required; an old Android profile
    // cannot be claimed or silently migrated to Windows.
    const profiles = (profileResult.data ?? []).filter(row => {
      const metadata = asRecord(row.metadata);
      return metadata.target_runtime === "windows_native" &&
        String(metadata.windows_device_code ?? "").trim().toUpperCase() === session.device_code!.toUpperCase();
    });
    if (profiles.length === 0) return storeNoCache(fail("windows_printer_not_assigned", "Owner must assign a Windows-native printer profile first.", 409));
    const coreWarmRenderer=body.action==="claim"&&health.data?.pos_session_id===session.id&&
      supportsCoreWindowsWarmRenderer(health.data?.runtime_version)&&
      profiles.some(profile=>asRecord(profile.metadata).windows_html_fast_renderer!==false)&&
      await coreWindowsRendererHint(session.tenant_id);
    const receiptProfiles=coreWarmRenderer?profiles.filter(profile=>profile.printer_role==="receipt"):[];
    const receiptProfile=receiptProfiles.length===1?receiptProfiles[0]:null;
    const paper=receiptProfile?.paper_width_mm;
    const receiptMeta=asRecord(receiptProfile?.metadata);
    const coreReceiptProfile=receiptProfile&&(paper===58||paper===80)?{
      printerName:String(connectedPrinter.selected_printer).trim(),paper,
      ...coreWindowsThermalLayout(paper,receiptMeta.windows_receipt_printable_mm,receiptMeta.windows_receipt_offset_mm),
      coreWindows:true,coreWarm:true,prewarm:true
    }:null;
    const profileAllowsWarm=(profile:{metadata:unknown})=>{
      const meta=asRecord(profile.metadata);
      return meta.windows_html_fast_renderer === true || (coreWarmRenderer&&meta.windows_html_fast_renderer!==false);
    };
    const prewarmFastHtml = profiles.some(profileAllowsWarm);
    // Separate opt-in from HTML prewarm so enabling prewarm on another
    // Windows store never silently raises its Vercel polling frequency.
    const fastIdlePollMs = profiles.some(profile =>
      asRecord(profile.metadata).windows_fast_idle_poll_ms === 5000) ? 5000 : null;

    // An older native bridge can prime the existing queue without supporting
    // persistent HTML rendering. Only an explicitly assigned profile may opt in.
    const fastWake = profiles.some(profile => {
      const metadata = asRecord(profile.metadata);
      return metadata.windows_receipt_fast_wake === true && metadata.windows_fast_idle_poll_ms === 5000;
    });

    const agentName = `Windows Native POS · ${session.device_code}`;
    const lookup = db.from("print_agents").select(AGENT_COLUMNS)
      .eq("tenant_id", session.tenant_id)
      .eq("branch_id", session.branch_id)
      .eq("device_code", session.device_code)
      .eq("agent_name", agentName);
    const existing = await lookup.maybeSingle<AgentRow>();
    if (existing.error) throw new Error(existing.error.message);
    let agent = existing.data;
    if (!agent) {
      const rawKey = randomBytes(32).toString("base64url");
      const now = new Date().toISOString();
      const created = await db.from("print_agents").insert({
        tenant_id: session.tenant_id,
        branch_id: session.branch_id,
        device_id: session.device_id,
        device_code: session.device_code,
        agent_name: agentName,
        api_key_hash: createHash("sha256").update(rawKey).digest("hex"),
        status: "active",
        app_version: "windows-native-webpos-0.2.0",
        last_seen_at: now,
        metadata: { runtime: "windows_native_print_agent_v1", source: "windows_webview2_pos_session", device_id: session.device_id }
      }).select(AGENT_COLUMNS).single<AgentRow>();
      if (created.error) {
        // Concurrent WebView2 requests can race on agent-name uniqueness.
        const winner = await db.from("print_agents").select(AGENT_COLUMNS)
          .eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
          .eq("device_code", session.device_code).eq("agent_name", agentName).maybeSingle<AgentRow>();
        if (winner.error || !winner.data) throw new Error(winner.error?.message ?? created.error.message);
        agent = winner.data;
      } else agent = created.data;
    }
    if (!agent || agent.status !== "active" ||
        asRecord(agent.metadata).runtime !== "windows_native_print_agent_v1" ||
        agent.device_id !== session.device_id) {
      return storeNoCache(fail("windows_agent_inactive", "Windows print agent enrollment is not valid.", 403));
    }

    if (body.action === "claim") {
      // Windows agents authenticate with their device-bound POS session. Refresh
      // the agent heartbeat on every valid claim, including empty polls. Drawer
      // readiness must not depend on an enrollment timestamp from days ago.
      const heartbeatTask = Promise.resolve(db.from("print_agents")
        .update({ last_seen_at: new Date().toISOString(), app_version: "windows-native-webpos-0.2.0" })
        .eq("id", agent.id)
        .eq("tenant_id", session.tenant_id)
        .eq("branch_id", session.branch_id)).then(({error})=>error).catch(()=>({message:"heartbeat unavailable"}));
      const claimTask = claimPrintJobsStabilized(agent, {
        limit: 1,
        lease_seconds: 120,
        app_version: "windows-native-webpos-0.2.0"
      });
      const [heartbeatError,jobs]=await Promise.all([heartbeatTask,claimTask]);
      if (heartbeatError) {
        console.warn("[windows-print-agent] heartbeat persist failed", { code: "agent_heartbeat_unavailable" });
      }
      const job = jobs[0] ?? null;
      if (!job) return storeNoCache(ok({ jobs: [], prewarm_fast_html: prewarmFastHtml, core_warm_renderer: coreWarmRenderer, core_receipt_profile: coreReceiptProfile,
        fast_wake: fastWake, fast_idle_poll_ms: fastIdlePollMs }));
      // Never reprint a sale completed while this Windows station was offline.
      // The leased stale job is explicitly parked as failed, not replayed.
      if (!Number.isFinite(Date.parse(job.created_at)) ||
          Date.now() - Date.parse(job.created_at) > PRINT_JOB_MAX_AGE_MS) {
        await failPrintJob(agent, job.id, {
          agent_attempt_id: job.agent_attempt_id,
          retryable: false,
          error_code: "windows_receipt_stale_manual_review_required",
          error_message: "Windows was unavailable; print manually after verifying physical receipts."
        });
        return storeNoCache(ok({ jobs: [], stale_job_held: true, prewarm_fast_html: prewarmFastHtml, core_warm_renderer: coreWarmRenderer, core_receipt_profile: coreReceiptProfile, fast_wake: fastWake, fast_idle_poll_ms: fastIdlePollMs }));
      }
      const metadata = asRecord(job.metadata);
      const html = typeof metadata.payload_html === "string" ? metadata.payload_html : "";
      const assignedProfile = profiles.find(profile => profile.id === job.printer_id);
      const resolved = resolveWindowsAgentJob({
        printerRole: job.printer_role,
        printerAssigned: Boolean(assignedProfile),
        metadata,
        html
      });
      if (!resolved) {
        await failPrintJob(agent, job.id, {
          agent_attempt_id: job.agent_attempt_id,
          retryable: false,
          error_code: "windows_receipt_unsupported_payload",
          error_message: "Windows job is not an assigned HTML document or an authorized printer-kick drawer command."
        });
        return storeNoCache(ok({ jobs: [], unsupported_job_held: true, prewarm_fast_html: prewarmFastHtml, core_warm_renderer: coreWarmRenderer, core_receipt_profile: coreReceiptProfile, fast_wake: fastWake, fast_idle_poll_ms: fastIdlePollMs }));
      }
      const orderNo = typeof asRecord(job.payload_json).order_no === "string"
        ? String(asRecord(job.payload_json).order_no)
        : typeof metadata.order_no === "string" ? metadata.order_no : null;
      return storeNoCache(ok({
        prewarm_fast_html: prewarmFastHtml, core_warm_renderer: coreWarmRenderer, core_receipt_profile: coreReceiptProfile,
        fast_wake: fastWake, fast_idle_poll_ms: fastIdlePollMs,
        jobs: [{
          id: job.id,
          agent_attempt_id: job.agent_attempt_id,
          created_at: job.created_at,
          kind: resolved.kind,
          sale_receipt: resolved.kind === "html" && resolved.saleReceipt,
          order_no: orderNo,
          reprint: metadata.reprint === true,
          html: resolved.kind === "html" ? html : null,
          // Only an explicitly configured Windows-native printer profile may
          // use the .NET PrintDocument path; all other tenants stay on HTML.
          render_mode: resolved.kind === "html" &&
            asRecord(assignedProfile?.metadata).windows_print_render_mode === "native_text"
              ? "native_text" : "html",
          fast_html: resolved.kind === "html" && Boolean(assignedProfile&&profileAllowsWarm(assignedProfile)),
          // The producer marked only an authorized, device-bound RW document.
          // Do not infer renderer capability from a job or client parameter alone.
          rw_fast_document: resolved.kind==="html" && metadata.rw_windows_fast_document===true &&
            (metadata.request_source==="pos_payment" || metadata.request_source==="pos_payment_notice") &&
            health.data?.pos_session_id===session.id && supportsCoreWindowsWarmRenderer(health.data?.runtime_version) &&
            Boolean(assignedProfile && asRecord(assignedProfile.metadata).windows_html_fast_renderer===true),
          text: resolved.kind === "html" && typeof job.payload_text === "string" ? job.payload_text.slice(0, 14_000) : null,
          drawer: resolved.kind === "cash_drawer" ? resolved.drawer : null,
          printer_name: connectedPrinter.selected_printer
        }]
      }));
    }

    const jobId = typeof body.job_id === "string" ? body.job_id : "";
    const attemptId = typeof body.agent_attempt_id === "string" ? body.agent_attempt_id : "";
    if (!VALID_ID.test(jobId) || attemptId.length < 6 || attemptId.length > 180) {
      return storeNoCache(fail("windows_attempt_invalid", "Job and attempt ID required.", 422));
    }
    if (body.action === "ack") {
      const timing=asRecord(body.core_print_timing);
      const validMs=(v:unknown):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=0&&v<=60_000;
      const coreTiming=validMs(timing.claim_ms)&&validMs(timing.spool_ms)&&typeof timing.warm_requested==="boolean"&&health.data?.pos_session_id===session.id&&supportsCoreWindowsWarmRenderer(health.data?.runtime_version)&&await coreWindowsRendererHint(session.tenant_id)
        ?{core_print_timing:{claim_ms:timing.claim_ms,spool_ms:timing.spool_ms,warm_requested:timing.warm_requested,...(typeof timing.sale_logo_embedded==="boolean"?{sale_logo_embedded:timing.sale_logo_embedded}:{})}}:{};
      const rw=asRecord(body.rw_print_timing);
      // Client-reported telemetry only; it never authorizes a job or changes routing.
      const rwTiming=validMs(rw.claim_ms)&&validMs(rw.spool_ms)&&rw.warm_requested===true&&health.data?.pos_session_id===session.id&&supportsCoreWindowsWarmRenderer(health.data?.runtime_version)&&profiles.some(p=>p.printer_role==="receipt"&&asRecord(p.metadata).windows_html_fast_renderer===true)
        ?{rw_print_timing:{claim_ms:rw.claim_ms,spool_ms:rw.spool_ms,warm_requested:true}}:{};
      const job = await acknowledgePrintJob(agent, jobId, {
        agent_attempt_id: attemptId,
        provider_job_id: body.provider_job_id?.slice(0, 120) ?? null,
        metadata: { runtime: "windows_native_print_agent_v1", status: "native_spool_accepted_not_physical", ...coreTiming, ...rwTiming }
      });
      const jobMetadata = asRecord(job.metadata);
      const drawerEventId = jobMetadata.command === "open_cash_drawer" ? String(jobMetadata.cash_drawer_event_id ?? "") : "";
      if (job.status === "printed" && VALID_ID.test(drawerEventId)) {
        const { error: eventError } = await db.from("cash_drawer_events")
          .update({ command_status: "sent", physical_status: "unsupported", error_code: null })
          .eq("id", drawerEventId).eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id);
        if (eventError) console.warn("[windows-print-agent] drawer event acknowledgement not persisted");
      }
      return storeNoCache(ok({ status: job.status }));
    }
    const job = await failPrintJob(agent, jobId, {
      agent_attempt_id: attemptId,
      retryable: false,
      error_code: body.error_code?.slice(0, 80) || "windows_spool_failed_or_unknown",
      error_message: body.error_message?.slice(0, 220) || "Windows print outcome could not be confirmed.",
      metadata: { runtime: "windows_native_print_agent_v1", manual_review_required: true }
    });
    const jobMetadata = asRecord(job.metadata);
    const drawerEventId = jobMetadata.command === "open_cash_drawer" ? String(jobMetadata.cash_drawer_event_id ?? "") : "";
    if (job.status === "failed" && VALID_ID.test(drawerEventId)) {
      const { error: eventError } = await db.from("cash_drawer_events")
        .update({ command_status: "failed", physical_status: "unknown", error_code: body.error_code?.slice(0, 80) ?? "windows_drawer_command_failed" })
        .eq("id", drawerEventId).eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id);
      if (eventError) console.warn("[windows-print-agent] drawer event failure not persisted");
    }
    return storeNoCache(ok({ status: job.status }));
  } catch (error) {
    if (error instanceof PosGuardError) return storeNoCache(fail(error.code, error.message, error.status));
    console.error("[windows-print-agent] scoped operation failed", {
      error: error instanceof Error ? error.message : "unknown"
    });
    return storeNoCache(fail("windows_agent_unavailable", "Windows print agent operation unavailable.", 503));
  }
}
