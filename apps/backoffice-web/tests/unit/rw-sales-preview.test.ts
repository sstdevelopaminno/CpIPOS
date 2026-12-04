import {describe,it,expect} from "vitest";
import {mapCatalogRule,quoteCart,simulateSale,simulateReceipt,aging,exposure,previewRevenue} from "../../src/lib/retail-wholesale/sales-preview";
import {rwSalesPreviewAllowed} from "../../src/lib/retail-wholesale/sales-preview-policy";
const rule=mapCatalogRule({id:"p",sku:"SKU",name:"P",price:5,metadata:{rw_wholesale_price:4,rw_wholesale_min_pieces:6,rw_pack_pieces:3,rw_carton_pieces:6}})!;
const customer={id:"c",name:"Synthetic",limitMinor:3000};
describe("RW sales preview",()=>{
 it("uses configured product price and conversion; no guessed units or thresholds",()=>{expect(quoteCart([rule],[{productId:"p",unit:"carton",quantity:1}]).totalMinor).toBe(2400);expect(quoteCart([rule],[{productId:"p",unit:"pack",quantity:1}]).totalMinor).toBe(1500);const unconfigured=mapCatalogRule({id:"p",sku:"S",name:"P",price:5,metadata:{rw_wholesale_price:4}})!;expect(unconfigured.wholesaleMinor).toBeNull();expect(()=>quoteCart([unconfigured],[{productId:"p",unit:"carton",quantity:1}])).toThrow();});
 it("keeps explicit retail and wholesale quotes distinct and snapshots the same simulated total",()=>{
  const cart=[{productId:"p",unit:"carton" as const,quantity:1}];
  const retail=quoteCart([rule],cart,"retail"),wholesale=quoteCart([rule],cart,"wholesale");
  expect(retail).toMatchObject({totalMinor:3000,lines:[{baseQuantity:6,unitPriceSatang:500,appliedTier:null}]});
  expect(wholesale).toMatchObject({totalMinor:2400,lines:[{baseQuantity:6,unitPriceSatang:400,appliedTier:6}]});
  expect(quoteCart([rule],cart)).toEqual(wholesale);
  expect(quoteCart([rule],[{productId:"p",unit:"pack",quantity:1}],"wholesale").totalMinor).toBe(1500);
  const input={id:"mode",rules:[rule],cart,method:"cash" as const,customer:null,date:"2026-12-03",due:null,sales:[],receipts:[]};
  expect(simulateSale({...input,priceMode:"retail"})).toMatchObject(retail);
  expect(simulateSale({...input,priceMode:"wholesale"})).toMatchObject(wholesale);
  expect(()=>simulateSale({...input,method:"credit",customer:{...customer,limitMinor:2500},due:"2026-12-31",priceMode:"retail"})).toThrow("RW_CREDIT_LIMIT_EXCEEDED");
  expect(simulateSale({...input,method:"credit",customer:{...customer,limitMinor:2500},due:"2026-12-31",priceMode:"wholesale"}).totalMinor).toBe(2400);
 });
 it("blocks credit excess, supports partial receipts and aging",()=>{const input={id:"s",rules:[rule],cart:[{productId:"p",unit:"carton" as const,quantity:1}],method:"credit" as const,customer,date:"2026-11-29",due:"2026-12-29",sales:[],receipts:[]};const s=simulateSale(input);expect(()=>simulateSale({...input,id:"s2",sales:[s]})).toThrow();const r=simulateReceipt({id:"r",saleId:s.id,date:"2026-12-01",method:"cash",amountMinor:1000},[s],[]);expect(exposure(customer.id,[s],[r])).toBe(1400);expect(aging([s],[r],"2027-01-05")[0]).toMatchObject({balance:1400,bucket:"1-30"});expect(()=>simulateReceipt({...r,id:"r2",amountMinor:1401},[s],[r])).toThrow();expect(previewRevenue(s)[0]).toMatchObject({account:"AR",debitMinor:2400});});
 it("refuses duplicate products and invalid fractional unit quantities",()=>{const l={productId:"p",unit:"piece" as const,quantity:1};expect(()=>quoteCart([rule],[l,l])).toThrow();expect(()=>quoteCart([rule],[{...l,quantity:1.5}])).toThrow();});
 it("denies production and disabled preview",()=>{const tenant="00000000-0000-0000-0000-000000000001",ref="abcdefghijklmnopqrst";const e={RW_SALES_UI_UAT_ENABLED:"true",VERCEL_ENV:"preview",RW_WAREHOUSE_UAT_ENABLED:"true",RW_WAREHOUSE_UAT_TENANT_ID:tenant,NEXT_PUBLIC_SUPABASE_URL:"https://"+ref+".supabase.co",RW_WAREHOUSE_UAT_PROJECT_REF:ref};expect(rwSalesPreviewAllowed(tenant,e)).toBe(true);expect(rwSalesPreviewAllowed(tenant,{...e,VERCEL_ENV:"production"})).toBe(false);expect(rwSalesPreviewAllowed(tenant,{...e,RW_SALES_UI_UAT_ENABLED:"false"})).toBe(false);});
});
