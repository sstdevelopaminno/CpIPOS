import {describe,it,expect} from "vitest";
import {mobileCatalogPricing} from "../../src/lib/retail-wholesale/mobile-catalog-pricing";
const row={id:"00000000-0000-4000-8000-000000000001",sku:"001",name:"Synthetic",price:930,sell_unit:"ลัง",metadata:{rw_wholesale_price:920},updated_at:"2026-12-17T08:00:00Z"};
describe("mobile catalog prices from existing selling units",()=>{
  it.each(["ลัง","แพ็ค","ขวด","มัด","ถุง"])("preserves %s as the stored base unit without inferred conversion",sell_unit=>{
    expect(mobileCatalogPricing({...row,sell_unit})).toMatchObject({
      sell_unit,retail_unit_price_minor:93000,wholesale_unit_price_minor:92000,
      wholesale_applied:true,wholesale_ready:true,units:["piece"],pack_base_units:null,carton_base_units:null
    });
  });
  it("shows the actual single-unit price, rather than advertising a quantity threshold price prematurely",()=>{
    expect(mobileCatalogPricing({...row,metadata:{rw_wholesale_price:920,rw_wholesale_min_pieces:2,rw_pack_pieces:12}}))
      .toMatchObject({wholesale_unit_price_minor:93000,wholesale_applied:false,units:["piece","pack"],pack_base_units:12});
  });
  it("does not invent a valid wholesale or base unit",()=>{
    expect(mobileCatalogPricing({...row,sell_unit:null,metadata:{rw_wholesale_price:0}}))
      .toMatchObject({sell_unit:"หน่วยขาย",retail_unit_price_minor:93000,wholesale_unit_price_minor:null,wholesale_ready:false});
    expect(mobileCatalogPricing({...row,price:0})).toMatchObject({revision:null,units:[],retail_unit_price_minor:null});
  });
  it("does not modify the existing product metadata",()=>{
    const before=JSON.stringify(row);
    mobileCatalogPricing(row);
    expect(JSON.stringify(row)).toBe(before);
  });
});
