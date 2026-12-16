import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const load=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical scoped management actions",()=>{
 it("uses a narrow general edit without rewriting linked stock fields",()=>{
   const api=load("app/api/pos/optical/catalog/route.ts");
   const narrow=api.split('if(body.edit_fields==="general")')[1].split("const item=parseItem")[0];
   expect(narrow).toContain('["name","sku","note"]');
   expect(narrow).toContain('eq("branch_id",ctx.branchId)');
   expect(narrow).toContain('eq("updated_at",product.updated_at)');
   expect(narrow).not.toContain("price:");
   expect(narrow).not.toContain("sell_unit");
   expect(api).toContain("getOpticalManageBranchScope(scope,branches)");
   expect(api).toContain("if(bin)return response(\"optical_catalog_stock_linked\"");
   expect(api).toContain('updateQuery.eq("updated_at",product.updated_at)');
   expect(api).toContain('archiveQuery.eq("updated_at",product.updated_at)');
   expect(api).toContain("body.expected_product_at!==product.updated_at");
   expect(narrow).not.toContain("optical_stock_bins");
   const ui=load("components/pos/optical-stock-workspace.tsx");
   expect(ui).toContain('edit_fields:"general"');
   expect(ui).toContain('disabled={linkedEdit} value={draft.lens_axis}');
   expect(ui).toContain("ลบออกจากหน้าขาย (เก็บประวัติ)");
   expect(ui).toContain('data-testid="optical-delete-product"');
   expect(ui).not.toContain('row.is_active&&!row.opticalBin&&!row.recipeAttached?<button');
   expect(ui).toContain("archive_if_referenced:true");
   expect(api).toContain("deleted:false,archived:true");
   expect(api).toContain('from("optical_stock_adjustments")');
   expect(api).toContain('from("optical_pos_sale_stock_ledger")');
   expect(api).toContain('deleteQuery.eq("updated_at",product.updated_at)');
 });
 it("keeps note correction separate from paid reversal and legacy payment mutations",()=>{
   const api=load("app/api/pos/optical/sales-history/notes/route.ts");
   for(const rule of ['scope.session.role!=="owner"&&scope.session.role!=="manager"','eq("branch_id",branchId)','eq("shift_id",shift.id)','eq("status","queued")','eq("paid_total",0)','is("payment_completed_at",null)','eq("requested_by",userId)','is("consumed_at",null)','eq("action","sales_record_edit")','eq("updated_at",order.data.updated_at)'])expect(api).toContain(rule);
   expect(api).not.toContain('from("payments")');
   expect(api).not.toContain("void_order_and_restore_stock_tx");
   const ui=load("components/pos-preview/pos-optical-basic-sales-history.tsx");
   expect(ui).toContain('item.branchId===currentBranchId&&item.saleStatus==="open"');
   expect(ui).toContain("shiftBillRecoveryHref");
   expect(ui).toContain('action="sales_record_edit"');
   expect(ui).toContain("expected_note:target.notes??null");
   expect(api.indexOf("(order.data.notes??null)!==body.expected_note")).toBeGreaterThan(-1);
   expect(api.indexOf("(order.data.notes??null)!==body.expected_note")).toBeLessThan(api.indexOf("const consumed="));
 });
});

 it("exposes authorized atomic type correction without bypassing stock locks",()=>{const ui=load("components/pos/optical-stock-workspace.tsx");const api=load("app/api/pos/optical/catalog/route.ts");expect(ui).toContain('data-testid="optical-spec-kind"');expect(ui).toContain('item:modal==="spec"?{kind:draft.kind');expect(api).toContain('OPTICAL_SPEC_TYPE_HISTORY');expect(api).toContain('p_fields:{kind:item.kind');});
