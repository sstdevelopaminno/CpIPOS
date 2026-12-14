import { expect, it } from "vitest";
import { consumeStockEntry } from "@/lib/retail-wholesale/mobile-stock-entry";
import { rwStockSearch } from "@/lib/retail-wholesale/stock-toolbar";

it("uses a one-time fixed stock destination only for fresh entries",()=>{
  let value:string|null="100";
  const store={getItem:()=>value, removeItem:()=>{value=null;}};
  expect(consumeStockEntry(store,"/preview/pos",101)).toBe("/mobile/stock");
  expect(consumeStockEntry(store,"/preview/pos",102)).toBeNull();
  for(const input of ["0","https://example.org","100","9999999"]){
    value=input;
    expect(consumeStockEntry(store,"/preview/pos",900100)).toBeNull();
  }
  value="100";
  expect(consumeStockEntry(store,"/preview/pos/kitchen",101)).toBeNull();
});
it("only preselects a single exact active SKU and retains leading zeros",()=>{
  const item={id:"1",sku:"001234",name:"Paper",is_active:true};
  expect(rwStockSearch([item],"001234").exact).toBe(item);
  expect(rwStockSearch([item],"1234").exact).toBeNull();
  expect(rwStockSearch([item,{...item,id:"2"}],"001234").exact).toBeNull();
  expect(rwStockSearch([{...item,is_active:false}],"001234").exact).toBeNull();
});

it("returns no products for blank mobile inventory searches and supports scanning afterward",()=>{
  const products=Array.from({length:958},(_,i)=>({id:String(i),sku:String(i).padStart(6,"0"),name:"Product "+i,is_active:true}));
  for(const query of [""," ","\t"]) expect(rwStockSearch(products,query)).toEqual({exact:null,items:[]});
  expect(rwStockSearch(products,"000958").items).toEqual([]);
  expect(rwStockSearch(products,"000957").exact).toBe(products[957]);
  expect(rwStockSearch(products,"Product 1").items.length).toBeGreaterThan(0);
  expect(rwStockSearch(products,"").items).toEqual([]);
});
