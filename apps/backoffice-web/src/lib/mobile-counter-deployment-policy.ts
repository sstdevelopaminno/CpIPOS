/** Pure path policy for the dedicated Mobile Counter deployment.
 * Keep this allowlist explicit. New checkout/shift routes require review.
 */
export function mobileCounterDeploymentAction(path: string, method: string): "allow" | "redirect" | "deny" {
  if (path === "/" && (method === "GET" || method === "HEAD")) return "redirect";
  if (path === "/mobile-counter" && (method === "GET" || method === "HEAD")) return "allow";
  if (path === "/api/mobile-counter/login" && (method === "GET" || method === "POST")) return "allow";
  if (path === "/api/mobile-counter/products" && method === "GET") return "allow";
  return "deny";
}
