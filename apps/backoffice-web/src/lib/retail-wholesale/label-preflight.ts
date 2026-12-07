import {layoutLabels,type LabelSettings} from "./label-print";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("RW_LABEL_REQUEST_INVALID");return v as Record<string,unknown>;};
const exact=(o:Record<string,unknown>,keys:string[])=>{if(Object.keys(o).some(k=>!keys.includes(k)))throw Error("RW_LABEL_REQUEST_INVALID");};
const id=(v:unknown)=>{if(typeof v!=="string"||!uuid.test(v))throw Error("RW_LABEL_REQUEST_INVALID");return v.toLowerCase();};
export function parseLabelPreflight(value:unknown){
 const v=obj(value);exact(v,["requestId","branchId","printerId","settings","items"]);
 const settings=obj(v.settings);
 const numeric=["paperWidth","paperHeight","labelWidth","labelHeight","marginX","marginY","gapX","gapY","columns","rows","dpi"] as const;
 exact(settings,[...numeric,"showName","showPrice","fillOrder"]);
 if(numeric.some(k=>typeof settings[k]!=="number"||!Number.isFinite(settings[k]))||typeof settings.showName!=="boolean"||typeof settings.showPrice!=="boolean"||(settings.fillOrder!==undefined&&settings.fillOrder!=="row"&&settings.fillOrder!=="column"))throw Error("RW_LABEL_REQUEST_INVALID");
 const s={...settings,fillOrder:settings.fillOrder??"row"} as LabelSettings;
 layoutLabels(s);
 if(!Array.isArray(v.items)||v.items.length<1||v.items.length>500)throw Error("RW_LABEL_REQUEST_INVALID");
 let total=0;const seen=new Set<string>();
 const items=v.items.map(raw=>{const item=obj(raw);exact(item,["productId","copies"]);const productId=id(item.productId),copies=item.copies;
 if(typeof copies!=="number"||!Number.isSafeInteger(copies)||copies<1||copies>500||seen.has(productId)||(total+=copies)>500)throw Error("RW_LABEL_REQUEST_INVALID");seen.add(productId);return {productId,copies};});
 return {requestId:id(v.requestId),branchId:id(v.branchId),printerId:id(v.printerId),settings:s,items};
}
