import {beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({gate:vi.fn(),primary:vi.fn(),from:vi.fn(),select:vi.fn(),eq:vi.fn(),abortSignal:vi.fn(),maybeSingle:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:mocks.primary}));
vi.mock("@/lib/retail-wholesale/live-reconciliation",()=>({rwExclusiveRouteReleaseAllowed:mocks.gate}));
import {checkRwLegacyWriteFence} from "../../src/lib/server/rw-legacy-write-fence";
describe("RW dormant legacy API write fence",()=>{
 beforeEach(()=>{
  vi.resetAllMocks();mocks.gate.mockReturnValue(true);
  mocks.primary.mockReturnValue({from:mocks.from});mocks.from.mockReturnValue({select:mocks.select});mocks.select.mockReturnValue({eq:mocks.eq});mocks.eq.mockReturnValue({eq:mocks.eq,abortSignal:mocks.abortSignal});mocks.abortSignal.mockReturnValue({maybeSingle:mocks.maybeSingle});
 });
 it("does not query or affect unrelated production requests while source gate is off",async()=>{
  mocks.gate.mockReturnValue(false);
  expect(await checkRwLegacyWriteFence("tenant","branch")).toBeNull();expect(mocks.primary).not.toHaveBeenCalled();
 });
 it("scopes lookup and blocks active or partially active release",async()=>{
  for(const row of [{checkout_enabled:true,payment_enabled:false},{checkout_enabled:false,payment_enabled:true},{checkout_enabled:true,payment_enabled:true}]){
   mocks.maybeSingle.mockResolvedValue({data:row,error:null});
   expect(await checkRwLegacyWriteFence("tenant","branch")).toMatchObject({status:409,code:"rw_exclusive_checkout_required"});
  }
  expect(mocks.eq).toHaveBeenCalledWith("tenant_id","tenant");expect(mocks.eq).toHaveBeenCalledWith("branch_id","branch");
 });
 it("preserves legacy for no release or fully disabled row; lookup uncertainty fails closed",async()=>{
  for(const row of [null,{checkout_enabled:false,payment_enabled:false}]){
   mocks.maybeSingle.mockResolvedValue({data:row,error:null});expect(await checkRwLegacyWriteFence("tenant","branch")).toBeNull();
  }
  mocks.maybeSingle.mockResolvedValue({data:null,error:{message:"db down"}});expect(await checkRwLegacyWriteFence("tenant","branch")).toMatchObject({status:503});
  mocks.maybeSingle.mockResolvedValue({data:{checkout_enabled:"true",payment_enabled:false},error:null});expect(await checkRwLegacyWriteFence("tenant","branch")).toMatchObject({status:503});
  expect(await checkRwLegacyWriteFence(null,"branch")).toMatchObject({status:503});
 });
});
