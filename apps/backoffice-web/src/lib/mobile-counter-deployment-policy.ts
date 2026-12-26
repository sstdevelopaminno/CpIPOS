/** Pure path policy for the dedicated Mobile Counter deployment.
 * Keep this allowlist explicit. New checkout/shift routes require review.
 */
export function mobileCounterDeploymentAction(path: string, method: string): "allow" | "redirect" | "deny" {
  if (path === "/" && (method === "GET" || method === "HEAD")) return "redirect";
  if (path === "/mobile-counter" && (method === "GET" || method === "HEAD")) return "allow";
  if (["/mobile-counter/app-manifest", "/icons/cpipos-icon-192.png", "/icons/cpipos-icon-512.png", "/icons/cpipos-browser-icon.png"].includes(path) && (method === "GET" || method === "HEAD")) return "allow";
  if (path === "/api/mobile-counter/login" && (method === "GET" || method === "POST")) return "allow";
  if (path === "/api/mobile-counter/products" && method === "GET") return "allow";
  if (path === "/api/mobile-counter/quote" && method === "POST") return "allow";
  if (path === "/api/mobile-counter/transactions" && method === "POST") return "allow";
  if (path === "/api/mobile-counter/session" && method === "GET") return "allow";
  if (path === "/api/mobile-counter/shifts/open" && method === "POST") return "allow";
  if (path === "/api/mobile-counter/shifts/close" && method === "POST") return "allow";
  return "deny";
}
