import {afterEach,describe,expect,it,vi} from "vitest";
import {labelBoundedJson} from "@/lib/retail-wholesale/label-bounded-json";
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe("label action deadline",()=>{
 it("bounds a stalled request and aborts without retry",async()=>{
  vi.useFakeTimers();const fetcher=vi.fn(()=>new Promise<Response>(()=>{}));vi.stubGlobal("fetch",fetcher);
  const pending=labelBoundedJson("/queue",{method:"POST"},100);
  const assertion=expect(pending).rejects.toThrow("RW_LABEL_REQUEST_TIMEOUT");
  await vi.advanceTimersByTimeAsync(100);await assertion;
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect((fetcher.mock.calls[0] as unknown as [string,RequestInit])[1].signal?.aborted).toBe(true);
 });
 it("bounds a stalled response body",async()=>{
  vi.useFakeTimers();vi.stubGlobal("fetch",vi.fn(async()=>({json:()=>new Promise(()=>{})})));
  const pending=labelBoundedJson("/queue",{},100);const assertion=expect(pending).rejects.toThrow("RW_LABEL_REQUEST_TIMEOUT");
  await vi.advanceTimersByTimeAsync(100);await assertion;
 });
 it("returns parsed response before deadline",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({data:{queued:true}}))));
  expect((await labelBoundedJson("/queue")).json.data.queued).toBe(true);
 });
});
