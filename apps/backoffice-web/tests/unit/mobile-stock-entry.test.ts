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
