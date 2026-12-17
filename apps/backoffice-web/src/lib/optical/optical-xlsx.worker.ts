import {buildOpticalXlsx} from "./optical-xlsx-builder";
type Cell=string|number|null|undefined;
const scope=self as unknown as {onmessage:((event:MessageEvent<Cell[][]>)=>void)|null;postMessage:(value:unknown,transfer?:Transferable[])=>void};
scope.onmessage=event=>{
 try{const bytes=buildOpticalXlsx(event.data);scope.postMessage({buffer:bytes.buffer},[bytes.buffer]);}
 catch{scope.postMessage({error:"XLSX generation failed"});}
};
