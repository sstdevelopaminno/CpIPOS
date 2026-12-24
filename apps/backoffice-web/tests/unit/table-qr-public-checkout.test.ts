import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  from: vi.fn(), qr: vi.fn()
}));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseServiceClient: () => ({ from: mocked.from }) }));
vi.mock("@/lib/payments/promptpay-billing-qr", () => ({ generateBillingPromptPayQr: mocked.qr }));
import { loadTableQrPublicCheckout } from "@/lib/pos/table-qr-public-checkout";

type Context = Parameters<typeof loadTableQrPublicCheckout>[0];
const context = {
  tenant_id: "tenant-fixture", branch_id: "branch-fixture", table_id: "table-fixture",
  table_session_id: "session-fixture", table_session_order_id: "order-fixture",
  table_status: "pending_payment", table_session_status: "pending_payment",
  table_session_updated_at: "2026-12-24T12:00:00Z"
} as Context;
const order = {subtotal:180, discount_amount:10, tax_total:0, grand_total:170, paid_total:0,
  status:"queued", updated_at:"2026-12-24T12:00:00Z"};
const session = {status:"pending_payment",order_id:context.table_session_order_id,updated_at:context.table_session_updated_at,closed_at:null,
  metadata:{payment_lock_status:"pending_payment",payment_lock_updated_at:"lock-v1",pos118_qr_checkout:{
    method:"bank_transfer",lock_revision:"lock-v1",order_id:context.table_session_order_id,order_revision:order.updated_at,total:170
  }}};
const account = {branch_id:context.branch_id,applies_to_all_branches:false,qr_mode:"promptpay_link",promptpay_phone:"0800000000",qr_image_url:null};
type Response = {data: unknown;error:unknown};
const ok = (data:unknown): Response => ({data,error:null});

function setup(overrides: Partial<Record<string,Response[]>> = {}) {
  const results: Record<string,Response[]> = {
    orders:[ok(order),ok(order)], payments:[ok([])], table_qr_orders:[ok([])],
    tenant_payment_accounts:[ok([{...account,branch_id:null,applies_to_all_branches:true,promptpay_phone:"0890000000"},account])],
    table_bill_sessions:[ok(session),ok(session)], ...overrides
  };
  const queries: { table: string; eq: [string, unknown][]; or: string[] }[] = [];
  mocked.from.mockImplementation((table:string) => {
    const value = results[table]?.shift();
    if (!value) throw new Error(`unexpected read: ${table}`);
    const entry = {table,eq:[] as [string,unknown][],or:[] as string[]}; queries.push(entry);
    const builder = {
      select: () => builder,
      eq: (key:string,value:unknown) => {entry.eq.push([key,value]); return builder;},
      or: (filter:string) => {entry.or.push(filter); return builder;}, limit: () => builder, order: () => builder,
      maybeSingle: () => Promise.resolve(value),
      then: (resolve: (response:Response)=>unknown) => Promise.resolve(value).then(resolve)
    };
    // No mutation methods: any attempted insert/update/RPC fails this fixture.
    return builder;
  });
  return queries;
}
describe("public table QR payment information (read-only)", () => {
  beforeEach(() => {vi.clearAllMocks();mocked.qr.mockResolvedValue("data:image/png;base64,dGVzdA==");});
  it("returns authoritative subtotal, discount and net; chooses the branch cashier account", async () => {
    const queries = setup();
    const result = await loadTableQrPublicCheckout(context,true);
    expect(result).toMatchObject({subtotal:180,discount:10,total:170,transfer_state:"ready",qr_static:false});
    expect(mocked.qr).toHaveBeenCalledExactlyOnceWith("0800000000",170);
    expect(queries.find(q=>q.table==="table_qr_orders")?.or).toEqual(["review_status.in.(pending_pos_review,kitchen_confirming),and(review_status.is.null,order_id.is.null)"]);
    for (const q of queries) {
      expect(q.eq).toContainEqual(["tenant_id",context.tenant_id]);
      if (q.table !== "tenant_payment_accounts") expect(q.eq).toContainEqual(["branch_id",context.branch_id]);
    }
    expect(queries.filter(q=>q.table==="orders").every(q=>q.eq.some(([k,v])=>k==="id"&&v===context.table_session_order_id))).toBe(true);
  });
  it("does not load payment configuration while the cashier has not locked the bill", async () => {
    const queries = setup();
    const result = await loadTableQrPublicCheckout({...context,table_status:"ordering",table_session_status:"ordering"},true);
    expect(result.qr_url).toBeNull();
    expect(mocked.qr).not.toHaveBeenCalled();
    expect(queries.map(q=>q.table)).toEqual(["orders"]);
  });
  it.each([
    {payments:[ok([{id:"existing-payment"}])]},
    {table_qr_orders:[ok([{id:"pending-review"}])]},
    {orders:[ok({...order,paid_total:50})]},
    {tenant_payment_accounts:[ok([])]},
    {payments:[{data:null,error:{message:"read error"}}]}
  ])("does not expose QR for partial payment, pending review, missing config or read failure %#", async (overrides) => {
    setup(overrides);
    const result = await loadTableQrPublicCheckout(context,true);
    expect(result.qr_url).toBeNull();
    expect(mocked.qr).not.toHaveBeenCalled();
  });
  it("suppresses already-generated QR if amount changes or table is unlocked during the read", async () => {
    setup({orders:[ok(order),ok({...order,grand_total:160})]});
    expect((await loadTableQrPublicCheckout(context,true)).qr_url).toBeNull();
    setup({table_bill_sessions:[ok(session),ok({...session,status:"ordering"})]});
    expect((await loadTableQrPublicCheckout(context,true)).qr_url).toBeNull();
  });
  it("returns a bill summary without looking up bank/payment config when customer only views bill", async () => {
    const queries=setup();
    const result=await loadTableQrPublicCheckout(context,false);
    expect(result).toMatchObject({subtotal:180,discount:10,total:170,qr_url:null});
    expect(queries.map(q=>q.table)).toEqual(["orders","table_bill_sessions"]);
  });
  it("does not expose transfer when cashier selected cash, only opened review or used an old lock", async () => {
    for (const metadata of [null, {...session.metadata,pos118_qr_checkout:{...session.metadata.pos118_qr_checkout,method:"cash"}}, {...session.metadata,payment_lock_updated_at:"other"}]) {
      setup({table_bill_sessions:[ok({...session,metadata})]});
      expect((await loadTableQrPublicCheckout(context,true)).qr_url).toBeNull();
    }
    expect(mocked.qr).not.toHaveBeenCalled();
  });
});
