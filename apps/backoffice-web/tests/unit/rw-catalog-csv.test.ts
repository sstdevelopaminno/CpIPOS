import {describe,expect,it} from "vitest";
import {catalogCsv,catalogTemplateCsv,parseCatalogCsv,catalogPrintHtml,parseCatalogCsvDocument} from "@/lib/retail-wholesale/catalog-csv";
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

describe("RW tracked CSV and Code128",()=>{
 const n="RWB-000000000001";
 it("preserves a persistent number in report CSV",()=>{
  expect(parseCatalogCsvDocument(catalogCsv([row],n))).toMatchObject({batchNo:n,rows:[{sku:row.sku}]});
 });
 it("allows filled template rows with the same batch and rejects mixed numbers",()=>{
  const template=catalogTemplateCsv(n);
  const header=template.split("\r\n")[0];
  const filled=header+"\r\n"+catalogCsv([row],n).split("\r\n")[1]+"\r\n";
  expect(parseCatalogCsvDocument(filled).batchNo).toBe(n);
  expect(()=>parseCatalogCsvDocument(filled+catalogCsv([row],"RWB-000000000002").split("\r\n")[1])).toThrow("RW_BATCH_INVALID");
 });
 it("emits actual Code128 SVG and document identity in the A4 form",()=>{
  const html=catalogPrintHtml([],"Branch",true,"2026-12-06",n,true);
  expect(html).toContain(n);expect(html).toContain("<svg");expect(html).toContain("shape-rendering");expect(html).toContain("size:A4 landscape");
 });
});

describe("RW CSV template product-row limit",()=>{
 const n="RWB-000000000001";
 it("accepts 50 products beneath the generated identity-only row",()=>{
  const records=catalogCsv(Array.from({length:50},(_,i)=>({...row,sku:String(i+1),name:"Product "+i})),n).split("\r\n").slice(1).join("\r\n");
  const doc=parseCatalogCsvDocument(catalogTemplateCsv(n)+records);
  expect(doc.batchNo).toBe(n);expect(doc.rows).toHaveLength(50);
  expect(()=>parseCatalogCsvDocument(catalogTemplateCsv(n)+records+catalogCsv([row],n).split("\r\n")[1]+"\r\n")).toThrow("RW_CSV_ROW_LIMIT");
 });
});
