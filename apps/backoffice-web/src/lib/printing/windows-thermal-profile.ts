import { rwThermalLayout } from "./rw-thermal-layout";

export type WindowsThermalProfile = {
  printerName:string; paper:58|80; width:number; left:number; prewarm:boolean;
};

export function calibratedWindowsThermalLayout(paper:58|80,profile:WindowsThermalProfile|null|undefined,selectedPrinter:string|null){
  if(!profile||!selectedPrinter||profile.printerName.trim().toLowerCase()!==selectedPrinter.trim().toLowerCase()||profile.paper!==paper)return null;
  const {width,left}=profile;
  if(!Number.isFinite(width)||!Number.isFinite(left)||width<40||width>(paper===80?70:45)||left<0||left+width>paper)return null;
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
