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

it("isolates concurrent synthetic package and branch reads, including last-page zero stock",async()=>{
 const scopes=["STARTER/A","GROWTH/A","BUSINESS/A","CUSTOM-RW/A","CUSTOM-OPTICAL/A","CUSTOM-RECYCLING/A","CUSTOM-RW/B"];
 const fixture=scopes.flatMap(scope=>rows.map((r,i)=>({...r,scope,stock:i===2204?0:1})));
 const results=await Promise.all(scopes.map(scope=>collectCatalogRows(async(after,size)=>({data:fixture.filter(r=>r.scope===scope&&(after===null||r.id>after)).slice(0,size),error:null}))));
 for(let i=0;i<scopes.length;i++){expect(results[i].error).toBeNull();expect(results[i].data?.length).toBe(2205);expect(results[i].data?.every(r=>r.scope===scopes[i])).toBe(true);expect(results[i].data?.at(-1)?.stock).toBe(0);}
});
it("bounds continuous full pages and invalid sizes",async()=>{
 let calls=0;
 const result=await collectCatalogRows(async()=>({data:[{id:String(++calls).padStart(8,"0")}],error:null}),1);
 expect(calls).toBe(200);expect(result.data).toBeNull();
 expect((await collectCatalogRows(async()=>({data:[],error:null}),0)).error).not.toBeNull();
});
