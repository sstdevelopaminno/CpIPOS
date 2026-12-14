import { expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

it("uses POS cookies for the mobile catalog only within the signed-in same-origin flow", async () => {
  const site = "https://pos.example.org";
  const page = site + "/mobile/stock";
  const name = process.env.POS_SESSION_ID_COOKIE_NAME?.trim() || "pos_session_id";
  async function retained(referer:string, path="catalog", signedIn=true) {
    const cookie = "sb-test-token=fixture" + (signedIn ? "; "+name+"=fixture" : "");
    const req = new NextRequest(site+"/api/backoffice/"+path, {method:"POST",headers:{cookie,referer}});
    await proxy(req);
    expect(req.cookies.has(name)).toBe(signedIn);
    return req.cookies.has("sb-test-token");
  }
  expect(await retained(page)).toBe(false);
  expect(await retained(page,"stock/settings")).toBe(true);
  expect(await retained(page,"catalog",false)).toBe(true);
  expect(await retained("https://another.example.org/mobile/stock")).toBe(true);
  expect(await retained(page+"-other")).toBe(true);
});
