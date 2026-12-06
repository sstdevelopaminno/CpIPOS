import {afterEach,describe,expect,it,vi} from "vitest";
import {issueCatalogBatch,lookupCatalogBatch,fetchCatalogJson,RW_BATCH_TIMEOUT_MS} from "@/lib/retail-wholesale/catalog-batch-client";
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
const never=()=>new Promise<never>(()=>{});
const batch={batchNo:"RWB-000000000001",kind:"template",createdAt:"2026-12-06T03:00:00Z"};
describe("RW batch network deadline and recovery",()=>{
 it("times out a stalled request and preserves the caller's request identity on retry",async()=>{
  vi.useFakeTimers();
  const fetchMock=vi.fn().mockImplementationOnce(never).mockResolvedValueOnce(new Response(JSON.stringify({data:batch})));
  vi.stubGlobal("fetch",fetchMock);
  const promise=issueCatalogBatch("branch","template",[],"request-id");
  const assertion=expect(promise).rejects.toThrow("RW_BATCH_TIMEOUT");
  await vi.advanceTimersByTimeAsync(RW_BATCH_TIMEOUT_MS);
  await assertion;
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  expect(await issueCatalogBatch("branch","template",[],"request-id")).toEqual(batch);
  expect(fetchMock.mock.calls[0][1].body).toEqual(fetchMock.mock.calls[1][1].body);
 });
 it("bounds stalled JSON body consumption, not just response headers",async()=>{
  vi.useFakeTimers();
  const fetchMock=vi.fn().mockResolvedValue({ok:true,json:never});
  vi.stubGlobal("fetch",fetchMock);
  const assertion=expect(fetchCatalogJson("/api/example")).rejects.toThrow("RW_BATCH_TIMEOUT");
  await vi.advanceTimersByTimeAsync(RW_BATCH_TIMEOUT_MS);
  await assertion;
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
 });
 it("cancels obsolete searches and clears the deadline",async()=>{
  vi.useFakeTimers();
  const fetchMock=vi.fn().mockImplementation(never);
  vi.stubGlobal("fetch",fetchMock);
  const controller=new AbortController();
  const assertion=expect(lookupCatalogBatch("branch",batch.batchNo,controller.signal)).rejects.toMatchObject({name:"AbortError"});
  controller.abort();
  await assertion;
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
 });
});
