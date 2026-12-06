import {describe,expect,it} from "vitest";
import {catalogCsv,catalogTemplateCsv,parseCatalogCsv,catalogPrintHtml} from "@/lib/retail-wholesale/catalog-csv";
const row={id:"p1",sku:"003394128480304",name:'สินค้า, "ชุดใหม่"',category:"สายชาร์จ",price:199,is_active:true,stock_on_hand_units:0,rw_cost:null,rw_online_price:185,special_price:150,rw_wholesale_price:100,is_recommended:true};
describe("RW catalog CSV and print",()=>{
 it("round trips Thai, commas, double quotes and leading zero SKU",()=>{
  expect(parseCatalogCsv(catalogCsv([row]))).toEqual([{skuMode:"manual",sku:row.sku,name:row.name,category:row.category,storePrice:"199",onlinePrice:"185",specialPrice:"150",wholesalePrice:"100",recommended:true}]);
 });
 it("protects spreadsheet formulas and restores their literal text",()=>{
  const csv=catalogCsv([{...row,name:"=1+1"}]);expect(csv).toContain("'=1+1");expect(parseCatalogCsv(csv)[0].name).toBe("=1+1");
 });
 it("rejects report stock and cost instead of overwriting inventory",()=>{
  expect(()=>parseCatalogCsv(catalogCsv([{...row,stock_on_hand_units:100}]))).toThrow("RW_CSV_STOCK_COST_READONLY");
  expect(()=>parseCatalogCsv(catalogCsv([{...row,rw_reference_cost:15}]))).toThrow("RW_CSV_STOCK_COST_READONLY");
 });
 it("rejects malformed header, quotes, empty and oversized batches",()=>{
  expect(()=>parseCatalogCsv("wrong\nvalue")).toThrow("RW_CSV_HEADER");
  expect(()=>parseCatalogCsv(catalogTemplateCsv()+'"broken')).toThrow("RW_CSV_FORMAT");
  expect(()=>parseCatalogCsv(catalogTemplateCsv())).toThrow("RW_CSV_EMPTY");
  expect(()=>parseCatalogCsv(catalogCsv(Array.from({length:51},()=>row)))).toThrow("RW_CSV_ROW_LIMIT");
 });
 it("creates auto SKU for a blank barcode and escapes HTML in landscape print",()=>{
  expect(parseCatalogCsv(catalogCsv([{...row,sku:null}]))[0].skuMode).toBe("auto");
  const html=catalogPrintHtml([{...row,name:"<script>alert(1)</script>"}],"<branch>",true,"2026-12-06");
  expect(html).toContain("size:A4 landscape");expect(html).toContain("&lt;script&gt;");expect(html).not.toContain("<script>");expect(html).toContain("&lt;branch&gt;");
 });
});
