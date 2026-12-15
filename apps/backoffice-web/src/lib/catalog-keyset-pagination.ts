// Keyset pagination avoids offset drift when other users insert/delete products.
// Each page is read independently; this is not a transaction-wide snapshot.
export async function collectCatalogRows<T extends {id:string},E extends {message:string}>(fetchPage:(after:string|null,size:number)=>PromiseLike<{data:T[]|null;error:E|null}>,size=500):Promise<{data:T[]|null;error:E|{message:string}|null}>{
 const rows:T[]=[];let after:string|null=null;
 if(!Number.isSafeInteger(size)||size<1||size>500)return {data:null,error:{message:"Invalid catalog page size"}};
 // Bound each snapshot to avoid unbounded scans under continuous writes.
 for(let pages=0;pages<200;pages++){
  const result=await fetchPage(after,size);
  if(result.error)return {data:null,error:result.error};
  const page=result.data??[];
  for(const row of page){
   if(typeof row.id!=="string"||!row.id|| (after!==null&&row.id<=after))return {data:null,error:{message:"Catalog pagination cursor did not advance"}};
   rows.push(row);after=row.id;
  }
  if(page.length<size)return {data:rows,error:null};
 }
 return {data:null,error:{message:"Catalog exceeds safe snapshot limit"}};
}
export function sortCatalogRows<T extends {id:string;category?:string|null;name?:string|null}>(rows:T[],category=true){
 const cmp=(a:string|null|undefined,b:string|null|undefined)=>a==null?(b==null?0:1):b==null?-1:a.localeCompare(b);
 return rows.sort((a,b)=>(category?cmp(a.category,b.category):0)||cmp(a.name,b.name)||cmp(a.id,b.id));
}
