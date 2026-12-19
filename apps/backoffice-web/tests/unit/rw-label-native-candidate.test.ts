import {describe,it,expect} from "vitest";
import {LABEL_PRESETS} from "../../src/lib/retail-wholesale/label-print";
import {LABEL_PROTOCOL,selectDedicatedLabelPrinter,planDedicatedLabelSheets,assessDedicatedLabelReplay,type LabelPrinterBinding,type LabelAgentCapability} from "../../src/lib/retail-wholesale/label-native-candidate";
const scope={tenantId:"tenant-a",branchId:"branch-a",deviceCode:"POS-1"};
const printer:LabelPrinterBinding={...scope,printerId:"label-1",agentId:"agent-a",enabled:true,purpose:"barcode_label",runtime:"windows_native",transport:"windows_spool_custom_v1",media:{id:"roll-2",paperWidth:104,paperHeight:30,dpi:203,mediaKind:"gap"}};
const agent:LabelAgentCapability={...scope,agentId:"agent-a",printerIds:["label-1"],active:true,lastSeenMs:100000,protocol:LABEL_PROTOCOL,runtime:"windows_native",transport:"windows_spool_custom_v1"};
const args={scope,printerId:"label-1",bindings:[printer],agents:[agent],nowMs:101000,requestId:"request-1",settings:LABEL_PRESETS.roll2,lines:[{product:{id:"p1",sku:"001234",name:"<script>test</script>",price:12},copies:3},{product:{id:"p2",sku:"123456",name:"LAST",price:1},copies:2}]};
describe("dedicated RW label transport candidate",()=>{
 it("rejects missing, disabled, ambiguous, receipt, cross-tenant, cross-branch and cross-device routes",()=>{
  for(const bindings of [[],[{...printer,enabled:false}],[printer,printer],[{...printer,purpose:"receipt" as const}],[{...printer,tenantId:"other"}],[{...printer,branchId:"other"}],[{...printer,deviceCode:"other"}]])expect(()=>planDedicatedLabelSheets({...args,bindings})).toThrow("RW_LABEL_ROUTE_UNAVAILABLE");
 });
 it("rejects old, offline, stale, future, wrong device, wrong printer and wrong runtime agents",()=>{
  for(const agents of [[],[{...agent,protocol:"receipt_html_v1"}],[{...agent,active:false}],[{...agent,lastSeenMs:1}],[{...agent,lastSeenMs:102000}],[{...agent,deviceCode:"other"}],[{...agent,printerIds:["other"]}],[{...agent,runtime:"android_native" as const}]])expect(()=>planDedicatedLabelSheets({...args,agents})).toThrow("RW_LABEL_AGENT_UNAVAILABLE");
 });
 it("requires exact media and DPI; no receipt width fallback or implicit rotation",()=>{
  for(const settings of [{...args.settings,paperWidth:80},{...args.settings,paperWidth:30,paperHeight:104},{...args.settings,dpi:300 as const}])expect(()=>planDedicatedLabelSheets({...args,settings})).toThrow("RW_LABEL_MEDIA_MISMATCH");
 });
 it("plans one exact custom sheet per job, without preview controls, zoom or receipt tail",()=>{
  const p=planDedicatedLabelSheets(args);
  expect(p).toMatchObject({totalLabels:5,totalSheets:3});
  expect(p.sheets.map(x=>x.payload.labelCount)).toEqual([2,2,1]);
  for(const x of p.sheets){
   expect(x.payload).toMatchObject({protocol:LABEL_PROTOCOL,paperWidthMm:104,paperHeightMm:30,dpi:203,printerId:"label-1",agentId:"agent-a"});
   expect(x.payload.html).toContain("@page{size:104mm 30mm;margin:0}");
   expect(x.payload.html.match(/class="sheet"/g)).toHaveLength(1);
   for(const forbidden of ["<script>","zoom:","@media screen","id=\"print-labels\"","tear-safe-tail"])expect(x.payload.html).not.toContain(forbidden);
  }
  expect(p.sheets[2].payload.html).toContain("LAST");expect(p.sheets[2].payload.html).not.toContain("001234");
 });
 it("accepts only explicit Android label capability with matching media",()=>{
  const b={...printer,runtime:"android_native" as const,transport:"android_label_raster_v1" as const};
  const a={...agent,runtime:b.runtime,transport:b.transport};
  expect(selectDedicatedLabelPrinter(scope,printer.printerId,[b],[a],101000)).toBe(b);
  expect(()=>selectDedicatedLabelPrinter(scope,printer.printerId,[b],[agent],101000)).toThrow("RW_LABEL_AGENT_UNAVAILABLE");
 });
 it("replays same request identically and rejects changed payload instead of sending another job",()=>{
  const one=planDedicatedLabelSheets(args).sheets[0],again=planDedicatedLabelSheets(args).sheets[0];
  expect(again).toEqual(one);
  const changed=planDedicatedLabelSheets({...args,settings:{...args.settings,showName:false}}).sheets[0];
  expect(changed.idempotencyKey).toBe(one.idempotencyKey);
  expect(changed.payloadDigest).not.toBe(one.payloadDigest);
  expect(()=>assessDedicatedLabelReplay(changed,{...one,status:"printed"})).toThrow("RW_LABEL_REPLAY_CONFLICT");
  expect(assessDedicatedLabelReplay(one,{...one,status:"printed"})).toBe("reuse_existing");
  expect(assessDedicatedLabelReplay(one,{...one,status:"failed"})).toBe("manual_review");
 });
});
