import { describe,expect,it } from "vitest";
import { applyPos118CategoryOrder,applyPos118ProductOrder,filterPos118MenuOrder,makePos118MenuOrderSnapshot } from "@/lib/pos/pos118-menu-order";
const catalog=[{id:"one",category:"น้ำ",name:"ก๋วยเตี๋ยวต้มยำ"},{id:"two",category:"น้ำ",name:"ก๋วยเตี๋ยวน้ำใส"},{id:"three",category:"แห้ง",name:"ก๋วยเตี๋ยวแห้ง"}];
describe("POS118 cashier menu order",()=>{
  it("copies only exact branch keys and category sequence",()=>{
    const local={"รามคำแหง 118:all":["three","two","one"],"รามคำแหง 118:น้ำ":["two","one"],"other:all":["foreign"]};
    expect(makePos118MenuOrderSnapshot(["แห้ง","น้ำ"],"รามคำแหง 118",local)).toEqual({categories:["แห้ง","น้ำ"],products:{all:["three","two","one"],"น้ำ":["two","one"]}});
  });
  it("strips foreign products, unknown categories, duplicates and cross-category ids",()=>{
    const order=filterPos118MenuOrder({categories:["แห้ง","bad","น้ำ","แห้ง"],products:{all:["three","foreign","one","one"],"น้ำ":["three","two","one"],bad:["foreign"]}},catalog);
    expect(order).toEqual({categories:["แห้ง","น้ำ"],products:{all:["three","one"],"น้ำ":["two","one"]}});
    expect(applyPos118CategoryOrder(["น้ำ","แห้ง","เครื่องดื่ม"],order.categories)).toEqual(["แห้ง","น้ำ","เครื่องดื่ม"]);
    expect(applyPos118ProductOrder(catalog,order.products.all).map(p=>p.id)).toEqual(["three","one","two"]);
    expect(applyPos118ProductOrder(catalog.slice(0,2),order.products["น้ำ"]).map(p=>p.id)).toEqual(["two","one"]);
  });
  it("retains original catalog sequence with no saved order",()=>{
    expect(applyPos118ProductOrder(catalog,[])).toBe(catalog);
  });
});
