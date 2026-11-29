type Warehouse={id:string;code:string;name:string;active:boolean;sku_count:string;carrying_minor:string};
type Documents={purchase_orders:string;supplier_invoices:string;incoming_transfers:string};
export type WarehouseSummary={enrolled:false;transactions_enabled:false;warehouses:null;branch_documents:null}|{enrolled:true;transactions_enabled:false;warehouses:Warehouse[];branch_documents:Documents};
function record(v:unknown):Record<string,unknown>|null{return v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;}
function digits(v:unknown):v is string{return typeof v==="string"&&/^\d{1,40}$/.test(v);}
export function parseRwLiveWarehouseSummary(v:unknown):WarehouseSummary|null{
 const r=record(v);if(!r||r.transactions_enabled!==false)return null;
 if(r.enrolled===false&&r.warehouses===null&&r.branch_documents===null)return {enrolled:false,transactions_enabled:false,warehouses:null,branch_documents:null};
 if(r.enrolled!==true||!Array.isArray(r.warehouses)||r.warehouses.length>100)return null;
 const d=record(r.branch_documents);if(!d||!digits(d.purchase_orders)||!digits(d.supplier_invoices)||!digits(d.incoming_transfers))return null;
 const warehouses:Warehouse[]=[];
 for(const v of r.warehouses){const w=record(v);if(!w||typeof w.id!=="string"||typeof w.code!=="string"||typeof w.name!=="string"||typeof w.active!=="boolean"||!digits(w.sku_count)||!digits(w.carrying_minor))return null;warehouses.push({id:w.id,code:w.code,name:w.name,active:w.active,sku_count:w.sku_count,carrying_minor:w.carrying_minor});}
 return {enrolled:true,transactions_enabled:false,warehouses,branch_documents:{purchase_orders:d.purchase_orders,supplier_invoices:d.supplier_invoices,incoming_transfers:d.incoming_transfers}};
}
export function formatWarehouseMinor(value:string){const n=BigInt(value);return (n/100n).toLocaleString("en-US")+"."+String(n%100n).padStart(2,"0");}
