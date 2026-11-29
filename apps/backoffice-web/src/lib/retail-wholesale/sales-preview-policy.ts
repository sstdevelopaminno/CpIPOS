import {rwWarehouseUatAllowed} from "./warehouse-uat-policy";
export function rwSalesPreviewAllowed(tenantId:string,env:{
 RW_SALES_UI_UAT_ENABLED?:string;VERCEL_ENV?:string;RW_WAREHOUSE_UAT_ENABLED?:string;RW_WAREHOUSE_UAT_TENANT_ID?:string;RW_WAREHOUSE_UAT_TENANT_IDS?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_WAREHOUSE_UAT_PROJECT_REF?:string;
}){return env.RW_SALES_UI_UAT_ENABLED==="true"&&rwWarehouseUatAllowed(tenantId,env);}
