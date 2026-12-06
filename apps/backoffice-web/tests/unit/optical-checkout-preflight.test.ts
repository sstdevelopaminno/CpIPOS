import {describe,it,expect,vi} from "vitest";
import {verifyOpticalCheckoutStock} from "../../src/lib/optical/optical-checkout-preflight";
const scope={tenant_id:"t",branch_id:"b"};
const ids=Array.from({length:205},(_,i)=>"00000000-0000-4000-8000-"+String(i+1).padStart(12,"0"));
const items=ids.map(product_id=>({product_id,quantity:1}));
const fake=(stock:number,branch="b")=>vi.fn(async(url:string)=>{
 const products=new URL(url,"https://example.test").searchParams.getAll("product_id").map(id=>({id,stock_on_hand_units:stock}));
 return new Response(JSON.stringify({data:{...scope,branch_id:branch,products},error:null}));
});
describe("Optical checkout preflight",()=>{
 it("checks 205 distinct products in 3 bounded requests",async()=>{
  const load=fake(1);expect(await verifyOpticalCheckoutStock(scope,items,load as unknown as typeof fetch)).toBeNull();
  expect(load).toHaveBeenCalledTimes(3);
  expect(load.mock.calls.map(([url])=>new URL(url,"https://example.test").searchParams.getAll("product_id").length)).toEqual([100,100,5]);
 });
 it("blocks insufficient stock",async()=>expect(await verifyOpticalCheckoutStock(scope,items,fake(0) as unknown as typeof fetch)).toBe(ids[0]));
 it("rejects foreign scope",async()=>expect(verifyOpticalCheckoutStock(scope,items,fake(1,"wrong") as unknown as typeof fetch)).rejects.toThrow());
 it("does not retry failed network reads",async()=>{
  const load=vi.fn(async()=>{throw Error("offline");});
  await expect(verifyOpticalCheckoutStock(scope,items,load as unknown as typeof fetch)).rejects.toThrow("offline");
  expect(load).toHaveBeenCalledTimes(1);
 });
});
