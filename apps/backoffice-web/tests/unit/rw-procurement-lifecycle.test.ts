import {describe,it,expect} from "vitest";
import {parseProcurementCommand} from "../../src/lib/retail-wholesale/procurement-command";
const s="00000000-0000-0000-0000-000000000502",w="00000000-0000-0000-0000-000000000501",pr="00000000-0000-0000-0000-00000000050a",po="00000000-0000-0000-0000-000000000503";
const terms={action:"save_supplier_terms",supplierId:s,revision:0,termDays:30};
const req={action:"create_requisition",requestId:pr,supplierId:s,warehouseId:w,termsRevision:1,reason:"Synthetic restock",lines:[{sku:"000001",quantity:3,unit_net_minor:100}]};
describe("RW supplier terms and requisition commands",()=>{
 it("preserves accepted credit days and integer satang and leading SKU zeros",()=>{
  expect(parseProcurementCommand(terms)).toEqual(terms);expect(parseProcurementCommand({...terms,termDays:0})).toMatchObject({termDays:0});
  expect(parseProcurementCommand(req)).toEqual(req);
  expect(parseProcurementCommand({action:"approve_requisition",requisitionId:pr})).toEqual({action:"approve_requisition",requisitionId:pr});
  expect(parseProcurementCommand({action:"convert_requisition",requestId:po,requisitionId:pr,orderNo:"PO-1"})).toEqual({action:"convert_requisition",requestId:po,requisitionId:pr,orderNo:"PO-1"});
 });
 it("rejects actor/scope injection, invalid terms, duplicate SKUs, price overflow and altered PO payload",()=>{
  for(const v of [{...terms,termDays:-1},{...terms,termDays:366},{...terms,termDays:1.5},{...terms,revision:-1},{...terms,tenantId:s},{...req,termsRevision:0},{...req,reason:" "},{...req,lines:[]},{...req,lines:[...req.lines,...req.lines]},{...req,lines:[{...req.lines[0],quantity:99999999999999,unit_net_minor:2}]},{...req,actorId:s},{action:"convert_requisition",requestId:po,requisitionId:pr,orderNo:"PO-1",lines:req.lines}])expect(()=>parseProcurementCommand(v)).toThrow();
 });
});
