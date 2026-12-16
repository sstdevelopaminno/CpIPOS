// Minimal standards-based XLSX writer for Optical reports; uncompressed ZIP, no dependency.
type Cell=string|number|null|undefined;
const enc=new TextEncoder();
const xml=(s:string)=>s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
function crc32(bytes:Uint8Array){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function zip(files:Record<string,string>):Uint8Array<ArrayBuffer>{
 const chunks:Uint8Array<ArrayBuffer>[]=[];const central:Uint8Array<ArrayBuffer>[]=[];let offset=0,size=0;
 for(const [name,value] of Object.entries(files)){
  const n=enc.encode(name),b=enc.encode(value),crc=crc32(b);
  const h=new Uint8Array(30+n.length),v=new DataView(h.buffer);
  v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(12,33,true);v.setUint32(14,crc,true);v.setUint32(18,b.length,true);v.setUint32(22,b.length,true);v.setUint16(26,n.length,true);h.set(n,30);
  const c=new Uint8Array(46+n.length),d=new DataView(c.buffer);
  d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(14,33,true);d.setUint32(16,crc,true);d.setUint32(20,b.length,true);d.setUint32(24,b.length,true);d.setUint16(28,n.length,true);d.setUint32(42,offset,true);c.set(n,46);
  chunks.push(h,b);central.push(c);offset+=h.length+b.length;size+=c.length;
 }
 const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length,true);v.setUint16(10,central.length,true);v.setUint32(12,size,true);v.setUint32(16,offset,true);
 const result=new Uint8Array(offset+size+22);let p=0;for(const b of [...chunks,...central,end]){result.set(b,p);p+=b.length;}return result;
}
export function buildOpticalXlsx(rows:Cell[][]){
 const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main", rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships", pkg="http://schemas.openxmlformats.org/package/2006/relationships";
 const sheet=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map(cell=>typeof cell==="number"&&Number.isFinite(cell)?'<c><v>'+cell+'</v></c>':'<c t="inlineStr"><is><t xml:space="preserve">'+xml(String(cell??""))+'</t></is></c>').join("")+'</row>').join("");
 return zip({
 "[Content_Types].xml":'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
 "_rels/.rels":'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
 "xl/workbook.xml":'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="Optical" sheetId="1" r:id="rId1"/></sheets></workbook>',
 "xl/_rels/workbook.xml.rels":'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
 "xl/worksheets/sheet1.xml":'<worksheet xmlns="'+ns+'"><sheetData>'+sheet+'</sheetData></worksheet>'
 });
}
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
