import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {rwStockSearch,parseRwArchiveCommand,parseRwReferenceCost,MAX_RW_ARCHIVE_PRODUCTS} from "@/lib/retail-wholesale/stock-toolbar";
const b="00000000-0000-4000-8000-000000000011",p="00000000-0000-4000-8000-000000000041",q="00000000-0000-4000-8000-000000000042",req="00000000-0000-4000-8000-000000000099";
const items=[{id:p,sku:"000123",name:"สายชาร์จ USB",is_active:true},{id:q,sku:"000124",name:"สายชาร์จ USB-C",is_active:true},{id:"inactive",sku:"000125",name:"inactive",is_active:false}];
const cmd={branchId:b,productIds:[q,p],requestId:req,pin:"1234"};
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("RW stock toolbar",()=>{
 it("matches barcode exactly, preserves leading zeros, normalizes full width input and excludes inactive products",()=>{
  expect(rwStockSearch(items,"000123").exact?.id).toBe(p);
  expect(rwStockSearch(items,"０００１２３").exact?.id).toBe(p);
  expect(rwStockSearch(items,"123").exact).toBeNull();
  expect(rwStockSearch(items,"000125").items).toEqual([]);
  expect(rwStockSearch(items,"สายชาร์จ").items.map(x=>x.id)).toEqual([p,q]);
  expect(rwStockSearch([...items,{...items[0],id:"duplicate"}],"000123").exact).toBeNull();
 });
 it("rejects invalid archive scope, duplicate ids, empty batches, overflow and untrusted actor",()=>{
  expect(parseRwArchiveCommand(cmd).productIds).toEqual([p,q]);
  for(const patch of [{branchId:"x"},{requestId:"x"},{productIds:[]},{productIds:[p,p]},{productIds:[p,"foreign"]},{productIds:Array(MAX_RW_ARCHIVE_PRODUCTS+1).fill(p)},{pin:""},{tenantId:"foreign"},{actorId:"foreign"}])expect(()=>parseRwArchiveCommand({...cmd,...patch})).toThrow();
 });
 it("keeps scanner Enter separate from submit and uses session authorization",()=>{
  const s=read("components/pos-preview/rw-branch-stock-adjustment.tsx");
  expect(s).toContain('if(e.key==="Enter"){e.preventDefault()');
  expect(s).toContain("quantityRef.current?.focus()");
  expect(s).toContain('type="submit"');
  expect(s).toContain("parseRwSessionStockAdjustment(payload)");
  expect(s).not.toContain("Owner/manager PIN");
  expect(s).toContain("/api/backoffice/rw-live-branch-stock/session");
 });
 it("keeps delete actions scoped to RW and never calls legacy catalog mutations",()=>{
  const table=read("components/pos-preview/stock-products-table.tsx");
  const ui=read("components/pos-preview/rw-catalog-archive.tsx");
  expect(table).toContain('key={branchId+":all-archive"}');
  expect(table).toContain('key={branchId+":selected-archive"}');
  expect(table).toContain('items={products.filter(p=>selectedProductIds.includes(p.id))}');
  expect(ui).toContain('"/api/backoffice/rw-catalog/archive"');
  expect(ui).not.toContain('"/api/backoffice/catalog"');
  expect(ui).toContain("stock_on_hand_units!==0");
 });
});

describe("RW reference unit cost",()=>{
 it("accepts decimal costs and rejects actor injection, negative and fractional precision overflow",()=>{
  const c={branchId:b,productId:p,requestId:req,expectedUpdatedAt:"2026-12-01T05:00:00Z",cost:"100.50"};
  expect(parseRwReferenceCost(c).cost).toBe(100.5);
  expect(parseRwReferenceCost({...c,cost:"0"}).cost).toBe(0);
  for(const patch of [{cost:"-1"},{cost:"12.345"},{cost:"1e3"},{cost:""},{cost:12},{expectedUpdatedAt:"bad"},{actorId:"foreign"},{tenantId:"foreign"},{productId:"bad"}])expect(()=>parseRwReferenceCost({...c,...patch})).toThrow();
 });
 it("uses an independent cost route and retains scanner and optimistic version checks",()=>{
  const ui=read("components/pos-preview/rw-reference-cost.tsx");
  const table=read("components/pos-preview/stock-products-table.tsx");
  const page=read("app/preview/pos/stock/page.tsx");
  expect(ui).toContain("/api/backoffice/rw-catalog/reference-cost");
  expect(ui).toContain("expectedUpdatedAt:selected.updated_at");
  expect(ui).toContain("costInput.current?.focus()");
  expect(table).toContain('key={branchId+":cost"}');
  expect(table).toContain("rw_reference_cost");
  expect(page).toContain('process.env.RW_REFERENCE_COST_ENABLED==="true"');
 });
});
