import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({from:vi.fn()}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({from:mock.from})}));
import { publishPos118CheckoutMethod } from "@/lib/pos/pos118-checkout-method";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";
const args={...POS118_CHOICE_SCOPE, tableId:"table",orderId:"order",sessionId:"session",method:"bank_transfer" as const};
const session={metadata:{payment_lock_status:"pending_payment",payment_lock_updated_at:"lock-1",other:"keep"},
  updated_at:"revision-1",status:"pending_payment",order_id:"order",closed_at:null};
const order={id:"order",updated_at:"order-revision",grand_total:"320.00",paid_total:0,status:"queued"};
function setup(opts:{session?:unknown;order?:unknown;updated?:unknown}={}){
  const events:{table:string;where:[string,unknown][];write?:unknown}[]=[];
  const responses:Record<string,unknown[]>={table_bill_sessions:[opts.session??session,opts.updated===undefined?{id:"session"}:opts.updated],orders:[opts.order??order]};
  mock.from.mockImplementation((table:string)=>{
    const e:{table:string;where:[string,unknown][];write?:unknown}={table,where:[]};events.push(e);
    const builder={select:()=>builder,eq:(key:string,value:unknown)=>{e.where.push([key,value]);return builder;},is:(key:string,value:unknown)=>{e.where.push([key,value]);return builder;},update:(value:unknown)=>{e.write=value;return builder;},maybeSingle:async()=>({data:responses[table].shift(),error:null})};
    return builder;
  });
  return events;
}
describe("POS118 cashier payment presentation",()=>{
  beforeEach(()=>vi.clearAllMocks());
  it("writes method metadata only for the exact locked table, order and revision", async()=>{
    const events=setup();
    await publishPos118CheckoutMethod(args);
    const write=events.find(e=>e.write!==undefined)!;
    expect(write.table).toBe("table_bill_sessions");
    expect(write.where).toEqual(expect.arrayContaining([["tenant_id",args.tenant_id],["branch_id",args.branch_id],["id",args.sessionId],["table_id",args.tableId],["order_id",args.orderId],["status","pending_payment"],["closed_at",null],["updated_at","revision-1"],["metadata->>payment_lock_updated_at","lock-1"]]));
    expect(write.write).toEqual({metadata:{...session.metadata,pos118_qr_checkout:{method:"bank_transfer",order_id:"order",order_revision:"order-revision",lock_revision:"lock-1",total:320}}});
  });
  it("fails closed for another branch and does not touch the database",async()=>{
    await expect(publishPos118CheckoutMethod({...args,branch_id:"other"})).rejects.toThrow("pos118_checkout_scope");
    expect(mock.from).not.toHaveBeenCalled();
  });
  it.each([{session:{...session,status:"ordering"}},{session:{...session,closed_at:"now"}},{order:{...order,paid_total:100}}])("does not publish on unsafe bill %#", async(opts)=>{
    const events=setup(opts);
    await expect(publishPos118CheckoutMethod(args)).rejects.toThrow("pos118_checkout_changed");
    expect(events.every(e=>!e.write)).toBe(true);
  });
  it("fails closed when a concurrent update invalidates the compare-and-swap", async()=>{
    setup({updated:null});
    await expect(publishPos118CheckoutMethod(args)).rejects.toThrow("pos118_checkout_changed");
  });
});
