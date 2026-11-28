import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src=(path:string)=>readFileSync(resolve(process.cwd(),path),"utf8");

describe("Recycling closed-today shift state",()=>{
  const current=src("src/app/api/pos/recycling/shifts/current/route.ts");
  const open=src("src/app/api/pos/shifts/open/route.ts");
  const control=src("src/components/pos/recycling-shift-control.tsx");

  it("returns a read-only closed-today marker scoped to this tenant, branch and terminal",()=>{
    expect(current).toContain('if (!row) {');
    expect(current).toContain('recyclingBusinessDayKey(new Date())');
    expect(current).toContain('startOfOpticalLocalDateUtc(today, "Asia/Bangkok")');
    expect(current).toContain('.eq("tenant_id",scope.session.tenant_id)');
    expect(current).toContain('.eq("branch_id",scope.session.branch_id)');
    expect(current).toContain('.eq("status","closed")');
    expect(current).toContain('.contains("metadata",{business_shift_mode:"recycling_daily"})');
    expect(current).toContain('closedQuery.eq("device_code",scope.session.device_code)');
    expect(current).toContain('closedQuery.is("device_code",null)');
    expect(current).toContain('closed_today: closedToday');
    expect(current).toContain('recycling_shift_daily_review_failed');
    expect(current).not.toContain('.from("shifts").insert(');
    expect(current).not.toContain('.from("shifts").update(');
  });

  it("allows a new same-day shift without reopening historical records",()=>{
    expect(open).not.toContain("recycling_shift_already_closed_today");
    expect(open).not.toContain("let sameDay");
    expect(open).toContain('eq("status", "open")');
    expect(open).toContain('existingQuery.is("device_code", null)');
    expect(open).toContain("return reuseExistingShift(existingLookup.data)");
    expect(open).toContain("if (isUniqueViolationError(createError))");
    expect(open).toContain("recycling_previous_day_shift_pending_close");
    expect(open).toContain("body?.cash_count_confirmed!==true");
    expect(open).toContain('status: "open"');
  });

  it("shows closed history without blocking the new shift form or bypassing cash validation",()=>{
    expect(control).toContain('setClosedToday(activeToday ? null : body?.data?.closed_today ?? null)');
    expect(control).toContain('closedToday?"กะก่อนหน้าปิดแล้ว":"ยังไม่เปิดกะ"');
    expect(control).toContain('disabled={loading||busy||hasShift||lookupFailed}');
    expect(control).toContain('modalKind==="open"&&!lookupFailed&&!hasShift');
    expect(control).toContain("if(busy||loading||lookupFailed||shift)return;");
    expect(control).toContain('setOpeningCash("");setFundSource("counted_cash");setFundReference("");setCashCountConfirmed(false);');
    expect(control).not.toContain("shift||closedToday");
    expect(control).toContain('closedToday?"เปิดกะใหม่":"เปิดกะรับซื้อ"');
    expect(control).toContain('setClosedToday({id:shift.id,opened_at:shift.opened_at,closed_at:null})');
  });
});
