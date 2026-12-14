import {expect,it} from "vitest";
import {collectCatalogRows,sortCatalogRows} from "@/lib/catalog-keyset-pagination";
const rows=Array.from({length:2205},(_,i)=>({id:String(i).padStart(5,"0"),name:"Product "+i,category:"A"}));
it("loads every item beyond the server row cap",async()=>{
 const result=await collectCatalogRows(async(after,size)=>({data:rows.filter(r=>after===null||r.id>after).slice(0,size),error:null}));
 expect(result.data).toEqual(rows);
});
it("does not skip surviving rows if an earlier row disappears between pages",async()=>{
 let live=[...rows];let calls=0;
 const result=await collectCatalogRows(async(after,size)=>{if(calls++===1)live=live.slice(1);return {data:live.filter(r=>after===null||r.id>after).slice(0,size),error:null};});
 expect(result.data).toEqual(rows);
});
it("rejects repeated cursors and partial failures",async()=>{
 expect((await collectCatalogRows(async()=>({data:rows.slice(0,500),error:null}))).data).toBeNull();
 expect((await collectCatalogRows(async(after)=>after===null?{data:rows.slice(0,500),error:null}:{data:null,error:{message:"unavailable"}})).data).toBeNull();
});
it("sorts by category and name with ID tie-breaker",()=>{expect(sortCatalogRows([{id:"2",name:"A",category:"B"},{id:"1",name:"B",category:"A"}]).map(r=>r.id)).toEqual(["1","2"]);});
