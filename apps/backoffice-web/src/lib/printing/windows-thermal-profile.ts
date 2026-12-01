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
