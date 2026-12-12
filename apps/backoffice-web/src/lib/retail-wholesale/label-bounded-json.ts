// Deadline covers both fetch and response body, even when the transport ignores abort.
export async function labelBoundedJson(url:string,init:RequestInit={},timeoutMs=15000){
 const controller=new AbortController();
 const parent=init.signal;
 const abort=()=>controller.abort();
 if(parent?.aborted)controller.abort();else parent?.addEventListener("abort",abort,{once:true});
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error("RW_LABEL_REQUEST_TIMEOUT"));},timeoutMs);});
  const operation=(async()=>{
   const response=await fetch(url,{...init,signal:controller.signal});
   const json=await response.json();
   return {response,json};
  })();
  return await Promise.race([operation,deadline]);
 }finally{clearTimeout(timer);parent?.removeEventListener("abort",abort);}
}
