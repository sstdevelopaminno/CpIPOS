"use client";
import {useEffect,useRef,useState} from "react";
type Detector={detect(source:HTMLVideoElement):Promise<Array<{rawValue:string}>>};
type DetectorCtor=new(options:{formats:string[]})=>Detector;
type BarcodeWindow=Window&{BarcodeDetector?:DetectorCtor};
export function RwMobileBarcodeCamera({th,disabled,onScan}:{th:boolean;disabled:boolean;onScan:(value:string)=>void}){
 const [active,setActive]=useState(false),[error,setError]=useState("");
 const video=useRef<HTMLVideoElement>(null);
 const scan=useRef(onScan);
 useEffect(()=>{scan.current=onScan;},[onScan]);
 useEffect(()=>{
  if(!active||disabled)return;
  let stopped=false,stream:MediaStream|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  const stop=()=>{stopped=true;clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());if(video.current)video.current.srcObject=null;};
  const fail=(message:string)=>{if(stopped)return;stop();setError(message);setActive(false);};
  const unsupported=th?"เบราว์เซอร์นี้ยังไม่รองรับการสแกนด้วยกล้อง ใช้เครื่องอ่านบาร์โค้ดหรือพิมพ์รหัสได้":"Camera barcode scanning is not supported here. Use a scanner or type the code.";
  const Ctor=(window as BarcodeWindow).BarcodeDetector;
  if(!Ctor||!navigator.mediaDevices?.getUserMedia){fail(unsupported);return stop;}
  const deadline=setTimeout(()=>fail(th?"หมดเวลาสแกน กรุณาลองใหม่หรือพิมพ์รหัส":"Scan timed out. Retry or type the code."),30000);
  void (async()=>{
   try{
    const detector=new Ctor({formats:["ean_13","ean_8","upc_a","upc_e","code_128","code_39","itf","qr_code"]});
    const media=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"}}});
    if(stopped){media.getTracks().forEach(t=>t.stop());return;}
    stream=media;
    const el=video.current;if(!el){stop();return;}
    el.srcObject=media;await el.play();
    const detect=async()=>{
     if(stopped)return;
     try{
      if(el.readyState>=2){
       const results=await detector.detect(el);
       if(stopped)return;
       const codes=[...new Set(results.map(r=>r.rawValue.trim()).filter(v=>v.length>0&&v.length<=128))];
       if(codes.length===1){stop();setActive(false);scan.current(codes[0]);return;}
      }
     }catch{fail(unsupported);return;}
     if(!stopped)timer=setTimeout(()=>void detect(),250);
    };
    void detect();
   }catch{fail(th?"เปิดกล้องไม่ได้หรือไม่ได้รับอนุญาต ใช้ช่องกรอกรหัสแทน":"Camera unavailable or permission denied. Use the barcode input.");}
  })();
  return()=>{clearTimeout(deadline);stop();};
 },[active,disabled,th]);
 return <div className="space-y-2">
 <button type="button" disabled={disabled} onClick={()=>{setError("");setActive(v=>!v);}} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 font-bold text-blue-800 disabled:opacity-50"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/></svg><span>{active&&!disabled?(th?"หยุดกล้อง":"Stop camera"):(th?"สแกนบาร์โค้ดด้วยกล้อง":"Scan barcode with camera")}</span></button>
 {active&&!disabled&&<video ref={video} muted playsInline className="aspect-video w-full rounded-lg bg-black" aria-label={th?"กล้องสแกนสินค้า":"Product scanner camera"}/>}
 {error&&<p role="status" className="text-xs text-amber-800">{error}</p>}
 </div>;
}
