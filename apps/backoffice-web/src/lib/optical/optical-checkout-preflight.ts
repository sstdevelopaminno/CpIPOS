import {opticalStockBatches,opticalMergeStockSnapshots,opticalUnavailableProduct} from "./optical-checkout-guard";
type Scope={tenant_id:string;branch_id:string};
type Item={product_id:string;quantity:number};
type Snapshot=Scope&{products:{id:string;stock_on_hand_units:number}[]};
/** Bounded, read-only preflight; no automatic retry, order creation or payment. */
export async function verifyOpticalCheckoutStock(scope:Scope,items:readonly Item[],load:typeof fetch=fetch){
 if(!scope.tenant_id||!scope.branch_id||!items.length)throw Error("Optical checkout scope or basket missing");
 const normalized=items.map(i=>({...i,product_id:i.product_id.toLowerCase()}));
 const batches=opticalStockBatches(normalized.map(i=>i.product_id));
 const c=new AbortController(),timeout=setTimeout(()=>c.abort(),12000);
 try{
  const snapshots:Snapshot[]=[];
  for(const ids of batches){
   const params=new URLSearchParams();for(const id of ids)params.append("product_id",id);
   const response=await load("/api/pos/optical/stock/availability?"+params,{credentials:"same-origin",cache:"no-store",signal:c.signal});
   const body=await response.json() as {data?:Snapshot;error?:unknown};
   if(!response.ok||body.error||!body.data)throw Error("Optical stock not verified. Check the original basket before collecting payment.");
   snapshots.push(body.data);
  }
  return opticalUnavailableProduct(normalized,opticalMergeStockSnapshots(scope,batches,snapshots));
 }finally{clearTimeout(timeout);}
}
