import {createHash} from "node:crypto";
import {labelPrintHtml,planLabels,type LabelLine,type LabelSettings} from "./label-print";

// Dedicated label protocol candidate. No queue access, network calls or fallback.
// Every record must be supplied by an authenticated, server-side settings lookup.
// Native capability must come from the enrolled agent, not a client form or profile name.
export const LABEL_PROTOCOL="rw_label_sheet_v1" as const;
export type LabelScope={tenantId:string;branchId:string;deviceCode:string};
export type LabelMediaProfile={
 id:string;paperWidth:number;paperHeight:number;dpi:203|300;
 mediaKind:"gap"|"black_mark"|"sheet";
};
export type LabelPrinterBinding=LabelScope&{
 printerId:string;agentId:string;enabled:boolean;purpose:"barcode_label"|"receipt"|"report";
 runtime:"windows_native"|"android_native";
 transport:"windows_spool_custom_v1"|"android_label_raster_v1";
 media:LabelMediaProfile;
};
export type LabelAgentCapability=LabelScope&{
 agentId:string;printerIds:readonly string[];active:boolean;lastSeenMs:number;
 protocol:string;runtime:LabelPrinterBinding["runtime"];transport:LabelPrinterBinding["transport"];
};
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const clean=(v:string)=>typeof v==="string"&&v.length>0&&v.length<=160&&v===v.trim();
const sameScope=(a:LabelScope,b:LabelScope)=>a.tenantId===b.tenantId&&a.branchId===b.branchId&&a.deviceCode===b.deviceCode;
export function validateLabelMedia(m:LabelMediaProfile){
 if(!clean(m.id)||![203,300].includes(m.dpi)||!["gap","black_mark","sheet"].includes(m.mediaKind)||
 ![m.paperWidth,m.paperHeight].every(n=>Number.isFinite(n)&&n>=10&&n<=500&&Math.abs(n*10-Math.round(n*10))<1e-7))
  throw Error("RW_LABEL_MEDIA_INVALID");
 return m;
}
export function selectDedicatedLabelPrinter(scope:LabelScope,printerId:string,bindings:readonly LabelPrinterBinding[],agents:readonly LabelAgentCapability[],nowMs:number){
 if(![scope.tenantId,scope.branchId,scope.deviceCode,printerId].every(clean)||!Number.isFinite(nowMs))throw Error("RW_LABEL_SCOPE_INVALID");
 const candidates=bindings.filter(b=>sameScope(b,scope)&&b.printerId===printerId&&b.purpose==="barcode_label"&&b.enabled);
 if(candidates.length!==1)throw Error("RW_LABEL_ROUTE_UNAVAILABLE");
 const b=candidates[0];
 if(!clean(b.agentId)||!((b.runtime==="windows_native"&&b.transport==="windows_spool_custom_v1")||(b.runtime==="android_native"&&b.transport==="android_label_raster_v1")))
  throw Error("RW_LABEL_TRANSPORT_UNSUPPORTED");
 validateLabelMedia(b.media);
 const agent=agents.filter(a=>sameScope(a,scope)&&a.agentId===b.agentId&&a.active&&a.runtime===b.runtime&&a.transport===b.transport&&a.protocol===LABEL_PROTOCOL&&a.printerIds.includes(printerId)&&Number.isFinite(a.lastSeenMs)&&nowMs-a.lastSeenMs>=0&&nowMs-a.lastSeenMs<45000);
 if(agent.length!==1)throw Error("RW_LABEL_AGENT_UNAVAILABLE");
 return b;
}
export function planDedicatedLabelSheets(args:{scope:LabelScope;printerId:string;bindings:readonly LabelPrinterBinding[];agents:readonly LabelAgentCapability[];nowMs:number;requestId:string;lines:LabelLine[];settings:LabelSettings}){
 if(!clean(args.requestId))throw Error("RW_LABEL_REQUEST_INVALID");
 const b=selectDedicatedLabelPrinter(args.scope,args.printerId,args.bindings,args.agents,args.nowMs);
 const s=args.settings,m=b.media;
 if(s.paperWidth!==m.paperWidth||s.paperHeight!==m.paperHeight||s.dpi!==m.dpi)throw Error("RW_LABEL_MEDIA_MISMATCH");
 if(typeof s.showName!=="boolean"||typeof s.showPrice!=="boolean")throw Error("RW_LABEL_MEDIA_INVALID");
 const plan=planLabels(args.lines,s);
 const sheets=Array.from({length:plan.pages},(_,index)=>{
  const html=labelPrintHtml(args.lines,s,{page:index+1,zoom:100,nativeSheet:true});
  const labelCount=Math.min(plan.capacity,plan.total-index*plan.capacity);
  const payload={protocol:LABEL_PROTOCOL,printerId:b.printerId,agentId:b.agentId,mediaId:m.id,runtime:b.runtime,transport:b.transport,
   paperWidthMm:m.paperWidth,paperHeightMm:m.paperHeight,dpi:m.dpi,mediaKind:m.mediaKind,pageNumber:index+1,pageCount:plan.pages,labelCount,html};
  return {idempotencyKey:"rw-label:"+digest([args.scope.tenantId,args.scope.branchId,args.scope.deviceCode,args.requestId,index+1]),
   payloadDigest:digest(payload),payload};
 });
 return {totalLabels:plan.total,totalSheets:plan.pages,sheets};
}
export type PlannedLabelSheet=ReturnType<typeof planDedicatedLabelSheets>["sheets"][number];
export function assessDedicatedLabelReplay(planned:PlannedLabelSheet,existing:{idempotencyKey:string;payloadDigest:string;status:string}){
 if(existing.idempotencyKey!==planned.idempotencyKey||existing.payloadDigest!==planned.payloadDigest)throw Error("RW_LABEL_REPLAY_CONFLICT");
 if(["pending","printing","printed"].includes(existing.status))return "reuse_existing" as const;
 return "manual_review" as const; // unknown/failed must never auto-print again
}
