"use client";
import {opticalCode128Svg} from "@/lib/optical/optical-code128-barcode";

export function OpticalStockBarcode({sku,large=false}:{sku:string|null|undefined;large?:boolean}){
 if(!sku)return null;
 let src:string;
 try{src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(opticalCode128Svg(sku));}
 catch{return null;}
 // Preserve quiet zones and aspect ratio; long codes can scroll in the enlarged dialog.
 return <span className={"block overflow-x-auto rounded bg-white "+(large?"max-w-full p-2":"w-40 p-1")}>
   {/* eslint-disable-next-line @next/next/no-img-element */}
   <img src={src} alt={"Code 128: "+sku} className={large?"block h-auto w-full min-w-[280px]":"block h-auto w-full"} style={large?{minWidth:Math.max(280,(sku.length+3)*22+52)}:undefined}/>
 </span>;
}
