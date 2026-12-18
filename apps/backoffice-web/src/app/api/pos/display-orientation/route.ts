import { NextResponse } from "next/server";
import { requirePosSession } from "@/lib/pos-session-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { loadHuaOrientationKey } from "@/lib/server/hua-pos-orientation-policy";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0" };
export async function GET() {
  try {
    const { session } = await requirePosSession();
    if (!await loadHuaOrientationKey(session)) return NextResponse.json({ data: { allowed: false } }, { status: 403, headers });
    const device = await loadPosRuntimeDevicePolicyForSession(session);
    if (device.status !== "active" || device.block_sales) return NextResponse.json({ data: { allowed: false } }, { status: 403, headers });
    return NextResponse.json({ data: { allowed: true, tenant_id: session.tenant_id, branch_id: session.branch_id } }, { headers });
  } catch {
    return NextResponse.json({ data: { allowed: false } }, { status: 403, headers });
  }
}
