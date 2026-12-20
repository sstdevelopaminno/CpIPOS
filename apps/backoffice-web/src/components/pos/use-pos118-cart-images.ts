"use client";
import {useEffect,useState} from "react";
import {resolveProductMediaCardUrls,type ProductMediaCardAsset} from "@/lib/pos/product-media-cache";

export function usePos118CartImages(enabled:boolean,cart:readonly {product_id:string}[]) {
  const key=enabled?[...new Set(cart.map(row=>row.product_id))].sort().join(","):"";
  const [state,setState]=useState<{key:string;urls:Record<string,string>}>({key:"",urls:{}});
  useEffect(()=>{
    if(!key)return;
    let live=true;
    let revoke=()=>{};
    const controller=new AbortController();
    const timer=window.setTimeout(()=>controller.abort(),5000);
    void (async()=>{
      try{
        const response=await fetch(`/api/pos/product-media?product_ids=${encodeURIComponent(key)}`,{cache:"no-store",credentials:"include",signal:controller.signal});
        if(!response.ok)return;
        const body=await response.json() as {data?:{images?:Record<string,ProductMediaCardAsset>;device_cache_enabled?:boolean;quota?:{device_cache_quota_bytes?:number}}};
        if(!live||!body.data)return;
        const resolved=await resolveProductMediaCardUrls(body.data.images??{},{enabled:body.data.device_cache_enabled===true,maxBytes:Math.max(0,Number(body.data.quota?.device_cache_quota_bytes??0))});
        if(!live){resolved.revoke();return;}
        revoke=resolved.revoke;
        setState({key,urls:resolved.urls});
      } catch { /* Product name remains the fallback; never block checkout. */ }
      finally{window.clearTimeout(timer);}
    })();
    return()=>{live=false;controller.abort();window.clearTimeout(timer);revoke();};
  },[key]);
  return enabled&&state.key===key?state.urls:{};
}
