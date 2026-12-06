// Print a status snapshot from an already-authorized server response.
// Never create a purchase/receipt/transfer transaction or invent an official document number.
const esc=(value:string)=>value.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));
type WarehouseDocument={title:string;identity:string;fields:readonly [string,string][];headers:readonly string[];rows:readonly (readonly string[])[];note:string;printLabel:string};
export function warehouseDocumentHtml(d:WarehouseDocument){
 if(d.headers.length<1||d.headers.length>12||d.rows.length>100||d.rows.some(row=>row.length!==d.headers.length))throw Error("RW_DOCUMENT_INVALID");
 return '<!doctype html><html><head><meta charset="utf-8"><title>'+esc(d.title)+'</title><style>@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{margin:0;font:11pt Tahoma,Arial,sans-serif;color:#172033}h1{font-size:19pt;margin:0 0 3mm}p{margin:2mm 0;overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;margin:6mm 0;table-layout:fixed}th,td{border:1px solid #999;padding:2.5mm;overflow-wrap:anywhere;vertical-align:top}th{background:#eee}thead{display:table-header-group}tr{break-inside:avoid}.notice{border:1px solid #999;padding:3mm;font-size:10pt}.identity{font:10pt monospace}@media print{button{display:none}}</style></head><body><button id="rw-document-print" type="button">'+esc(d.printLabel)+'</button><h1>'+esc(d.title)+'</h1><p class="identity">'+esc(d.identity)+'</p>'+d.fields.map(([k,v])=>'<p><strong>'+esc(k)+':</strong> '+esc(v)+'</p>').join("")+'<table><thead><tr>'+d.headers.map(v=>'<th>'+esc(v)+'</th>').join("")+'</tr></thead><tbody>'+d.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join("")+'</tr>').join("")+'</tbody></table><p class="notice">'+esc(d.note)+'</p></body></html>';
}
export function openWarehouseDocument(d:WarehouseDocument){
 const html=warehouseDocumentHtml(d),win=window.open("","_blank","width=920,height=760");
 if(!win)throw Error("RW_PRINT_POPUP_BLOCKED");
 win.opener=null;
 win.document.open();win.document.write(html);win.document.close();
 win.document.getElementById("rw-document-print")?.addEventListener("click",()=>win.print());win.focus();
}
