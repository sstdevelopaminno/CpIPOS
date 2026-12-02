import { rwThermalLayout } from "./rw-thermal-layout";

export type WindowsThermalProfile = {
  printerName:string; paper:58|80; width:number; left:number; prewarm:boolean; coreWindows?:boolean; coreWarm?:boolean;
};

export function calibratedWindowsThermalLayout(paper:58|80,profile:WindowsThermalProfile|null|undefined,selectedPrinter:string|null){
  if(!profile||!selectedPrinter||profile.printerName.trim().toLowerCase()!==selectedPrinter.trim().toLowerCase()||profile.paper!==paper)return null;
  const {width,left}=profile;
  if(!Number.isFinite(width)||!Number.isFinite(left)||width<40||width>(profile.coreWindows?(paper===80?72:48):(paper===80?70:45))||left<0||left+width>paper)return null;
  return {width,left};
}

/** The server-authorized report body and hash are unchanged. Only the local
 * Windows print presentation is calibrated for the physically selected printer. */
export function calibrateSalesReportHtml(html:string,paper:58|80,profile:WindowsThermalProfile|null|undefined,selectedPrinter:string|null){
  const layout=calibratedWindowsThermalLayout(paper,profile,selectedPrinter);
  if(!layout)return html;
  return html.replace("</head>",`<style id="windows-report-calibration">main.receipt{width:${layout.width}mm;margin:0 0 0 ${layout.left}mm;padding:2mm 1mm 3mm;box-sizing:border-box}.kv{grid-template-columns:minmax(0,1fr) minmax(0,48%);gap:1mm}.kv>strong,.kv>span{min-width:0;overflow-wrap:anywhere;word-break:break-word}</style></head>`);
}

export function profileLayout(paper:58|80,requestedWidth:unknown,requestedOffset:unknown){
  // Without a real measured calibration, keep conservative driver headroom.
  if(paper===58)return {width:45,left:1};
  if(typeof requestedWidth!=="number"||!Number.isFinite(requestedWidth)||requestedWidth<56||requestedWidth>70)return {width:56,left:1};
  return rwThermalLayout(paper,requestedWidth,requestedOffset);
}

/** Core Windows only. Keep explicit per-device measurements; do not widen
 * CUSTOM/Android templates. Nominal paper is not the driver's ink area. */
export function coreWindowsThermalLayout(paper:58|80,requestedWidth?:unknown,requestedOffset?:unknown){
  const max=paper===80?72:48;
  const fallback=paper===80?68:48;
  const min=paper===80?56:40;
  const width=typeof requestedWidth==="number"&&Number.isFinite(requestedWidth)&&requestedWidth>=min&&requestedWidth<=max?requestedWidth:fallback;
  const offset=typeof requestedOffset==="number"&&Number.isFinite(requestedOffset)?Math.max(-6,Math.min(6,requestedOffset)):0;
  const left=Math.max(0,Math.min(paper-width,(paper-width)/2+offset));
  return {width,left};
}

/** Only use in the authenticated core Windows receipt path. Keep the
 * configured outer width and calibrated offset; protect the ink edges and
 * wrap long labels/amounts instead of hiding or truncating them. */
export function coreWindowsReceiptFitCss(){
  return `main.receipt,main.receipt58{box-sizing:border-box;padding-inline:1.5mm;overflow-wrap:anywhere}
main.receipt .meta-line,main.receipt58 .meta-line{display:grid;grid-template-columns:minmax(0,38%) minmax(0,1fr);gap:1mm}
main.receipt .summary-line,main.receipt58 .summary-line{display:grid;grid-template-columns:minmax(0,44%) minmax(0,1fr);gap:1mm}
main.receipt .meta-line>span,main.receipt58 .meta-line>span,main.receipt .summary-line>span,main.receipt .summary-line>strong,main.receipt58 .summary-line>span,main.receipt58 .summary-line>strong{display:block;width:auto;min-width:0;overflow-wrap:anywhere;word-break:break-word}
main.receipt table,main.receipt58 table{width:100%;max-width:100%;table-layout:fixed}
main.receipt .col-name,main.receipt58 .col-name{width:52%;overflow-wrap:anywhere}
main.receipt .col-qty,main.receipt58 .col-qty{width:16%;overflow-wrap:anywhere}
main.receipt .col-total,main.receipt58 .col-total{width:32%;overflow-wrap:anywhere;word-break:break-word;font-variant-numeric:tabular-nums}
main.receipt img,main.receipt58 img{max-width:100%;height:auto}
main.receipt .name,main.receipt58 .name,main.receipt .unit,main.receipt58 .unit{overflow-wrap:anywhere;word-break:break-word}
@media print{main.receipt,main.receipt58{overflow:visible}html,body{overflow:visible!important}}`;
}

/** Final geometry for known thermal document roots; never changes document data. */
export function applyWindowsThermalDocumentGeometry(html:string,paper:58|80,layout:{width:number;left:number},kind:"receipt"|"report"|"shift"){
  if(!Number.isFinite(layout.width)||!Number.isFinite(layout.left)||layout.width<40||layout.width>(paper===80?72:48)||layout.left<0||layout.left+layout.width>paper)return html;
  if(!/<\/head>/i.test(html))return html;
  const root=kind==="receipt"?"main.receipt,main.receipt58":"main";
  const page=html.replace(/(@page\s*\{[^}]*?\bsize\s*:\s*)(?:auto|(?:58|80)\s*mm\s+auto)(?=\s*[;}])/gi,(_,prefix)=>prefix+paper+"mm auto");
  const css='<style id="windows-final-thermal-geometry">@page{size:'+paper+'mm auto;margin:0}html,body{width:'+paper+'mm!important;margin:0!important;padding:0!important}'+root+'{width:'+layout.width+'mm!important;max-width:'+layout.width+'mm!important;margin:0 0 0 '+layout.left+'mm!important;box-sizing:border-box;overflow-wrap:anywhere}'+(kind==="report"?".kv{grid-template-columns:minmax(0,1fr) minmax(0,48%);gap:1mm}.kv>span,.kv>strong{min-width:0;overflow-wrap:anywhere;word-break:break-word}":"")+'</style>';
  return page.replace(/<style id="windows-final-thermal-geometry">[\s\S]*?<\/style>/gi,"").replace(/<\/head>/i,css+"</head>");
}
