import {describe,it,expect} from "vitest";
import {rwDocumentHtml,safeRwDocumentLogo,escapeRwDocumentText,type RwPrintableQuote} from "../../src/lib/retail-wholesale/quotation-print";
const q:RwPrintableQuote={id:"q",quotationNo:"QT-202612-000001",customerName:"<script>alert(1)</script>",issuedAt:"2026-12-05T00:00:00Z",expiresAt:"2026-12-12T00:00:00Z",terms:"เงินสด",seller:{name:"Synthetic seller & branch",address:"Test",branch:"Branch",phone:"",logoUrl:"javascript:alert(1)"},fiscal:{subtotalMinor:98400,discountMinor:4800,vatMinor:6552,grandTotalMinor:100152},lines:[{productId:"p",sku:"000789",name:"<img onerror=alert(1)>",unit:"carton",quantity:2,pricing:{baseQuantity:48,unitPriceSatang:2050,lineTotalSatang:98400}}]};
describe("RW A4 document output",()=>{
 it("uses saved document and seller fields, renders A4 and escapes untrusted text",()=>{
  const html=rwDocumentHtml(q);
  for(const value of ["size:A4","QT-202612-000001","1,001.52","Synthetic seller &amp; branch","&lt;script&gt;","&lt;img onerror=alert(1)&gt;","UAT"])expect(html).toContain(value);
  expect(html).not.toContain("<script>");expect(html).not.toContain("javascript:");
  expect(rwDocumentHtml(q,"SO-202612-000001")).toContain("SO-202612-000001");
 });
 it("rejects executable or credentialed logo URLs",()=>{
  for(const value of ["javascript:alert(1)","data:image/svg+xml,<svg/>","http://example.com/a","https://u:p@example.com/logo","//example.com/a"])expect(safeRwDocumentLogo(value)).toBe("");
  expect(safeRwDocumentLogo("https://example.com/logo.png")).toBe("https://example.com/logo.png");
  expect(escapeRwDocumentText('<"&>')).toBe("&lt;&quot;&amp;&gt;");
 });
});
