import {describe,it,expect} from "vitest";
import {optionalExecutiveSource,parseExecutiveSales,parseExecutiveAr,parseExecutiveAp,parseExecutiveWarehouse,parseExecutiveDashboard,parseExecutiveNativeCash} from "../../src/lib/retail-wholesale/executive-dashboard";
const branchId="00000000-0000-0000-0000-000000000011",from="2026-12-01",to="2026-12-05";
const totals={netMinor:"93600",cogsMinor:"48000",profitMinor:"45600",invoiceCount:1,mismatchCount:0,unrecognizedFulfillmentCount:1};
const sale={source:"credit_fulfillment_candidate",scope:"authorized_owner_branches_only",checkoutEnabled:false,canonicalGlPosted:false,branchId,from,to,branchCount:1,branches:[{branchId,name:"Branch",...totals}],current:{...totals,grossMinor:"98400",discountMinor:"4800",productCount:1,products:[{productId:"P1",sku:"000789",quantity:"48",netMinor:"93600",cogsMinor:"48000",profitMinor:"45600"}]},daily:[{date:to,netMinor:"93600",cogsMinor:"48000",profitMinor:"45600"}]};
const ar={checkoutEnabled:false,asOf:to,outstandingMinor:60152,openCount:1,buckets:{"1_30":{amountMinor:60152,count:1}}};
const ap={checkoutEnabled:false,asOf:to,postedOutstandingMinor:67000,postedOverdueMinor:500,pendingInvoiceMinor:12000,pendingPaymentMinor:67000,invoiceCount:2,aging:{current:66500,"1_30":500,"31_60":0,"61_90":0,"91_plus":0}};
const wh={checkoutEnabled:false,glPosted:false,warehouses:[{id:"w1",code:"W1",name:"Warehouse",active:true,quantity:"10",carrying_minor:"900719925474099300"}],transitMinor:"1234"};
describe("RW executive dashboard source contracts",()=>{
 it("reconciles daily, product and branch totals and excludes VAT from profit",()=>{
  const s=parseExecutiveSales(sale,branchId,from,to);
  expect(s.current.profitMinor).toBe("45600");
  expect(()=>parseExecutiveSales({...sale,branchId:"other"},branchId,from,to)).toThrow();
  expect(()=>parseExecutiveSales({...sale,daily:[]},branchId,from,to)).toThrow();
  expect(()=>parseExecutiveSales({...sale,branches:[{...sale.branches[0],netMinor:"1"}]},branchId,from,to)).toThrow();
  expect(()=>parseExecutiveSales({...sale,current:{...sale.current,profitMinor:"45601"}},branchId,from,to)).toThrow();
  expect(()=>parseExecutiveSales({...sale,canonicalGlPosted:true},branchId,from,to)).toThrow();
 });
 it("reconciles AR and AP aging without counting proposed payments as paid",()=>{
  expect(parseExecutiveAr(ar).buckets.current.amountMinor).toBe("0");
  expect(parseExecutiveAp(ap).postedOutstandingMinor).toBe("67000");
  expect(()=>parseExecutiveAr({...ar,outstandingMinor:0})).toThrow();
  expect(()=>parseExecutiveAp({...ap,postedOutstandingMinor:0})).toThrow();
  expect(()=>parseExecutiveAp({...ap,postedOverdueMinor:0})).toThrow();
 });
 it("keeps native original cash reports separate, validates paid amounts and refuses refund-adjusted claims",()=>{
  const n={source:"native_cash_originals_candidate",checkoutEnabled:false,canonicalGlPosted:false,refundAdjusted:false,branchId,from,to,receiptCount:2,mismatchCount:0,netMinor:"101550",vatMinor:"0",paidMinor:"101550",cogsMinor:"41520",profitMinor:"60030"};
  expect(parseExecutiveNativeCash(n,branchId,from,to).profitMinor).toBe("60030");
  for(const v of [{...n,paidMinor:"101551"},{...n,refundAdjusted:true},{...n,mismatchCount:3},{...n,branchId:"other"}])expect(()=>parseExecutiveNativeCash(v,branchId,from,to)).toThrow();
  const report=parseExecutiveDashboard({source:"rw_executive_candidate",branchId,from,to,checkoutEnabled:false,nativeSales:n,sales:sale,ar,ap,warehouse:wh},branchId,from,to);
  expect(report.nativeSales?.paidMinor).toBe("101550");expect(report.sales?.current.netMinor).toBe("93600");
 });
 it("preserves bigint money and tenant scope and rejects missing sources instead of zero",()=>{
  expect(parseExecutiveWarehouse(wh).carryingMinor).toBe("900719925474099300");
  expect(optionalExecutiveSource(null,parseExecutiveWarehouse)).toBeNull();
  expect(optionalExecutiveSource({...ar,outstandingMinor:Number.MAX_SAFE_INTEGER+1},parseExecutiveAr)).toBeNull();
  const payload={source:"rw_executive_candidate",branchId,from,to,checkoutEnabled:false,nativeSales:null,sales:parseExecutiveSales(sale,branchId,from,to),ar:parseExecutiveAr(ar),ap:parseExecutiveAp(ap),warehouse:null};
  const d=parseExecutiveDashboard(payload,branchId,from,to);expect(d.warehouse).toBeNull();expect(d.nativeSales).toBeNull();expect(d.sales?.current.netMinor).toBe("93600");expect(d.ap?.pendingPaymentMinor).toBe("67000");
  expect(()=>parseExecutiveDashboard({...payload,nativeSales:{total:100}},branchId,from,to)).toThrow();
 });
});
