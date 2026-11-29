import {describe,it,expect} from "vitest";
import {LABEL_PRESETS,layoutLabels,encodeLabelSku,labelBarcode,planLabels,labelPrintHtml} from "../../src/lib/retail-wholesale/label-print";
const p={id:"p1",sku:"00012345678901",name:"Sample <script>alert(1)</script>",price:12.5};
describe("RW barcode label sheet",()=>{
 it("calculates physical single, two-across and A4 capacities",()=>{
  expect(layoutLabels(LABEL_PRESETS.roll40).capacity).toBe(1);
  expect(layoutLabels(LABEL_PRESETS.roll2).capacity).toBe(2);
  expect(layoutLabels(LABEL_PRESETS.a4)).toMatchObject({cols:4,rows:9,capacity:36});
  expect(layoutLabels({...LABEL_PRESETS.a4,columns:0,rows:0}).capacity).toBe(36);
 });
 it("plans individual copies and multiple SKUs across pages",()=>{
  const r=planLabels([{product:p,copies:3},{product:{...p,id:"p2",sku:"012345"},copies:2}],LABEL_PRESETS.roll2);
  expect(r).toMatchObject({total:5,pages:3,capacity:2});
  expect(r.labels.map(x=>x.product.sku)).toEqual([p.sku,p.sku,p.sku,"012345","012345"]);
 });
 it("uses compact numeric Code128-C including quiet zones and preserves leading zeros",()=>{
  expect(encodeLabelSku("001234").modules).toBe(92);
  expect(encodeLabelSku("AB1234").modules).toBe(125);
  expect(labelBarcode(p.sku!,LABEL_PRESETS.roll40)).toContain("shape-rendering");
  expect(encodeLabelSku("001234").rects).not.toEqual(encodeLabelSku("123400").rects);
 });
 it("rejects overflow, invalid copy counts and unreadably small labels",()=>{
  expect(()=>layoutLabels({...LABEL_PRESETS.roll2,columns:3})).toThrow("LABEL_GRID_DOES_NOT_FIT");
  expect(()=>layoutLabels({...LABEL_PRESETS.a4,gapX:-1})).toThrow("LABEL_INVALID_SIZE");
  expect(()=>planLabels([{product:p,copies:1.5}],LABEL_PRESETS.roll2)).toThrow("LABEL_COPY_LIMIT");
  expect(()=>planLabels([{product:p,copies:501}],LABEL_PRESETS.roll2)).toThrow("LABEL_COPY_LIMIT");
  expect(()=>labelBarcode("ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890",LABEL_PRESETS.roll40)).toThrow("LABEL_BARCODE_TOO_WIDE");
  expect(()=>labelBarcode(p.sku!,{...LABEL_PRESETS.roll50,labelHeight:10})).toThrow("LABEL_BARCODE_TOO_SHORT");
  expect(()=>labelBarcode("",LABEL_PRESETS.roll50)).toThrow("LABEL_INVALID_SKU");
 });
 it("renders exact page CSS and escaped labels, no extra final page",()=>{
  const h=labelPrintHtml([{product:p,copies:3}],LABEL_PRESETS.roll2);
  expect(h).toContain("@page{size:104mm 30mm;margin:0}");
  expect(h).toContain("left:53mm");
  expect(h).toContain("00012345678901");
  expect(h).toContain("&lt;script&gt;");
  expect(h).not.toContain("<script>");
  expect(h.match(/class="sheet"/g)?.length).toBe(2);
  expect(labelPrintHtml([{product:p,copies:3}],LABEL_PRESETS.roll2,true).match(/class="sheet"/g)?.length).toBe(1);
 });
});
