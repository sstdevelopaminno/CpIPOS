/** Staged RW opening recovery. No browser-supplied actor or tenant is accepted. */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
export function isRwOpeningProductId(value:unknown):value is string{return typeof value==="string"&&uuid.test(value);}
export function parseRwQuantityOnlyCommand(input:unknown){
 const invalid=():never=>{throw Error("RW_INVALID_QUANTITY_ONLY_COMMAND");};
 if(!input||typeof input!=="object"||Array.isArray(input))return invalid();
 const x=input as Record<string,unknown>;
 const {operation,branchId,productId,requestId,expectedUpdatedAt,sellUnit,evidence}=x;
 const keys=["operation","branchId","productId","requestId","expectedUpdatedAt","sellUnit","evidence",operation==="open"?"quantity":"unitCost"];
 if((operation!=="open"&&operation!=="resolve")||Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))return invalid();
 if(!isRwOpeningProductId(branchId)||!isRwOpeningProductId(productId)||!isRwOpeningProductId(requestId)
 ||typeof expectedUpdatedAt!=="string"||!iso.test(expectedUpdatedAt)||!Number.isFinite(Date.parse(expectedUpdatedAt))
 ||typeof sellUnit!=="string"||!sellUnit.trim()||sellUnit.length>120
 ||typeof evidence!=="string"||evidence.trim().length<3||evidence.trim().length>120||/[\x00-\x1f\x7f]/.test(evidence))return invalid();
 const common={branchId,productId,requestId,expectedUpdatedAt,sellUnit,evidence:evidence.trim()};
 if(operation==="open"){
  if(typeof x.quantity!=="number"||!Number.isSafeInteger(x.quantity)||x.quantity<1||x.quantity>999999999)return invalid();
  return {...common,operation,quantity:x.quantity} as const;
 }
 if(typeof x.unitCost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(x.unitCost)||Number(x.unitCost)<=0)return invalid();
 return {...common,operation,unitCost:Number(x.unitCost)} as const;
}
export function recoveredOpeningQuantity(metadata:unknown,sellUnit:string):number|null{
 if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))return null;
 const source=(metadata as Record<string,unknown>).catalog_count_source;
 if(!source||typeof source!=="object"||Array.isArray(source))return null;
 const row=source as Record<string,unknown>;
 if(row.unit!==sellUnit||typeof row.counted_quantity!=="number"||!Number.isSafeInteger(row.counted_quantity)||row.counted_quantity<1||row.counted_quantity>999999999||!Array.isArray(row.sources)||row.sources.length===0)return null;
 let sum=0;
 for(const item of row.sources){
  if(!item||typeof item!=="object"||Array.isArray(item))return null;
  const q=(item as Record<string,unknown>).qty;
  if(typeof q!=="number"||!Number.isSafeInteger(q)||q<1)return null;
  sum+=q;
 }
 return sum===row.counted_quantity?row.counted_quantity:null;
}
