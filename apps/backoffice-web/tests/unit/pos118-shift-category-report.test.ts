import { test } from "vitest";
import assert from "node:assert/strict";
import { buildPos118ShiftCategoryAppendix } from "../../src/lib/pos/pos118-shift-category-report";

test("exact sold category appendix aggregates portions, excludes cancelled and unpaid, labels catalog fallback", () => {
  const { text, html } = buildPos118ShiftCategoryAppendix([
    { order_id:"paid", product_id:"a", quantity:2, line_total:"120.00" },
    { order_id:"paid", product_id:"b", quantity:1, line_total:"65.00" },
    { order_id:"paid", product_id:"c", quantity:1, line_total:"10.00" },
    { order_id:"paid", product_id:"b", quantity:0, line_total:0, metadata:{bill_line_state:"cancelled"} },
    { order_id:"paid", product_id:"b", quantity:1, line_total:65, metadata:{bill_line_state:"cancelled"} },
    { order_id:"unpaid", product_id:"b", quantity:5, line_total:325 }
  ], ["paid"], [{id:"a",category:"ก๋วยเตี๋ยวน้ำ"},{id:"b",category:"ก๋วยเตี๋ยวน้ำ"},{id:"c",category:"น้ำดื่ม"}]);
  assert.match(text, /ก๋วยเตี๋ยวน้ำ \| 3 ชาม \| 185\.00/);
  assert.match(text, /น้ำดื่ม \| 1 \| 10\.00/);
  assert.match(html, /จำนวน 3 ชาม/);
  assert.match(text, /หมวดหมู่ตามทะเบียนสินค้าปัจจุบัน/);
  assert.ok(!text.includes("325"));
  assert.ok(!text.includes("รหัสสินค้า"));
});

test("category appendix escapes HTML and reports missing category without leaking identifiers", () => {
  const report=buildPos118ShiftCategoryAppendix([
    {order_id:"paid",product_id:"a",quantity:1,line_total:5},
    {order_id:"paid",product_id:"unknown",quantity:2,line_total:10}
  ],["paid"],[{id:"a",category:"<script>alert(1)</script>"}]);
  assert.ok(!report.html.includes("<script>"));
  assert.ok(report.html.includes("&lt;script&gt;"));
  assert.match(report.text,/ไม่ระบุหมวดหมู่/);
  assert.ok(!report.text.includes("unknown"));
});

test("empty shift prints no sales rather than invented zero categories", () => {
  const report=buildPos118ShiftCategoryAppendix([],[],[]);
  assert.match(report.text,/ไม่มีรายการขาย/);
  assert.ok(!report.text.includes("หมวดหมู่ตามทะเบียนสินค้าปัจจุบัน"));
});

test("raw print payload cannot include a catalog control character", () => {
  const report=buildPos118ShiftCategoryAppendix([{order_id:"paid",product_id:"a",quantity:1,line_total:5}],["paid"],[{id:"a",category:"หมวด\u001b@\nอาหาร"}]);
  assert.ok(!report.text.includes("\u001b"));
  assert.match(report.text,/หมวด @ อาหาร/);
});
