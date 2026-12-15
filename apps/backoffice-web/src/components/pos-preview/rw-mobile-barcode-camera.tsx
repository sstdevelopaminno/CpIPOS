"use client";
import {useEffect,useRef,useState} from "react";
type Detector={detect(source:HTMLVideoElement):Promise<Array<{rawValue:string}>>};
type DetectorCtor=new(options:{formats:string[]})=>Detector;
type BarcodeWindow=Window&{BarcodeDetector?:DetectorCtor};
export function RwMobileBarcodeCamera({th,disabled,onScan,hero=false}:{th:boolean;disabled:boolean;onScan:(value:string)=>void;hero?:boolean}){
 const [active,setActive]=useState(false),[error,setError]=useState("");
 const video=useRef<HTMLVideoElement>(null);
 const scan=useRef(onScan);
 useEffect(()=>{scan.current=onScan;},[onScan]);
 useEffect(()=>{
  if(!active||disabled)return;
  let stopped=false,stream:MediaStream|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  const stop=()=>{stopped=true;clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());if(video.current)video.current.srcObject=null;};
  const fail=(message:string)=>{if(stopped)return;stop();setError(message);setActive(false);};
  const unsupported=th?"อุปกรณ์นี้เปิดกล้องไม่ได้ กรุณาอนุญาตสิทธิ์กล้องหรือใช้เครื่องสแกนภายนอก":"Camera access is unavailable. Allow camera access or use an external scanner.";
  if(!navigator.mediaDevices?.getUserMedia){fail(unsupported);return stop;}
  const deadline=setTimeout(()=>fail(th?"หมดเวลาสแกน กรุณาลองใหม่หรือพิมพ์รหัส":"Scan timed out. Retry or type the code."),45000);
  void (async()=>{
   try{
    const media=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720}}});
    if(stopped){media.getTracks().forEach(t=>t.stop());return;}
    stream=media;
    const el=video.current;if(!el){stop();return;}
    el.srcObject=media;await el.play();
    let detector:Detector|undefined;
    const Ctor=(window as BarcodeWindow).BarcodeDetector;
    if(Ctor){try{detector=new Ctor({formats:["ean_13","ean_8","upc_a","upc_e","code_128","code_39","itf","qr_code"]});}catch{/* native format support differs; use fallback */}}
    let fallback:((source:HTMLVideoElement)=>string[])|undefined;
    const loadFallback=async()=>{
     const {decodeBarcodeFrame}=await import("@/lib/retail-wholesale/barcode-frame-decoder");
     const canvas=document.createElement("canvas");
     const ctx=canvas.getContext("2d",{willReadFrequently:true});
     if(!ctx)throw Error("canvas unavailable");
     return (source:HTMLVideoElement)=>{
      const scale=Math.min(1,960/Math.max(source.videoWidth,source.videoHeight));
      canvas.width=Math.max(1,Math.round(source.videoWidth*scale));
      canvas.height=Math.max(1,Math.round(source.videoHeight*scale));
      ctx.drawImage(source,0,0,canvas.width,canvas.height);
      const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      return decodeBarcodeFrame(rgba,canvas.width,canvas.height);
     };
    };
    let prior="";
    const detect=async()=>{
     if(stopped)return;
     try{
      if(el.readyState>=2&&el.videoWidth>0&&el.videoHeight>0){
       let values:string[]=[];
       if(detector){try{values=(await detector.detect(el)).map(r=>r.rawValue);}catch{detector=undefined;}}
       if(!detector){fallback??=await loadFallback();if(stopped)return;values=fallback(el);}
       if(stopped)return;
       const codes=[...new Set(values.map(v=>v.trim()).filter(v=>v.length>0&&v.length<=128))];
       if(codes.length===1&&codes[0]===prior){stop();setActive(false);scan.current(codes[0]);return;}
       prior=codes.length===1?codes[0]:"";
      }
     }catch{fail(th?"ระบบอ่านบาร์โค้ดขัดข้อง ลองใหม่หรือพิมพ์รหัส":"Barcode decoder failed. Retry or type the code.");return;}
     if(!stopped)timer=setTimeout(()=>void detect(),250);
    };
    void detect();
   }catch{fail(th?"เปิดกล้องไม่ได้หรือไม่ได้รับอนุญาต ใช้ช่องกรอกรหัสแทน":"Camera unavailable or permission denied. Use the barcode input.");}
  })();
  return()=>{clearTimeout(deadline);stop();};
 },[active,disabled,th]);
 return <div className="space-y-2">
 <button type="button" disabled={disabled} onClick={()=>{setError("");setActive(v=>!v);}} className={hero?"flex min-h-24 w-full items-center gap-4 rounded-2xl bg-gradient-to-r from-blue-600 to-blue-800 px-5 text-left text-xl font-extrabold text-white shadow-sm disabled:opacity-50":"flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 font-bold text-blue-800 disabled:opacity-50"}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={hero?"h-10 w-10 shrink-0":"shrink-0"}><path d="M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/></svg><span>{active&&!disabled?(th?"หยุดกล้อง":"Stop camera"):(th?"สแกนบาร์โค้ดด้วยกล้อง":"Scan barcode with camera")}{hero&&!active&&<small className="mt-1 block text-sm font-normal text-blue-100">{th?"เพิ่มสินค้า / ตรวจสอบสินค้า":"Add / check products"}</small>}</span></button>
 {active&&!disabled&&<div className="space-y-2"><div className="relative aspect-[2/1] w-full overflow-hidden rounded-xl bg-black"><video ref={video} muted playsInline className="absolute inset-0 h-full w-full object-cover object-center" aria-label={th?"กล้องสแกนสินค้า":"Product scanner camera"}/><div aria-hidden="true" className="pointer-events-none absolute inset-x-[8%] inset-y-[24%] rounded-lg border-2 border-white/90"><div className="absolute inset-x-2 top-1/2 h-0.5 bg-emerald-400 shadow-[0_0_8px_#34d399]"/></div></div><p className="text-center text-xs font-medium text-slate-600">{th?"จัดบาร์โค้ดแนวนอนให้อยู่กลางกรอบ ไม่ต้องหมุนโทรศัพท์":"Align the barcode horizontally in the guide. Keep your phone upright."}</p></div>}
 {error&&<p role="status" className="text-xs text-amber-800">{error}</p>}
 </div>;
}
