import {describe,expect,it} from "vitest";
import {reconcileOpticalRetailShift,type OpticalRetailOrder,type OpticalRetailPayment} from "../../src/lib/optical-shift-retail-reconciliation";

const openedAt="2026-11-28T08:59:01Z",cutoffAt=new Date("2026-11-28T17:00:00Z");
const time="2026-11-28T09:05:00Z";
const order:OpticalRetailOrder={id:"order-1",status:"completed",created_at:time,payment_completed_at:time,total_amount:3000000,grand_total:3000000,paid_total:3000000,metadata:{currency_code:"LAK"}};
const payment:OpticalRetailPayment={order_id:order.id,method:"cash",amount:3000000,status:"paid",created_at:time,received_at:time,shift_id:"shift-1",metadata:null};
const run=(orders:OpticalRetailOrder[]=[],payments:OpticalRetailPayment[]=[])=>reconcileOpticalRetailShift({orders,payments,shiftId:"shift-1",currency:"LAK",openedAt,cutoffAt});

describe("P0 CUSTOM Optical retail reconciliation",()=>{
  it("accepts zero sales",()=>expect(run()).toEqual({ok:true,cash:0,transfer:0}));
  it("accepts a terminal cancelled unpaid bill without inventing currency",()=>expect(run([{...order,status:"cancelled",paid_total:0,payment_completed_at:null,metadata:null}])).toEqual({ok:true,cash:0,transfer:0}));
  it("refuses cancelled bills with payment evidence",()=>expect(run([{...order,status:"cancelled",paid_total:0,payment_completed_at:null}], [payment]).ok).toBe(false));
  it("refuses a queued bill",()=>expect(run([{...order,status:"queued"}]).ok).toBe(false));
  it("reconciles cash",()=>expect(run([order],[payment])).toEqual({ok:true,cash:3000000,transfer:0}));
  it("reconciles transfer",()=>expect(run([order],[{...payment,method:"bank_transfer"}])).toEqual({ok:true,cash:0,transfer:3000000}));
  it("reconciles split tender once, including legacy null shift_id",()=>expect(run([order],[{...payment,amount:1000000,shift_id:null},{...payment,method:"bank_transfer",amount:2000000}])).toEqual({ok:true,cash:1000000,transfer:2000000}));
  it("allows canonical one-minor-unit tolerance but counts actual payments",()=>{
    expect(run([{...order,paid_total:2999999.99}],[{...payment,amount:2999999.99}])).toEqual({ok:true,cash:2999999.99,transfer:0});
    expect(run([{...order,paid_total:2999999.98}],[{...payment,amount:2999999.98}]).ok).toBe(false);
    expect(run([{...order,paid_total:2999999.99}],[payment]).ok).toBe(false);
  });
  it("rejects missing or conflicting currency",()=>{
    expect(run([{...order,metadata:null}],[payment]).ok).toBe(false);
    expect(run([order],[{...payment,metadata:{currency_code:"THB"}}]).ok).toBe(false);
  });
  it("rejects late creation, receipt or completion",()=>{
    expect(run([order],[{...payment,created_at:cutoffAt.toISOString()}]).ok).toBe(false);
    expect(run([order],[{...payment,received_at:cutoffAt.toISOString()}]).ok).toBe(false);
    expect(run([{...order,payment_completed_at:cutoffAt.toISOString()}],[payment]).ok).toBe(false);
  });
  it("rejects wrong shift, unknown order and unpaid amounts",()=>{
    expect(run([order],[{...payment,shift_id:"other"}]).ok).toBe(false);
    expect(run([order],[{...payment,order_id:"other"}]).ok).toBe(false);
    expect(run([order],[{...payment,status:"pending"}]).ok).toBe(false);
    expect(run([order],[{...payment,amount:2999999}]).ok).toBe(false);
    expect(run([order],[payment,payment]).ok).toBe(false);
  });
});
