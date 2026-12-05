export const opticalPageSizes=[10,25,50] as const;
export function opticalWorkspacePage(params:URLSearchParams){
 const requested=Number(params.get("size")??10);
 const size=opticalPageSizes.includes(requested as 10|25|50)?requested:10;
 const raw=Number(params.get("page")??1);
 const page=Number.isSafeInteger(raw)&&raw>0?Math.min(raw,1000000):1;
 const from=(page-1)*size;
 const q=(params.get("q")??"").trim().slice(0,48).replace(/[^\p{L}\p{M}\p{N} '’+\-]/gu,"").trim();
 return {page,size,from,to:from+size-1,q};
}
export function opticalOrderSearch(q:string){
 const prefix=/^[0-9a-f]{8}$/i.test(q)?q.toLowerCase():null;
 const exact=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(q)?q.toLowerCase():null;
 return ["customer_search.not.is.null","status.ilike.%"+q+"%",...(exact?["id.eq."+exact]:prefix?["and(id.gte."+prefix+"-0000-0000-0000-000000000000,id.lte."+prefix+"-ffff-ffff-ffff-ffffffffffff)"]:[])].join(",");
}
