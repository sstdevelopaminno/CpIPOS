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
  const unsupported=th?"อุปกรณ์นี้เปิดกล้องไม่ได้ กรุณาอนุญาตสิทธิ์กล้องหรือใช้เครื่องสแกนภายนอก":"Camera access is unavailable. Allow camera access or use an external scanner.";
  if(!navigator.mediaDevices?.getUserMedia){fail(unsupported);return stop;}
  const deadline=setTimeout(()=>fail(th?"หมดเวลาสแกน กรุณาลองใหม่หรือพิมพ์รหัส":"Scan timed out. Retry or type the code."),45000);
  void (async()=>{
   try{
    const media=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"}}});
    if(stopped){media.getTracks().forEach(t=>t.stop());return;}
    stream=media;
    const el=video.current;if(!el){stop();return;}
    el.srcObject=media;await el.play();
    let detector:Detector|undefined;
    const Ctor=(window as BarcodeWindow).BarcodeDetector;
    if(Ctor){try{detector=new Ctor({formats:["ean_13","ean_8","upc_a","upc_e","code_128","code_39","itf","qr_code"]});}catch{/* native format support differs; use fallback */}}
    let fallback:((source:HTMLVideoElement)=>string[])|undefined;
    const loadFallback=async()=>{
     const z=await import("@zxing/library");
     const reader=new z.MultiFormatReader();
     reader.setHints(new Map([[z.DecodeHintType.POSSIBLE_FORMATS,[z.BarcodeFormat.EAN_13,z.BarcodeFormat.EAN_8,z.BarcodeFormat.UPC_A,z.BarcodeFormat.UPC_E,z.BarcodeFormat.CODE_128,z.BarcodeFormat.CODE_39,z.BarcodeFormat.ITF,z.BarcodeFormat.QR_CODE]]]));
     const canvas=document.createElement("canvas");
     const ctx=canvas.getContext("2d",{willReadFrequently:true});
     if(!ctx)throw Error("canvas unavailable");
     return (source:HTMLVideoElement)=>{
      const scale=Math.min(1,960/Math.max(source.videoWidth,source.videoHeight));
      canvas.width=Math.max(1,Math.round(source.videoWidth*scale));
      canvas.height=Math.max(1,Math.round(source.videoHeight*scale));
      ctx.drawImage(source,0,0,canvas.width,canvas.height);
      const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const gray=new Uint8ClampedArray(canvas.width*canvas.height);
      for(let p=0,j=0;p<gray.length;p++,j+=4)gray[p]=(rgba[j]+2*rgba[j+1]+rgba[j+2])>>2;
      try{return [reader.decodeWithState(new z.BinaryBitmap(new z.HybridBinarizer(new z.RGBLuminanceSource(gray,canvas.width,canvas.height)))).getText()];}
      catch(e){if(e instanceof z.NotFoundException||e instanceof z.ChecksumException||e instanceof z.FormatException)return [];throw e;}
      finally{reader.reset();}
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
 <button type="button" disabled={disabled} onClick={()=>{setError("");setActive(v=>!v);}} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 font-bold text-blue-800 disabled:opacity-50"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/></svg><span>{active&&!disabled?(th?"หยุดกล้อง":"Stop camera"):(th?"สแกนบาร์โค้ดด้วยกล้อง":"Scan barcode with camera")}</span></button>
 {active&&!disabled&&<video ref={video} muted playsInline className="aspect-video w-full rounded-lg bg-black" aria-label={th?"กล้องสแกนสินค้า":"Product scanner camera"}/>}
 {error&&<p role="status" className="text-xs text-amber-800">{error}</p>}
 </div>;
}
