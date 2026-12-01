import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {initialLabelSelection,planLabels,labelPrintHtml,LABEL_PRESETS} from "@/lib/retail-wholesale/label-print";
const products=[{id:"a",sku:"03394128480304",name:"สายชาร์จ USB",price:199},{id:"b",sku:"00012345",name:"สายชาร์จ USB-C",price:150}];
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW barcode picker",()=>{
 it("does not require a table selection and initializes a sole product or a compact row",()=>{
  expect(initialLabelSelection(products,[])).toEqual([]);
  expect(initialLabelSelection([products[0]],[])).toEqual(["a"]);
  expect(initialLabelSelection([products[1]],[],true)).toEqual(["b"]);
 });
 it("preserves checked rows and excludes IDs outside the loaded branch",()=>{
  expect(initialLabelSelection(products,["b","foreign"])).toEqual(["b"]);
 });
 it("generates printable label HTML for the exact leading-zero SKU",()=>{
  const lines=[{product:products[0],copies:2}];
  expect(planLabels(lines,LABEL_PRESETS.roll50).total).toBe(2);
  const html=labelPrintHtml(lines,LABEL_PRESETS.roll50);
  expect(html).toContain("03394128480304");
  expect(html).toContain("<svg");
  expect(html).toContain('id="print-labels"');
 });
 it("opens the native picker using the current branch catalogue independently of table selections",()=>{
  const s=read("components/pos-preview/rw-barcode-print.tsx");
  const table=read("components/pos-preview/stock-products-table.tsx");
  expect(table).toContain('products={products} selectedIds={selectedProductIds}');
  expect(s).toContain("disabled={!products.length}");
  expect(s).toContain("initialLabelSelection(products,selectedIds,compact)");
  expect(s).toContain("el.showModal()");
  expect(s).toContain("searchRef.current?.focus()");
  expect(s).toContain("chosenProducts.map");
  expect(s).toContain("win.print()");
 });
});
