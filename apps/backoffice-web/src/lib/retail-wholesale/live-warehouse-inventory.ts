export type InventoryRow={warehouse_id:string;code:string;warehouse_name:string;sku:string;product_name:string|null;quantity:string;carrying_minor:string;transit_quantity:string};
export type Inventory={warehouse_count:string;sku_count:string;quantity:string;carrying_minor:string;transit_quantity:string;filtered_count:string;page:number;rows:InventoryRow[]};
const rec=(v:unknown)=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const digits=(v:unknown):v is string=>typeof v==="string"&&/^\d{1,40}$/.test(v);
export function parseWarehouseInventory(v:unknown):Inventory|null{
 const r=rec(v);if(!r||typeof r.page!=="number"||!Number.isInteger(r.page)||r.page<0||r.page>9999||!Array.isArray(r.rows)||r.rows.length>50)return null;
 const keys=["warehouse_count","sku_count","quantity","carrying_minor","transit_quantity","filtered_count"] as const;
 const totals={} as Record<typeof keys[number],string>;
 for(const k of keys){const n=r[k];if(!digits(n))return null;totals[k]=n;}
 const rows:InventoryRow[]=[];
 for(const x of r.rows){const a=rec(x);if(!a||typeof a.warehouse_id!=="string"||typeof a.code!=="string"||typeof a.warehouse_name!=="string"||typeof a.sku!=="string"||(a.product_name!==null&&typeof a.product_name!=="string")||!digits(a.quantity)||!digits(a.carrying_minor)||!digits(a.transit_quantity))return null;rows.push({warehouse_id:a.warehouse_id,code:a.code,warehouse_name:a.warehouse_name,sku:a.sku,product_name:a.product_name,quantity:a.quantity,carrying_minor:a.carrying_minor,transit_quantity:a.transit_quantity});}
 return {...totals,page:r.page,rows};
}
export function warehouseUnitMinor(quantity:string,minor:string){const q=BigInt(quantity);return q===0n?null:((BigInt(minor)*2n+q)/(q*2n)).toString();}
