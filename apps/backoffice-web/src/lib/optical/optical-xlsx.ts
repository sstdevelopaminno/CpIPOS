import type {Cell} from "./optical-xlsx-builder";
export {buildOpticalXlsx} from "./optical-xlsx-builder";
export function downloadOpticalXlsx(filename:string,rows:Cell[][]){
 let worker:Worker;
 try{worker=new Worker(new URL("./optical-xlsx.worker.ts",import.meta.url),{type:"module"});}
 catch{window.alert("Unable to start Excel export");return;}
 const fail=()=>{worker.terminate();window.alert("Unable to export Excel");};
 worker.onerror=fail;
 worker.onmessage=(event:MessageEvent<{buffer?:ArrayBuffer;error?:string}>)=>{
  worker.terminate();
  if(!event.data.buffer){window.alert("Unable to export Excel");return;}
  const url=URL.createObjectURL(new Blob([event.data.buffer],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
  const link=document.createElement("a");link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 try{worker.postMessage(rows);}catch{fail();}
}
