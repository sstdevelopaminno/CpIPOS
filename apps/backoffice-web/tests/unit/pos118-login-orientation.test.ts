import { describe, expect, it } from "vitest";
import { POS118_CUSTOM_UI_SCOPE_KEY, POS118_LOGIN_ORIENTATION_MARKER, readPos118LoginOrientation, rememberPos118LoginScope } from "@/lib/pos/pos118-login-orientation";
function store() {
  const values = new Map<string,string>();
  return {getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)},removeItem:(k:string)=>{values.delete(k)}};
}
describe("POS118 login-only presentation preference",()=>{
  it("restores portrait or landscape from the last verified POS118 device",()=>{
    const s=store();
    s.setItem(POS118_CUSTOM_UI_SCOPE_KEY,"portrait");
    expect(readPos118LoginOrientation(s)).toBeNull();
    rememberPos118LoginScope(s,POS118_CUSTOM_UI_SCOPE_KEY);
    expect(readPos118LoginOrientation(s)).toBe("portrait");
    s.setItem(POS118_CUSTOM_UI_SCOPE_KEY,"landscape");
    expect(readPos118LoginOrientation(s)).toBe("landscape");
  });
  it("does not change another POS device and invalidates the last-device marker when a different shell opens",()=>{
    const s=store();
    rememberPos118LoginScope(s,POS118_CUSTOM_UI_SCOPE_KEY);
    rememberPos118LoginScope(s,"other");
    expect(readPos118LoginOrientation(s)).toBeNull();
    s.setItem(POS118_LOGIN_ORIENTATION_MARKER,"other");
    expect(readPos118LoginOrientation(s)).toBeNull();
    rememberPos118LoginScope(s,null);
    expect(s.getItem(POS118_LOGIN_ORIENTATION_MARKER)).toBeNull();
  });
});
