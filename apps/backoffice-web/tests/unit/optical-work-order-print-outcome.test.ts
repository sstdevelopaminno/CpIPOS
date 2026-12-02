import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {requestOpticalWorkOrderPrint as print} from "../../src/lib/printing/optical-work-order-print-client";
const order="00000000-0000-4000-8000-000000000001",payment="00000000-0000-4000-8000-000000000002",balance="00000000-0000-4000-8000-000000000003";
function setup(){
 const values=new Map<string,string>();
 const fetchMock=vi.fn();
 vi.stubGlobal("crypto",webcrypto);
 vi.stubGlobal("sessionStorage",{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
 vi.stubGlobal("fetch",fetchMock);
 return {values,fetchMock};
}
const reject=()=>Response.json({error:{message:"no printer"}},{status:409,headers:{"X-Optical-Print-State":"not-enqueued"}});
const queued=()=>Response.json({data:{queued:1}},{status:200});
afterEach(()=>vi.unstubAllGlobals());
describe("Optical print attempt outcome",()=>{
 it("releases confirmed pre-enqueue rejection and allows corrected setup",async()=>{
  const {fetchMock}=setup();fetchMock.mockResolvedValueOnce(reject()).mockResolvedValueOnce(queued());
  await expect(print(order,payment)).rejects.toThrow("no printer");
  await expect(print(order,payment)).resolves.toEqual({queued:1});
  expect(fetchMock).toHaveBeenCalledTimes(2);
 });
 it("retains timeout or network ambiguity, blocks duplicate call",async()=>{
  const {fetchMock}=setup();fetchMock.mockRejectedValueOnce(Error("network"));
  await expect(print(order,payment)).rejects.toThrow();
  await expect(print(order,payment)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
 });
 it("retains partial enqueue or unknown HTTP failure",async()=>{
  const {fetchMock}=setup();fetchMock.mockResolvedValueOnce(Response.json({error:{message:"partial"}},{status:409}));
  await expect(print(order,payment)).rejects.toThrow();
  await expect(print(order,payment)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
 });
 it("queue acknowledgement blocks duplicate original but a distinct payment can print",async()=>{
  const {fetchMock}=setup();fetchMock.mockImplementation(async()=>queued());
  await expect(print(order,payment)).resolves.toEqual({queued:1});
  await expect(print(order,payment)).rejects.toThrow();
  await expect(print(order,balance)).resolves.toEqual({queued:1});
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1]?.[0]).toContain("payment_id="+balance);
 });
});
