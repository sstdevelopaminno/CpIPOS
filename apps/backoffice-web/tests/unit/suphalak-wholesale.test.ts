import { describe, expect, it } from "vitest";
import { getSuphalakWholesalePrice, getSuphalakWholesaleQuote, isSuphalakWholesaleShortcut, suphalakWholesaleEnabled, validateSuphalakCounterLine } from "@/lib/retail-wholesale/suphalak-wholesale";
import { buildCheckoutSubmitPayload } from "@/components/pos/features/checkout-flow";
import { buildSanitizedOrderSubmitPayload } from "@/components/pos/services/pos-sales-service-module";
import { hasUnreleasedRwCheckout } from "@/lib/retail-wholesale/canonical-boundary";

describe("Suphalak 001 explicit wholesale", () => {
  const t="5abc8248-7218-43fa-8e93-a3c64b74b81e", b="deb0edfd-28eb-4e4f-ac2b-b31521818f71";
  const product = {rw_wholesale_price:30};
  it("requires the exact branch and an explicit server-side rollout flag", () => {
    expect(suphalakWholesaleEnabled(t,b,undefined)).toBe(false);
    expect(suphalakWholesaleEnabled(t,b,"false")).toBe(false);
    expect(suphalakWholesaleEnabled(t,"other","true")).toBe(false);
    expect(suphalakWholesaleEnabled("other",b,"true")).toBe(false);
    expect(suphalakWholesaleEnabled(t,b,"true")).toBe(true);
  });
  it("uses a positive catalog price at one piece when minimum is missing", () => {
    expect(getSuphalakWholesalePrice(35,product,1)).toEqual({ok:true,unitPrice:30,minimum:1});
    expect(getSuphalakWholesalePrice(35,{rw_wholesale_price:"30.25",rw_wholesale_min_pieces:null},3)).toEqual({ok:true,unitPrice:30.25,minimum:1});
    expect(getSuphalakWholesalePrice(35,{rw_wholesale_price:30,rw_wholesale_min_pieces:5},4)).toEqual({ok:false,code:"rw_wholesale_minimum_not_met"});
    expect(getSuphalakWholesalePrice(35,{rw_wholesale_price:30,rw_wholesale_min_pieces:5},5)).toEqual({ok:true,unitPrice:30,minimum:5});
  });
  it("provides a read-only scanner quote without weakening minimum enforcement", () => {
    const metadata={...product,rw_wholesale_min_pieces:3};
    expect(getSuphalakWholesaleQuote(35,metadata)).toEqual({ok:true,unitPrice:30,minimum:3});
    expect(getSuphalakWholesalePrice(35,metadata,1).ok).toBe(false);
    expect(validateSuphalakCounterLine({mode:"wholesale",requestedPrice:30,quantity:2,retail:35,metadata,special:null}).ok).toBe(false);
    expect(validateSuphalakCounterLine({mode:"wholesale",requestedPrice:30,quantity:3,retail:35,metadata,special:null}).ok).toBe(true);
  });
  it("recognizes the G shortcut on physical keyboards, without hijacking tablet Thai text or modifiers", () => {
    const event={key:"g",code:"KeyG",ctrlKey:false,metaKey:false,altKey:false,isComposing:false};
    expect(isSuphalakWholesaleShortcut(event,false)).toBe(true);
    expect(isSuphalakWholesaleShortcut({...event,key:"G"},false)).toBe(true);
    expect(isSuphalakWholesaleShortcut({...event,key:"เ"},false)).toBe(false);
    expect(isSuphalakWholesaleShortcut({...event,key:"เ"},true)).toBe(true);
    for(const patch of [{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{key:"x",code:"KeyX"}])
      expect(isSuphalakWholesaleShortcut({...event,...patch},true)).toBe(false);
  });
  it("never converts missing or invalid wholesale price into free or retail sales", () => {
    for(const metadata of [null,{}, {rw_wholesale_price:0}, {rw_wholesale_price:36}, {rw_wholesale_price:-5}, {rw_wholesale_price:"1e2"}])
      expect(getSuphalakWholesalePrice(35,metadata,1).ok).toBe(false);
    expect(getSuphalakWholesalePrice(35,{...product,rw_wholesale_min_pieces:true},1).ok).toBe(false);
    expect(getSuphalakWholesalePrice(35,product,0).ok).toBe(false);
    expect(getSuphalakWholesalePrice(35,product,10000).ok).toBe(false);
  });
  it("rejects tampered or stale quoted prices; removing the marker cannot get a lower price", () => {
    const base={quantity:2,retail:35,metadata:product,special:null};
    expect(validateSuphalakCounterLine({...base,mode:"wholesale",requestedPrice:30})).toEqual({ok:true,unitPrice:30});
    expect(validateSuphalakCounterLine({...base,mode:"wholesale",requestedPrice:1}).ok).toBe(false);
    expect(validateSuphalakCounterLine({...base,mode:"wholesale",requestedPrice:31}).ok).toBe(false);
    expect(validateSuphalakCounterLine({...base,mode:undefined,requestedPrice:30}).ok).toBe(false);
    expect(validateSuphalakCounterLine({...base,mode:undefined,requestedPrice:35})).toEqual({ok:true,unitPrice:35});
    expect(validateSuphalakCounterLine({...base,mode:undefined,requestedPrice:32,special:32})).toEqual({ok:true,unitPrice:32});
    expect(validateSuphalakCounterLine({...base,mode:"invalid",requestedPrice:30}).ok).toBe(false);
  });
  it("carries mixed retail and wholesale lines through the original checkout payload without changing amount", () => {
    const built=buildCheckoutSubmitPayload({idempotencyKey:"request-1",activeOrder:null,shiftId:"shift",orderType:"takeaway",subtotal:95,summaryDiscount:0,cart:[
      {cart_line_id:"p",product_id:"p",name:"product",price:35,quantity:1},
      {cart_line_id:"p:rw-wholesale",product_id:"p",name:"product",price:30,quantity:2,rw_price_mode:"wholesale",notes:"ขายส่ง"}
    ]});
    const body=buildSanitizedOrderSubmitPayload(built.payload);
    expect(body.items).toEqual([{product_id:"p",quantity:1,unit_price:35,notes:null},{product_id:"p",quantity:2,unit_price:30,notes:"ขายส่ง",rw_price_mode:"wholesale"}]);
    expect(body.items.reduce((total,l)=>total+(l.unit_price??0)*l.quantity,0)).toBe(95);
    expect(body.items.reduce((total,l)=>total+l.quantity,0)).toBe(3);
    expect(hasUnreleasedRwCheckout(body)).toBe(false);
    expect(hasUnreleasedRwCheckout({...body,rw_checkout_id:"not-released"})).toBe(true);
  });
});
