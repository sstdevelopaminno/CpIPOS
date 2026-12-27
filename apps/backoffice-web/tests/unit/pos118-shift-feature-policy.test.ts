import { test } from "vitest";
import assert from "node:assert/strict";
import {
  summarizePos118ShiftCategories,
  reconcilePos118Cash,
  pos118AutoSaleReceiptEnabled
} from "../../src/lib/pos/pos118-shift-feature-policy";

test("POS118 categories aggregate completed sold portions, not cancelled or queued items", () => {
  const result = summarizePos118ShiftCategories([
    {orderId:"a",quantity:2,lineTotal:"120.00",categorySnapshot:"ก๋วยเตี๋ยวน้ำ"},
    {orderId:"a",quantity:1,lineTotal:"70.00",categorySnapshot:"ก๋วยเตี๋ยวน้ำ"},
    {orderId:"a",quantity:0,lineTotal:0,categorySnapshot:"เกาเหลาน้ำ"},
    {orderId:"a",quantity:1,lineTotal:60,categorySnapshot:"เกาเหลาน้ำ",cancelled:true},
    {orderId:"b",quantity:1,lineTotal:60,categorySnapshot:"เกาเหลาน้ำ"},
    {orderId:"a",quantity:1,lineTotal:10,categorySnapshot:"น้ำดื่ม"}
  ],["a"]);
  assert.equal(result.length,2);
  assert.deepEqual(result.find(row=>row.category==="ก๋วยเตี๋ยวน้ำ"),{category:"ก๋วยเตี๋ยวน้ำ",quantity:3,displayUnit:"ชาม",grossSatang:19000,catalogFallback:false});
  assert.equal(result.find(row=>row.category==="น้ำดื่ม")?.displayUnit,null);
});

test("category snapshot outranks changed catalog and fallback is visible",()=>{
  const rows=summarizePos118ShiftCategories([
    {orderId:"a",quantity:"0.5",lineTotal:"12.25",categorySnapshot:"เดิม",catalogCategory:"ใหม่"},
    {orderId:"a",quantity:"1.25",lineTotal:"11.35",catalogCategory:"ใหม่"},
    {orderId:"a",quantity:1,lineTotal:1,catalogCategory:"81c69db0-930a-4312-9319-80fcf61b4449"}
  ],["a"]);
  assert.equal(rows.find(row=>row.category==="เดิม")?.catalogFallback,false);
  assert.equal(rows.find(row=>row.category==="ใหม่")?.catalogFallback,true);
  assert.ok(rows.some(row=>row.category==="ไม่ระบุหมวดหมู่"));
  assert.equal(rows.reduce((n,row)=>n+row.grossSatang,0),2460);
});

test("empty shift category report has no fabricated sales; invalid row fails closed",()=>{
  assert.deepEqual(summarizePos118ShiftCategories([],[]),[]);
  assert.throws(()=>summarizePos118ShiftCategories([{orderId:"a",quantity:0,lineTotal:1}],["a"]),/zero_quantity/);
  assert.throws(()=>summarizePos118ShiftCategories([{orderId:"a",quantity:-1,lineTotal:1}],["a"]),/invalid_decimal/);
});

test("cash expenses deduct row total once; do not multiply by quantity or include voided rows",()=>{
  assert.deepEqual(reconcilePos118Cash({
    shiftId:"active",openingCash:"500.00",confirmedCashSales:"1500.10",
    expenses:[{shiftId:"active",quantity:2,total:"300.05",voided:false},{shiftId:"active",quantity:1,total:99,voided:true}]
  }),{expenseSatang:30005,expectedCashSatang:170005});
});

test("new shift starts empty; negative expected cash is not hidden",()=>{
  assert.deepEqual(reconcilePos118Cash({shiftId:"new",openingCash:100,confirmedCashSales:0,expenses:[]}),{expenseSatang:0,expectedCashSatang:10000});
  assert.deepEqual(reconcilePos118Cash({shiftId:"new",openingCash:100,confirmedCashSales:0,expenses:[{shiftId:"new",quantity:1,total:125,voided:false}]}),{expenseSatang:12500,expectedCashSatang:-2500});
});

test("expense reconciliation rejects cross-shift records, nonpositive and malformed amounts",()=>{
  const base={shiftId:"new",openingCash:100,confirmedCashSales:0};
  assert.throws(()=>reconcilePos118Cash({...base,expenses:[{shiftId:"old",quantity:1,total:10,voided:false}]}),/expense_shift_mismatch/);
  assert.throws(()=>reconcilePos118Cash({...base,expenses:[{shiftId:"new",quantity:0,total:10,voided:false}]}),/invalid_expense_quantity/);
  assert.throws(()=>reconcilePos118Cash({...base,expenses:[{shiftId:"new",quantity:1,total:0,voided:false}]}),/invalid_expense_total/);
  assert.throws(()=>reconcilePos118Cash({...base,expenses:[{shiftId:"new",quantity:1,total:"1.001",voided:false}]}),/invalid_decimal/);
});

test("automatic sale receipt default retained; manual suppresses only auto sale receipt",()=>{
  assert.equal(pos118AutoSaleReceiptEnabled(null),true);
  assert.equal(pos118AutoSaleReceiptEnabled("automatic"),true);
  assert.equal(pos118AutoSaleReceiptEnabled("manual"),false);
});
