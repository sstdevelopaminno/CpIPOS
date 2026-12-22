import {afterEach,describe,expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
import {lookupCatalogMaster,RW_BATCH_TIMEOUT_MS} from "@/lib/retail-wholesale/catalog-batch-client";

const branchId="00000000-0000-4000-8000-000000000011";
const batchNo="RWB-000000000004";
const batch={batchNo,kind:"template",createdAt:"2026-12-08T07:00:00Z",totalRows:0};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
const source=readFileSync(new URL("../../src/components/pos-preview/rw-bulk-catalog-entry.tsx",import.meta.url),"utf8");

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

describe("RW master lookup feedback and bulk catalog layout",()=>{
 it("accepts an existing empty template and queries the current branch only",async()=>{
  const fetch=vi.fn().mockResolvedValue(response({data:batch,error:null}));
  vi.stubGlobal("fetch",fetch);
  await expect(lookupCatalogMaster(branchId,batchNo)).resolves.toEqual(batch);
  expect(fetch).toHaveBeenCalledWith("/api/backoffice/rw-catalog/batches?"+new URLSearchParams({branchId,batchNo,master:"1"}),expect.objectContaining({cache:"no-store"}));
 });
 it("accepts a previously used master and preserves the authoritative cumulative count",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(response({data:{...batch,totalRows:1200},error:null})));
  await expect(lookupCatalogMaster(branchId,batchNo)).resolves.toMatchObject({totalRows:1200});
 });
 it("rejects missing, wrong-batch and unauthorized responses",async()=>{
  const fetch=vi.fn()
   .mockResolvedValueOnce(response({data:null,error:{code:"RW_BATCH_NOT_FOUND"}},404))
   .mockResolvedValueOnce(response({data:{...batch,batchNo:"RWB-000000000005"},error:null}))
   .mockResolvedValueOnce(response({data:null,error:{code:"RW_FORBIDDEN"}},403));
  vi.stubGlobal("fetch",fetch);
  await expect(lookupCatalogMaster(branchId,batchNo)).rejects.toThrow("RW_BATCH_NOT_FOUND");
  await expect(lookupCatalogMaster(branchId,batchNo)).rejects.toThrow("RW_BATCH_UNAVAILABLE");
  await expect(lookupCatalogMaster(branchId,batchNo)).rejects.toThrow("RW_FORBIDDEN");
 });
 it("bounds a stalled lookup even if the transport never resolves",async()=>{
  vi.useFakeTimers();
  vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(()=>{})));
  const result=expect(lookupCatalogMaster(branchId,batchNo)).rejects.toThrow("RW_BATCH_TIMEOUT");
  await vi.advanceTimersByTimeAsync(RW_BATCH_TIMEOUT_MS);
  await result;
 });
 it("renders explicit lookup pending, success, error and scan-enter bindings without changing write guards",()=>{
  expect(source).toContain("setBatchNo(found.batchNo);setTotalRows(found.totalRows);setOpenedMaster(found.batchNo)");
  expect(source).toContain("setOpeningMaster(false)");
  expect(source).toContain('aria-busy={openingMaster}');
  expect(source).toContain('aria-live="polite"');
  expect(source).toContain('t("เปิดชุดสำเร็จ","Batch opened")');
  expect(source).toContain('masterError?<div role="alert"');
  expect(source).toContain('if(masterEnabled&&e.key==="Enter"){e.preventDefault();void openMaster();}');
  expect(source).toContain('if(!masterEnabled||locked||running.current||nextBranchId!==branchId)return;');
  expect(source).toContain('if(running.current||saveLocked||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||nextBranchId!==branchId)return;');
 });
 it("validates the entire CSV before publishing its master identity and cumulative count",()=>{
  const csv=source.slice(source.indexOf("async function loadCsv"),source.indexOf("async function save"));
  expect(csv.indexOf("parseRwBulkCatalog({branchId,rows:parsed}")).toBeLessThan(csv.indexOf("await lookupCatalogMaster"));
  expect(csv).toContain("selectedTotalRows=found.totalRows");
  expect(csv).toContain("setBatchNo(selected);setTotalRows(selectedTotalRows);setOpenedMaster(masterEnabled&&selected?selected:null)");
  expect(csv).not.toContain("setTotalRows(found.totalRows)");
 });
 it("uses separate fixed-width stock and unit columns without changing opening quantity or unit value",()=>{
  expect(source).toContain('table-fixed');
  expect(source).toContain('t("สต๊อก","Stock"),t("หน่วย","Unit"),t("ต้นทุน","Cost")');
  expect(source).toContain('{r.openingQuantity??0}</span></td><td');
  expect(source).toContain('value={r.sellUnit??"ชิ้น"}');
  expect(source).toContain('min-w-[104px]');
  expect(source).toContain('disabled={locked}');
 });
});
