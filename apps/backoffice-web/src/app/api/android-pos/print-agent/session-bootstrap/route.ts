import { fail } from "@/lib/http";
import { POST as bootstrap } from "@/app/api/android-pos/print-agent/bootstrap/route";

// A distinct path ensures the new signed APK fails closed against a server
// that has not deployed the session-bootstrap capability yet.
export async function POST(request: Request) {
  if (request.headers.get("x-cpipos-print-bootstrap") !== "pos-session-v1") {
    const response = fail("print_agent_session_bootstrap_required", "Authenticated POS bootstrap is required.", 401);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  return bootstrap(request);
}
