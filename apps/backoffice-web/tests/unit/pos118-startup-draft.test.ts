import { describe, expect, it } from "vitest";
import { pos118RestoredStartupMode } from "@/lib/pos/pos118-startup-draft";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";
const scope={tenantId:POS118_CHOICE_SCOPE.tenant_id,branchId:POS118_CHOICE_SCOPE.branch_id};
const grants={takeaway:true,dine_in:true};
const table="d3d37678-b2d3-43e8-a939-9c73dbd50bde";
const store=(overrides:Record<string,string>={})=>{
  const values={"pos_scope_v001":scope.tenantId+":"+scope.branchId,...overrides};
  return {getItem:(k:string)=>(values as Record<string,string>)[k]??null};
};
describe("POS118 restored startup mode",()=>{
  it("continues an existing authorized table rather than forcing the preferred home mode",()=>{
    expect(pos118RestoredStartupMode(store({"pos_dine_in_selected_table_v001":table}),scope,true,grants)).toBe("dine_in");
  });
  it("keeps the blocker for a conflicting active order rather than changing its context",()=>{
    expect(pos118RestoredStartupMode(store({
      "pos_dine_in_selected_table_v001":table,
      "pos_active_order_v001":JSON.stringify({id:"order",order_no:"B1",status:"queued",order_type:"takeaway"})
    }),scope,true,grants)).toBeNull();
  });
  it("continues takeaway work only when it is authorized",()=>{
    const saved=store({"pos_sales_cart_v012":JSON.stringify([{product_id:"item",quantity:1}])});
    expect(pos118RestoredStartupMode(saved,scope,true,grants)).toBe("home");
    expect(pos118RestoredStartupMode(saved,scope,true,{...grants,takeaway:false})).toBeNull();
  });
  it("does not override the usual mode when the device or storage belongs elsewhere, grants are missing, or no draft exists",()=>{
    const selected=store({"pos_dine_in_selected_table_v001":table});
    expect(pos118RestoredStartupMode(selected,scope,false,grants)).toBeNull();
    expect(pos118RestoredStartupMode(selected,{...scope,branchId:"other"},true,grants)).toBeNull();
    expect(pos118RestoredStartupMode(store({"pos_scope_v001":"other:branch","pos_dine_in_selected_table_v001":table}),scope,true,grants)).toBeNull();
    expect(pos118RestoredStartupMode(selected,scope,true,{...grants,dine_in:false})).toBeNull();
    expect(pos118RestoredStartupMode(store(),scope,true,grants)).toBeNull();
  });
  it("does not infer takeaway from malformed or table-linked orders or payments",()=>{
    for(const [key,value] of [
      ["pos_active_order_v001",JSON.stringify({id:"order",order_type:"dine_in",table_id:table})],
      ["pos_pending_payment_queue_v001",JSON.stringify([{payload:{order_type:"dine_in"}}])],
      ["pos_pending_submit_v012",JSON.stringify({payload:{order_type:"dine_in",table_id:table}})],
      ["pos_sales_cart_v012","bad-json"]
    ]) expect(pos118RestoredStartupMode(store({[key]:value}),scope,true,grants)).toBeNull();
  });
});
