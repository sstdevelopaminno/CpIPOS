import { describe, expect, it } from "vitest";
import { mobileCounterDeploymentAction } from "@/lib/mobile-counter-deployment-policy";

describe("dedicated mobile counter deployment", () => {
  it.each([["/", "GET", "redirect"], ["/mobile-counter", "GET", "allow"],
    ["/mobile-counter/app-manifest", "GET", "allow"], ["/mobile-counter/app-manifest", "HEAD", "allow"],
    ["/mobile-counter/app-manifest", "POST", "deny"], ["/icons/cpipos-icon-192.png", "GET", "allow"],
    ["/icons/cpipos-icon-512.png", "HEAD", "allow"], ["/icons/cpipos-browser-icon.png", "GET", "allow"],
    ["/icons/cpipos-icon-192.png", "POST", "deny"], ["/icons/other.png", "GET", "deny"],
    ["/manifest.webmanifest", "GET", "deny"], ["/sw.js", "GET", "deny"], ["/mobile/stock", "GET", "deny"],
    ["/api/mobile-counter/login", "GET", "allow"], ["/api/mobile-counter/login", "POST", "allow"],
    ["/api/mobile-counter/products", "GET", "allow"], ["/api/mobile-counter/quote", "POST", "allow"], ["/api/mobile-counter/quote", "GET", "deny"],
    ["/api/mobile-counter/transactions", "POST", "allow"], ["/api/mobile-counter/transactions", "GET", "deny"],
    ["/api/mobile-counter/session", "GET", "allow"], ["/api/mobile-counter/shifts/open", "POST", "allow"], ["/api/pos/shifts/open", "POST", "deny"], ["/api/mobile-counter/shifts/open", "GET", "deny"],
    ["/api/pos/shifts/open", "GET", "deny"], ["/api/pos/shifts/close", "POST", "deny"], ["/api/mobile-counter/shifts/close", "POST", "allow"], ["/api/mobile-counter/shifts/close", "GET", "deny"],
    ["/api/mobile-counter/products", "POST", "deny"], ["/api/mobile-counter/products", "PATCH", "deny"],
    ["/api/auth/devices/select", "POST", "deny"], ["/api/pos/sales", "POST", "deny"],
    ["/api/pos/session/current", "GET", "deny"], ["/api/backoffice/catalog", "GET", "deny"],
    ["/it-admin", "GET", "deny"], ["/preview/pos", "GET", "deny"],
    ["/mobile-counter", "POST", "deny"], ["/api/mobile-counter/products/other", "GET", "deny"],
    ["/_next/image", "GET", "deny"], ["/login/store", "GET", "deny"]])("%s %s -> %s", (path, method, expected) => {
    expect(mobileCounterDeploymentAction(path, method)).toBe(expected);
  });
});
