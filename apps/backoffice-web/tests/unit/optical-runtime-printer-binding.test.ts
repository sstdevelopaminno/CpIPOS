import { describe, expect, it } from "vitest";
import { exactBondedBluetoothAddress, opticalRuntimeFromHeader, selectOpticalRuntimeRoutes } from "@/lib/printing/optical-runtime-printer-binding";
describe("exact bonded printer binding and Optical runtime routing",()=>{
  it.each(["bluetooth:mac:10:20:30:40:50:60","bluetooth:mac:102030405060"])("normalizes exact fingerprint %s",(fingerprint)=>{
    expect(exactBondedBluetoothAddress(fingerprint)).toBe("10:20:30:40:50:60");
  });
  it.each([null,"bluetooth:generic:GLPrinter","bluetooth:mac:020000000000","bluetooth:mac:ffffffffffff","bluetooth:mac:000000000000","bluetooth:mac:10:20:30"])("rejects unsafe fingerprint %s",(fingerprint)=>{
    expect(exactBondedBluetoothAddress(fingerprint)).toBeNull();
  });
  it("preserves explicitly configured network routes across runtimes",()=>{
    for (const connection_type of ["NETWORK_ESC_POS", "STAR_WEBPRNT"]) {
      const network = { printer: { connection_type, metadata: {} } };
      expect(selectOpticalRuntimeRoutes([network], "windows")).toEqual([network]);
      expect(selectOpticalRuntimeRoutes([network], "android")).toEqual([network]);
      const bound = { printer: { connection_type, metadata: { target_runtime: "windows_native" } } };
      expect(selectOpticalRuntimeRoutes([bound], "android")).toEqual([]);
      expect(selectOpticalRuntimeRoutes([bound], "windows")).toEqual([bound]);
    }
  });
  it("separates two configured routes, preserves unknown-client behavior",()=>{
    const routes=[{printer:{metadata:{target_runtime:"windows_native"},connection_type:"LOCAL_BRIDGE"}},{printer:{metadata:{bluetooth_address:"10:20:30:40:50:60"},connection_type:"BLUETOOTH_BRIDGE"}}];
    expect(selectOpticalRuntimeRoutes(routes,"android")).toEqual([routes[1]]);
    expect(selectOpticalRuntimeRoutes(routes,"windows")).toEqual([routes[0]]);
    expect(selectOpticalRuntimeRoutes(routes,opticalRuntimeFromHeader(null))).toEqual(routes);
    expect(selectOpticalRuntimeRoutes([routes[0]],"android")).toEqual([]);
  });
});
