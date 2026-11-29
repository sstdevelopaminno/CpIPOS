import {describe,it,expect} from "vitest";
import {rwWarehouseUatAllowed} from "../../src/lib/retail-wholesale/warehouse-uat-policy";
const a="00000000-0000-0000-0000-000000000001";
const b="00000000-0000-0000-0000-000000000002";
const c="00000000-0000-0000-0000-000000000003";
const base={VERCEL_ENV:"preview",RW_WAREHOUSE_UAT_ENABLED:"true",RW_WAREHOUSE_UAT_PROJECT_REF:"aaaaaaaaaaaaaaaaaaaa",NEXT_PUBLIC_SUPABASE_URL:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co"};
describe("RW warehouse UAT release fence",()=>{
 it("preserves the exact single-tenant configuration",()=>{
  expect(rwWarehouseUatAllowed(a,{...base,RW_WAREHOUSE_UAT_TENANT_ID:a})).toBe(true);
  expect(rwWarehouseUatAllowed(b,{...base,RW_WAREHOUSE_UAT_TENANT_ID:a})).toBe(false);
  expect(rwWarehouseUatAllowed(a,{...base,RW_WAREHOUSE_UAT_TENANT_ID:a+","+b})).toBe(false);
 });
 it("supports distinct explicitly enrolled synthetic RW tenants, never others",()=>{
  const config={...base,RW_WAREHOUSE_UAT_TENANT_IDS:a+", "+b};
  expect(rwWarehouseUatAllowed(a,config)).toBe(true);
  expect(rwWarehouseUatAllowed(b,config)).toBe(true);
  expect(rwWarehouseUatAllowed(c,config)).toBe(false);
  expect(rwWarehouseUatAllowed("",config)).toBe(false);
  expect(rwWarehouseUatAllowed(a,{...config,RW_WAREHOUSE_UAT_TENANT_ID:a})).toBe(true);
  expect(rwWarehouseUatAllowed(a,{...config,RW_WAREHOUSE_UAT_TENANT_ID:c})).toBe(false);
 });
 it("fails closed for invalid, empty, duplicate or wildcard enrolment",()=>{
  for(const value of ["", "*", a+",", a+","+a, a+",not-a-uuid", a+","+Array.from({length:20},(_,i)=>"00000000-0000-0000-0000-"+String(i+10).padStart(12,"0")).join(",")]){
   expect(rwWarehouseUatAllowed(a,{...base,RW_WAREHOUSE_UAT_TENANT_ID:a,RW_WAREHOUSE_UAT_TENANT_IDS:value})).toBe(false);
  }
 });
 it("requires preview, explicit switch and exact isolated database for every tenant",()=>{
  const config={...base,RW_WAREHOUSE_UAT_TENANT_IDS:a+","+b};
  for(const tenant of [a,b]){
   expect(rwWarehouseUatAllowed(tenant,{...config,RW_WAREHOUSE_UAT_PROJECT_REF:"wznixoeezgyhtwurcswb",NEXT_PUBLIC_SUPABASE_URL:"https://wznixoeezgyhtwurcswb.supabase.co"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,VERCEL_ENV:"production"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,RW_WAREHOUSE_UAT_ENABLED:"false"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,RW_WAREHOUSE_UAT_PROJECT_REF:"deejlitaivfnsbwqdugy",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,NEXT_PUBLIC_SUPABASE_URL:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co.evil.test"})).toBe(false);
   expect(rwWarehouseUatAllowed(tenant,{...config,NEXT_PUBLIC_SUPABASE_URL:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co/?x=1"})).toBe(false);
  }
 });
});
