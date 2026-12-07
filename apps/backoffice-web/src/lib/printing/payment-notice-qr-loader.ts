// Checkout QR asset prefetch and click share ONE in-flight read. No payment or print retry.
export function createPaymentNoticeQrLoader(load:(source:string)=>Promise<string>,now:()=>number=Date.now){
 const entries=new Map<string,{promise:Promise<string>;expiresAt:number}>();
 return (source:string):Promise<string>=>{
  if(source.startsWith("data:image/"))return Promise.resolve(source);
  const cached=entries.get(source);
  if(cached&&cached.expiresAt>now())return cached.promise;
  // Keep the in-flight read and a short-lived successful result for the exact URL.
  // No cross-order reuse by label, amount, tenant, or any inferred key.
  const entry={promise:Promise.resolve().then(()=>load(source)),expiresAt:now()+60_000};
  entries.set(source,entry);
  void entry.promise.catch(()=>{if(entries.get(source)===entry)entries.delete(source);});
  // Bound memory; evict expired entries, then oldest completed or pending entry.
  for(const [key,value] of entries)if(value.expiresAt<=now())entries.delete(key);
  while(entries.size>16){const key=entries.keys().next().value;if(key===undefined)break;entries.delete(key);}
  return entry.promise;
 };
}
