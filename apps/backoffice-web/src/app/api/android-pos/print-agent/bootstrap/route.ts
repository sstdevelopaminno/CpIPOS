import { createHash, randomBytes } from "node:crypto";
import { fail, ok } from "@/lib/http";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { PosGuardError, requirePosSession } from "@/lib/pos-session-guard";

type JsonRecord = Record<string, unknown>;

type BranchDeviceRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  device_code: string;
  device_name: string;
  metadata: JsonRecord | null;
  updated_at?: string;
};

type PrintAgentRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  device_id: string | null;
  device_code: string;
  agent_name: string;
  status: string;
  metadata: JsonRecord | null;
};

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function hashAgentKey(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isUniqueViolation(error: { code?: string | null; message?: string | null } | null | undefined) {
  if (!error) return false;
  const message = String(error.message ?? "").toLowerCase();
  return error.code === "23505" || message.includes("duplicate key value") || message.includes("unique constraint");
}

function noStore(response: Response) {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return response;
}

async function findPairedDevice(installId: string) {
  const supabase = getPrimarySupabaseServiceClient();
  const { data, error } = await supabase
    .from("branch_devices")
    .select("id,tenant_id,branch_id,device_code,device_name,metadata")
    .eq("is_active", true)
    .contains("metadata", { android_mdm_install_id: installId })
    .maybeSingle<BranchDeviceRow>();
  if (error) throw new Error(error.message);
  if (data) return data;

  // Native POS 2.0 already holds a server-issued POS session bound to one branch/device.
  // Allow that authenticated runtime to bind its local install id to the SAME device.
  // This never trusts a caller-supplied tenant/branch/device code.
  try {
    const scope = await requirePosSession();
    const query = supabase
      .from("branch_devices")
      .select("id,tenant_id,branch_id,device_code,device_name,metadata")
      .eq("tenant_id", scope.session.tenant_id)
      .eq("branch_id", scope.session.branch_id)
      .eq("is_active", true);
    const resolved = scope.session.device_id
      ? await query.eq("id", scope.session.device_id).maybeSingle<BranchDeviceRow>()
      : await query.eq("device_code", scope.session.device_code).maybeSingle<BranchDeviceRow>();
    if (resolved.error) throw new Error(resolved.error.message);
    if (!resolved.data) return null;

    const metadata = asRecord(resolved.data.metadata);
    const now = new Date().toISOString();
    const { data: bound, error: bindError } = await supabase
      .from("branch_devices")
      .update({
        metadata: {
          ...metadata,
          android_mdm_install_id: installId,
          native_pos_install_id: installId,
          native_pos_print_agent_bound_at: now
        },
        last_seen_at: now,
        updated_at: now
      })
      .eq("id", resolved.data.id)
      .eq("tenant_id", scope.session.tenant_id)
      .eq("branch_id", scope.session.branch_id)
      .select("id,tenant_id,branch_id,device_code,device_name,metadata")
      .single<BranchDeviceRow>();
    if (bindError) throw new Error(bindError.message);
    return bound;
  } catch (error) {
    if (error instanceof PosGuardError && error.status === 401) return null;
    throw error;
  }
}

// Session bootstrap is a separate authenticated capability, not MDM enrollment.
// A native install ID alone is never authority for this new path.
const POS_SESSION_BOOTSTRAP = "pos-session-v1";
const INSTALL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_DEVICE_FIELDS = "id,tenant_id,branch_id,device_code,device_name,metadata,updated_at";

// Check for a competing active binding without exposing another tenant's data.
async function assertInstallAvailable(installId: string, deviceId: string) {
  const supabase = getPrimarySupabaseServiceClient();
  for (const key of ["android_mdm_install_id", "native_pos_install_id"] as const) {
    const match = await supabase.from("branch_devices").select("id")
      .eq("is_active", true)
      .neq("id", deviceId)
      .contains("metadata", { [key]: installId })
      .limit(1)
      .maybeSingle<{ id: string }>();
    if (match.error) throw new Error(match.error.message);
    if (match.data) {
      throw new PosGuardError("print_agent_install_conflict", "เครื่อง POS ถูกผูกกับอุปกรณ์อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่", 409);
    }
  }
}

async function findSessionBoundDevice(installId: string): Promise<BranchDeviceRow> {
  const scope = await requirePosSession();
  if (!scope.session.device_id) {
    throw new PosGuardError("print_agent_device_session_required", "กรุณาเข้าสู่ระบบด้วยเครื่อง POS ของสาขา", 403);
  }
  const supabase = getPrimarySupabaseServiceClient();
  const { data: device, error } = await supabase.from("branch_devices")
    .select(SESSION_DEVICE_FIELDS)
    .eq("id", scope.session.device_id)
    .eq("tenant_id", scope.session.tenant_id)
    .eq("branch_id", scope.session.branch_id)
    .eq("device_type", "pos_terminal")
    .eq("status", "active")
    .eq("is_active", true)
    .eq("is_locked", false)
    .maybeSingle<BranchDeviceRow>();
  if (error) throw new Error(error.message);
  if (!device) throw new PosGuardError("print_agent_device_unavailable", "เครื่อง POS ไม่พร้อมใช้งาน กรุณาตรวจสอบการเข้าสู่ระบบ", 403);

  const originalMetadata = device.metadata;
  const metadata = asRecord(originalMetadata);
  // Never replace an existing MDM or native installation binding implicitly.
  for (const key of ["android_mdm_install_id", "native_pos_install_id"] as const) {
    const storedBinding = metadata[key];
    const binding = typeof storedBinding === "string" ? storedBinding.trim() : "";
    if (binding && binding !== installId) {
      throw new PosGuardError("print_agent_install_conflict", "เครื่อง POS ถูกผูกกับอุปกรณ์อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่", 409);
    }
  }
  await assertInstallAvailable(installId, device.id);

  if (metadata.native_pos_install_id === installId) return device;
  if (!device.updated_at) throw new Error("Device revision unavailable");
  const now = new Date().toISOString();
  const { data: bound, error: bindError } = await supabase.from("branch_devices")
    .update({
      metadata: { ...metadata, native_pos_install_id: installId, native_pos_print_agent_bound_at: now },
      last_seen_at: now, updated_at: now
    })
    .eq("id", device.id).eq("tenant_id", device.tenant_id).eq("branch_id", device.branch_id)
    .eq("status", "active").eq("is_active", true).eq("is_locked", false)
    // A concurrent MDM/registry update invalidates the snapshot; never clobber it.
    .eq("updated_at", device.updated_at)
    .select(SESSION_DEVICE_FIELDS).maybeSingle<BranchDeviceRow>();
  if (bindError) throw new Error(bindError.message);
  if (!bound) throw new PosGuardError("print_agent_device_changed", "กำลังตรวจสอบเครื่อง POS กรุณาลองใหม่", 409);

  // The row revision prevents same-POS races, but there is no unique database
  // constraint on installation metadata across different POS rows. A second
  // authorized request may have bound the same installation after our initial
  // read. Recheck on the primary after the write and do not issue a key if a
  // competing binding now exists. Undo only our own unchanged metadata write.
  try {
    await assertInstallAvailable(installId, device.id);
  } catch (conflict) {
    if (bound.updated_at) {
      const { error: rollbackError } = await supabase.from("branch_devices")
        .update({ metadata: originalMetadata, updated_at: new Date().toISOString() })
        .eq("id", device.id).eq("tenant_id", device.tenant_id).eq("branch_id", device.branch_id)
        .eq("updated_at", bound.updated_at)
        .contains("metadata", { native_pos_install_id: installId });
      if (rollbackError) console.error("[android-pos-print-agent] conditional binding cleanup failed");
    }
    throw conflict;
  }
  return bound;
}

function isAndroidAgent(candidate: PrintAgentRow) {
  return asRecord(candidate.metadata).source === "android_pos_native_print_agent" ||
    candidate.agent_name.startsWith("Android POS ·");
}

export async function POST(request: Request) {
  try {
    if (request.headers.get("x-cpipos-android-pos") !== "true") {
      return noStore(fail("android_pos_required", "Android POS runtime is required.", 401));
    }

    const installId = String(request.headers.get("x-cpipos-install-id") ?? "").trim().slice(0, 120);
    const appVersion = String(request.headers.get("x-cpipos-app-version") ?? "").trim().slice(0, 40) || null;
    if (!installId) return noStore(fail("android_install_id_required", "Android install id is required.", 401));

    const sessionBootstrap = request.headers.get("x-cpipos-print-bootstrap") === POS_SESSION_BOOTSTRAP;
    if (sessionBootstrap && !INSTALL_ID_PATTERN.test(installId)) {
      return noStore(fail("android_install_id_invalid", "Android install id is invalid.", 422));
    }
    const device = sessionBootstrap ? await findSessionBoundDevice(installId) : await findPairedDevice(installId);
    if (!device) {
      return noStore(
        fail(
          "android_device_not_paired",
          "Android POS เครื่องนี้ยังไม่ได้จับคู่กับเครื่อง POS ของสาขา กรุณาเปิดหน้าตั้งค่าเครื่องและจับคู่เครื่องก่อน",
          403
        )
      );
    }

    const supabase = getPrimarySupabaseServiceClient();
    const { data: existingRows, error: existingError } = await supabase
      .from("print_agents")
      .select("id,tenant_id,branch_id,device_id,device_code,agent_name,status,metadata")
      .eq("tenant_id", device.tenant_id)
      .eq("branch_id", device.branch_id)
      .eq("device_code", device.device_code)
      .order("created_at", { ascending: false })
      .limit(20)
      .returns<PrintAgentRow[]>();
    if (existingError) throw new Error(existingError.message);

    const rawKey = `cpi_pa_${randomBytes(32).toString("base64url")}`;
    const now = new Date().toISOString();
    const canonicalAgentName = `Android POS · ${device.device_name || device.device_code}`.slice(0, 120);
    const agentMetadata = {
      source: "android_pos_native_print_agent",
      native_runtime: true,
      transports: ["lan", "usb", "bluetooth"],
      pos_device_id: device.id,
      app_version: appVersion,
      provisioned_at: now
    };

    let agent: PrintAgentRow;
    // Windows and Android POS may deliberately share device_code. Never rotate
    // a Windows agent key while Android reboots / reconnects.
    const existing = existingRows?.find((candidate) => {
      const meta = asRecord(candidate.metadata);
      if (sessionBootstrap && (!isAndroidAgent(candidate) || (candidate.device_id && candidate.device_id !== device.id))) return false;
      return meta.runtime !== "windows_native_print_agent_v1" &&
        !candidate.agent_name.startsWith("Windows Native POS ·");
    }) ?? null;
    if (existing) {
      if (sessionBootstrap && existing.status !== "active") {
        return noStore(fail("print_agent_inactive", "ระบบพิมพ์ของเครื่องนี้ถูกระงับ กรุณาติดต่อเจ้าหน้าที่", 403));
      }
      // Preserve the existing unique identity. Older deployments included the app version
      // in agent_name while an inactive canonical-name row could already exist. Renaming the
      // active row during bootstrap therefore collided with the unique constraint and caused
      // a retrying Android runtime to generate a 500 storm.
      const stableAgentName = String(existing.agent_name ?? "").trim() || canonicalAgentName;
      const agentUpdate = supabase
        .from("print_agents")
        .update({
          device_id: device.id,
          agent_name: stableAgentName,
          api_key_hash: hashAgentKey(rawKey),
          status: "active",
          last_seen_at: now,
          app_version: appVersion,
          metadata: { ...asRecord(existing.metadata), ...agentMetadata },
          updated_at: now
        })
        .eq("id", existing.id)
        .eq("tenant_id", device.tenant_id)
        .eq("branch_id", device.branch_id);
      // A concurrent administrative revocation or device reassignment must
      // win over a new session bootstrap. The pre-update read is not authority.
      if (sessionBootstrap) {
        agentUpdate.eq("status", "active").eq("device_code", device.device_code);
        if (existing.device_id === null) agentUpdate.is("device_id", null);
        else agentUpdate.eq("device_id", existing.device_id);
      }
      const result = agentUpdate.select("id,tenant_id,branch_id,device_id,device_code,agent_name,status,metadata");
      const { data, error } = sessionBootstrap
        ? await result.maybeSingle<PrintAgentRow>()
        : await result.single<PrintAgentRow>();
      if (error) throw new Error(error.message);
      if (!data) {
        return noStore(fail("print_agent_conflict", "สถานะเครื่องพิมพ์เปลี่ยนแปลง กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่", 409));
      }
      agent = data;
    } else {
      const insertResult = await supabase
        .from("print_agents")
        .insert({
          tenant_id: device.tenant_id,
          branch_id: device.branch_id,
          device_id: device.id,
          device_code: device.device_code,
          agent_name: canonicalAgentName,
          api_key_hash: hashAgentKey(rawKey),
          status: "active",
          last_seen_at: now,
          app_version: appVersion,
          metadata: agentMetadata
        })
        .select("id,tenant_id,branch_id,device_id,device_code,agent_name,status,metadata")
        .single<PrintAgentRow>();

      if (!insertResult.error) {
        agent = insertResult.data;
      } else if (isUniqueViolation(insertResult.error)) {
        // Session-mode callers must not immediately invalidate a fresh key
        // provisioned by a concurrent winner. Retry with a new scoped read.
        if (sessionBootstrap) {
          return noStore(fail("print_agent_conflict", "กำลังตรวจสอบเครื่องพิมพ์ กรุณาลองใหม่", 409));
        }
        // Concurrent bootstrap requests can both observe no row before one wins the insert.
        // Recover by updating the winner instead of surfacing a transient 500.
        const { data: winner, error: winnerError } = await supabase
          .from("print_agents")
          .select("id,tenant_id,branch_id,device_id,device_code,agent_name,status,metadata")
          .eq("tenant_id", device.tenant_id)
          .eq("branch_id", device.branch_id)
          .eq("device_code", device.device_code)
          .eq("agent_name", canonicalAgentName)
          .maybeSingle<PrintAgentRow>();
        if (winnerError || !winner) throw new Error(winnerError?.message ?? insertResult.error.message);
        const { data: recovered, error: recoverError } = await supabase
          .from("print_agents")
          .update({
            device_id: device.id,
            api_key_hash: hashAgentKey(rawKey),
            status: "active",
            last_seen_at: now,
            app_version: appVersion,
            metadata: { ...asRecord(winner.metadata), ...agentMetadata },
            updated_at: now
          })
          .eq("id", winner.id)
          .eq("tenant_id", device.tenant_id)
          .eq("branch_id", device.branch_id)
          .select("id,tenant_id,branch_id,device_id,device_code,agent_name,status,metadata")
          .single<PrintAgentRow>();
        if (recoverError) throw new Error(recoverError.message);
        agent = recovered;
      } else {
        throw new Error(insertResult.error.message);
      }
    }

    const deviceMetadata = asRecord(device.metadata);
    const deviceUpdate = supabase
      .from("branch_devices")
      .update({
        metadata: {
          ...deviceMetadata,
          android_print_agent_id: agent.id,
          android_print_agent_version: appVersion,
          android_print_agent_provisioned_at: now
        },
        last_seen_at: now,
        updated_at: now
      })
      .eq("id", device.id)
      .eq("tenant_id", device.tenant_id)
      .eq("branch_id", device.branch_id);
    // Registry metadata is advisory once the scoped agent row exists. If a
    // concurrent MDM update won the race, preserve it instead of reverting it.
    if (sessionBootstrap && device.updated_at) {
      await deviceUpdate.eq("updated_at", device.updated_at);
    } else {
      await deviceUpdate;
    }

    return noStore(
      ok({
        agent: {
          id: agent.id,
          tenant_id: agent.tenant_id,
          branch_id: agent.branch_id,
          device_id: agent.device_id,
          device_code: agent.device_code,
          agent_name: agent.agent_name,
          status: agent.status
        },
        agent_key: rawKey,
        transports: ["lan", "usb", "bluetooth"]
      })
    );
  } catch (error) {
    if (error instanceof PosGuardError && request.headers.get("x-cpipos-print-bootstrap") === POS_SESSION_BOOTSTRAP) {
      return noStore(fail(error.code, error.message, error.status));
    }
    console.error("[android-pos-print-agent] bootstrap failed", {
      error: error instanceof Error ? error.message : String(error)
    });
    return noStore(
      fail(
        "android_print_agent_bootstrap_failed",
        "ไม่สามารถเตรียม Android Print Agent ได้ กรุณาตรวจการจับคู่เครื่อง POS แล้วลองใหม่",
        500
      )
    );
  }
}
