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

describe("RW audited opening stock CSV",()=>{
 it("requires explicit opening mode, unit and positive cost",()=>{
  const source=catalogCsv([{...row,sell_unit:"ลัง",stock_on_hand_units:12,rw_cost:35}]);
  expect(()=>parseCatalogCsvDocument(source)).toThrow("RW_CSV_STOCK_COST_READONLY");
  expect(parseCatalogCsvDocument(source,true).rows[0]).toMatchObject({sellUnit:"ลัง",openingQuantity:12,openingUnitCost:"35"});
  expect(()=>parseCatalogCsvDocument(catalogCsv([{...row,sell_unit:"ลัง",stock_on_hand_units:12}]),true)).toThrow("RW_INVALID_OPENING_STOCK");
  expect(()=>parseCatalogCsvDocument(catalogCsv([{...row,stock_on_hand_units:12,rw_cost:35}]),true)).toThrow("RW_INVALID_OPENING_STOCK");
 });
});
describe("RW stock unit report",()=>{
 it("exports actual stock and its stored unit without changing existing import fences",()=>{
  expect(catalogCsv([{...row,sell_unit:"กล่อง",stock_on_hand_units:89}])).toContain('"89 กล่อง"');
  expect(parseCatalogCsv(catalogCsv([{...row,sell_unit:"กล่อง"}]))[0].sellUnit).toBe("กล่อง");
  expect(parseCatalogCsv(catalogCsv([{...row,sell_unit:"ลัง"}]))[0].sellUnit).toBe("ลัง");
  expect(()=>parseCatalogCsv(catalogCsv([{...row,sell_unit:"กล่อง",stock_on_hand_units:89}]))).toThrow("RW_CSV_STOCK_COST_READONLY");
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

describe("RW catalog language follows POS settings",()=>{
 const n="RWB-000000000001";
 it("exports Thai headers and values, and imports them without changing SKU or prices",()=>{
  const csv=catalogCsv([row],n,true);
  expect(csv).toContain("บาร์โค้ด / SKU,ชื่อสินค้า,หมวดหมู่,จำนวนสต๊อก,ราคาต้นทุน,ราคาขายหน้าร้าน,ราคาขายออนไลน์,ราคาพิเศษ,ราคาขายส่ง,แนะนำ,สถานะ,เลขชุดเอกสาร");
  expect(csv).toContain('"แนะนำ","เปิดใช้งาน"');
  expect(parseCatalogCsvDocument(csv)).toEqual(parseCatalogCsvDocument(catalogCsv([row],n)));
  const no=catalogCsv([{...row,is_recommended:false}],undefined,true);
  expect(no).toContain('"ไม่แนะนำ","เปิดใช้งาน"');
  expect(parseCatalogCsv(no)[0].recommended).toBe(false);
 });
 it("supports human-readable English and legacy machine headers across language changes",()=>{
  const csv=catalogCsv([row],undefined,false);
  expect(csv).toContain("Barcode / SKU,Product name,Category,Stock quantity,Unit cost,Store price,Online price,Special price,Wholesale price,Recommended,Status");
  expect(csv).toContain('"Yes","Active"');
  expect(parseCatalogCsv(csv)).toEqual(parseCatalogCsv(catalogCsv([row])));
  expect(catalogTemplateCsv(undefined,true).startsWith("\uFEFFบาร์โค้ด / SKU,ชื่อสินค้า")).toBe(true);
  expect(catalogTemplateCsv(undefined,false).startsWith("\uFEFFBarcode / SKU,Product name")).toBe(true);
 });
 it("accepts a Thai template with a batch identity and 50 product rows",()=>{
  const records=catalogCsv(Array.from({length:50},(_,i)=>({...row,sku:String(i+1)})),n,true).split("\r\n").slice(1).join("\r\n");
  expect(parseCatalogCsvDocument(catalogTemplateCsv(n,true)+records)).toMatchObject({batchNo:n});
  expect(parseCatalogCsvDocument(catalogTemplateCsv(n,true)+records).rows).toHaveLength(50);
 });
 it("keeps stock/cost and inactive product import fences in both languages",()=>{
  for(const th of [true,false]){
   expect(()=>parseCatalogCsv(catalogCsv([{...row,stock_on_hand_units:1}],undefined,th))).toThrow("RW_CSV_STOCK_COST_READONLY");
   expect(()=>parseCatalogCsv(catalogCsv([{...row,rw_cost:1}],undefined,th))).toThrow("RW_CSV_STOCK_COST_READONLY");
   expect(()=>parseCatalogCsv(catalogCsv([{...row,is_active:false}],undefined,th))).toThrow("RW_CSV_STATUS_READONLY");
  }
 });
 it("prints translated column titles and cell values in both languages",()=>{
  const thai=catalogPrintHtml([{...row,is_recommended:false}],"สาขาหลัก",true,"6/12/2569");
  expect(thai).toContain("<th>ราคาขายหน้าร้าน</th>");
  expect(thai).toContain("<td>ไม่แนะนำ</td><td>เปิดใช้งาน</td>");
  expect(thai).not.toContain("<td>false</td>");
  expect(thai).not.toContain("<td>active</td>");
  const en=catalogPrintHtml([row],"Main branch",false,"6/12/2026");
  expect(en).toContain("<th>Product name</th>");
  expect(en).toContain("<td>Yes</td><td>Active</td>");
 });
});

describe("RW pending opening carrying cost reports",()=>{
 it("does not turn reference cost or a placeholder zero into verified carrying cost",()=>{
  const pending={...row,stock_on_hand_units:8,sell_unit:"แพ็ค",rw_cost:0,rw_reference_cost:35,rw_opening_cost_pending:true};
  for(const th of [true,false]){
   const csv=catalogCsv([pending],undefined,th);
   expect(csv).toContain('"8 แพ็ค","","199"');
   expect(csv).toContain(th?'"รอต้นทุน · ยังไม่พร้อมขาย"':'"Pending cost · not sellable"');
   expect(()=>parseCatalogCsvDocument(csv,true)).toThrow("RW_INVALID_OPENING_STOCK");
   const html=catalogPrintHtml([pending],"Branch",th,"2026-12-10");
   expect(html).toContain(th?"ช่องต้นทุนเว้นว่าง":"Pending actual costs are blank, not zero");
   expect(html).not.toContain("<td>35</td>");
   expect(html).toContain(th?"<td>รอต้นทุน · ยังไม่พร้อมขาย</td>":"<td>Pending cost · not sellable</td>");
  }
  expect(catalogCsv([pending])).toContain('"pending_cost"');
  // Even a zero-quantity export must not re-import a pending valuation as active.
  for(const th of [undefined,true,false])expect(()=>parseCatalogCsvDocument(catalogCsv([{...pending,stock_on_hand_units:0}],undefined,th),true)).toThrow("RW_CSV_STATUS_READONLY");
  expect(catalogCsv([{...pending,rw_opening_cost_pending:false}])).toContain('"8 แพ็ค","35","199"');
 });
});
