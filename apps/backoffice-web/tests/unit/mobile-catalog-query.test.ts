import {describe,expect,it} from "vitest";
import {MOBILE_CATALOG_PAGE_SIZE,mobileCatalogPage,parseMobileCatalogQuery} from "../../src/lib/retail-wholesale/mobile-catalog-query";
const parse=(x:string)=>parseMobileCatalogQuery(new URLSearchParams(x));
describe("mobile catalog lookup",()=>{
 it("pages all 1309 rows without PostgREST default row-limit truncation",()=>{
  const rows=Array.from({length:1309},(_,i)=>i);const seen:number[]=[];
  let next:number|null=0;
  while(next!==null){
   const q=parse("offset="+next);
   const result=mobileCatalogPage(q,rows.slice(next,next+MOBILE_CATALOG_PAGE_SIZE+1));
   seen.push(...result.rows);next=result.nextOffset;
  }
  expect(seen).toEqual(rows);
 });
 it("preserves exact leading zero barcode and refuses ambiguous matches",()=>{
  const q=parse("barcode=0012345");
  expect(q).toEqual({kind:"barcode",barcode:"0012345"});
  expect(mobileCatalogPage(q,[1])).toEqual({rows:[1],nextOffset:null});
  expect(()=>mobileCatalogPage(q,[1,2])).toThrow("mobile_catalog_barcode_ambiguous");
 });
 it("escapes SQL LIKE wildcards for name search",()=>{
  const q=parse("q="+encodeURIComponent("กาแฟ_100%\\"));expect(q.kind==="page"&&q.pattern).toBe("%กาแฟ\\_100\\%\\\\%");
 });
 it.each(["barcode=", "barcode=x&offset=0","q=x&q=y","tenant_id=evil","offset=-60","offset=1","offset=999999","barcode=%00"])("rejects invalid or scope-injected parameters %s",x=>expect(()=>parse(x)).toThrow());
});
