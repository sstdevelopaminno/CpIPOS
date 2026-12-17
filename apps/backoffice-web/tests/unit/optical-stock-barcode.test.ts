import {describe,it,expect} from "vitest";
import {opticalCode128Svg} from "../../src/lib/optical/optical-code128-barcode";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

describe("Optical stock barcode",()=>{
 it("encodes original alphanumeric SKU with start B, checksum and stop",()=>{
  const svg=opticalCode128Svg("30030C3");
  expect(svg).toContain('viewBox="0 0 136 65"');
  // Independently expected checksum: (104+19+2*16+3*16+4*19+5*16+6*35+7*19)%103=84
  const bars=[...svg.matchAll(/<rect x="(\d+)" y="0" width="(\d+)" height="65"\/>/g)].map(m=>[Number(m[1]),Number(m[2])]);
  expect(bars.slice(0,3)).toEqual([[12,2],[15,1],[18,1]]);
  expect(bars.slice(-4)).toEqual([[111,2],[116,3],[120,1],[122,2]]);
  expect(bars).toHaveLength(31);
 });
 it("keeps case and rejects unsupported values",()=>{
  expect(opticalCode128Svg("Ab-123")).not.toEqual(opticalCode128Svg("AB-123"));
  expect(()=>opticalCode128Svg("")).toThrow();
  expect(()=>opticalCode128Svg("ไทย")).toThrow();
 });
 it("renders both stock surfaces through one component",()=>{
  const source=readFileSync(resolve(__dirname,"../../src/components/pos/optical-stock-workspace.tsx"),"utf8");
  expect(source).toContain("<OpticalStockBarcode sku={row.sku}/>");
  expect(source).toContain("<OpticalStockBarcode sku={selected?.sku} large/>");
  expect(source).toContain('onClick={()=>show("sku",row)}');
 });
});
