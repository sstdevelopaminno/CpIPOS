import {describe,expect,it} from "vitest";
import {bulkStockConfig,bulkStockScopeAllowed,bulkStockCatalogHash,bulkStockRequestId,bulkStockProof,
 bulkStockProofAllowed,bulkStockAssess,parseBulkStockCommit,BULK_STOCK_PROOF_TTL} from "../../src/lib/retail-wholesale/bulk-stock-count";
const tenant="11111111-1111-4111-8111-111111111111",branch="22222222-2222-4222-8222-222222222222";
const actor="33333333-3333-4333-8333-333333333333",run="44444444-4444-4444-8444-444444444444";
const id="55555555-5555-4555-8555-555555555555",other="66666666-6666-4666-8666-666666666666";
const env={RW_BULK_STOCK_ENABLED:"true",RW_BULK_STOCK_TENANT_ID:tenant,RW_BULK_STOCK_BRANCH_ID:branch,
 RW_BULK_STOCK_RUN_ID:run,RW_BULK_STOCK_CATALOG_HASH:bulkStockCatalogHash([id,other]),
 RW_BULK_STOCK_EXPECTED_COUNT:"2",RW_BULK_STOCK_PLAN_SECRET:"test-only-secret-not-for-production"};
const config=bulkStockConfig(env)!;
describe("controlled bulk count",()=>{
 it("fails closed without exact configuration, tenant, branch and management role",()=>{
  expect(bulkStockConfig({})).toBeNull();
  expect(bulkStockConfig({...env,RW_BULK_STOCK_EXPECTED_COUNT:"2001"})).toBeNull();
  expect(bulkStockConfig({...env,RW_BULK_STOCK_ENABLED:"false"})).toBeNull();
  const scope={tenantId:tenant,branchId:branch,userId:actor,branchRole:"owner"};
  expect(bulkStockScopeAllowed(config,scope)).toBe(true);
  expect(bulkStockScopeAllowed(config,{...scope,tenantId:other})).toBe(false);
  expect(bulkStockScopeAllowed(config,{...scope,branchId:other})).toBe(false);
  expect(bulkStockScopeAllowed(config,{...scope,branchRole:"staff"})).toBe(false);
 });
 it("pins the catalog and makes retries deterministic per product/run/scope",()=>{
  expect(bulkStockCatalogHash([other,id])).toBe(config.catalogHash);
  expect(bulkStockCatalogHash([id])).not.toBe(config.catalogHash);
  expect(bulkStockRequestId(config,id)).toBe(bulkStockRequestId(config,id));
  expect(bulkStockRequestId(config,id)).not.toBe(bulkStockRequestId(config,other));
  expect(bulkStockRequestId(config,id)).not.toBe(bulkStockRequestId({...config,runId:other},id));
  expect(bulkStockRequestId(config,id)).not.toBe(bulkStockRequestId({...config,branchId:other},id));
 });
 it("rejects modified, expired, wrong-actor and wrong-product proofs and duplicate batch rows",()=>{
  const now=10000,expires=now+BULK_STOCK_PROOF_TTL,proof=bulkStockProof(config,actor,id,expires);
  expect(bulkStockProofAllowed(config,actor,id,expires,proof,now)).toBe(true);
  expect(bulkStockProofAllowed(config,other,id,expires,proof,now)).toBe(false);
  expect(bulkStockProofAllowed(config,actor,other,expires,proof,now)).toBe(false);
  expect(bulkStockProofAllowed(config,actor,id,expires,proof,expires)).toBe(false);
  expect(bulkStockProofAllowed(config,actor,id,expires,proof.replace(/^./,proof[0]==="0"?"1":"0"),now)).toBe(false);
  expect(parseBulkStockCommit({confirmed:true,expires,rows:[{id,proof,kind:"count_adjustment"}]}).rows).toHaveLength(1);
  expect(()=>parseBulkStockCommit({confirmed:true,expires,rows:[{id,proof,kind:"count_adjustment"},{id,proof,kind:"count_adjustment"}]})).toThrow();
  expect(()=>parseBulkStockCommit({confirmed:true,expires,rows:[{id,proof,kind:"count_adjustment",delta:500}]})).toThrow();
  expect(()=>parseBulkStockCommit({confirmed:false,expires,rows:[{id,proof,kind:"count_adjustment"}]})).toThrow();
 });
 it("pins provisional 15-baht opening and rejects purpose changes",()=>{
  const openingEnv={...env,RW_BULK_STOCK_OPENING_COST:"15",RW_BULK_STOCK_OPENING_HASH:bulkStockCatalogHash([id]),RW_BULK_STOCK_OPENING_COUNT:"1"};
  const c=bulkStockConfig(openingEnv)!;
  expect(c.opening?.cost).toBe(15);
  expect(bulkStockConfig({...openingEnv,RW_BULK_STOCK_OPENING_COST:"20"})).toBeNull();
  expect(bulkStockConfig({...openingEnv,RW_BULK_STOCK_OPENING_HASH:""})).toBeNull();
  const now=10000,expires=now+BULK_STOCK_PROOF_TTL,proof=bulkStockProof(c,actor,id,expires,"opening_balance");
  expect(bulkStockProofAllowed(c,actor,id,expires,proof,now,"opening_balance")).toBe(true);
  expect(bulkStockProofAllowed(c,actor,id,expires,proof,now,"count_adjustment")).toBe(false);
  expect(bulkStockProofAllowed(config,actor,id,expires,proof,now,"opening_balance")).toBe(false);
  expect(bulkStockProofAllowed({...c,opening:{...c.opening!,catalogHash:bulkStockCatalogHash([other])}},actor,id,expires,proof,now,"opening_balance")).toBe(false);
 });
 it("blocks unknown costs, shared ingredients, and overflow rather than fabricating cost",()=>{
  const p={id,sku:"1",name:"Test",stock_deduction_mode:"recipe_deduction"};
  const r={product_id:id,ingredient_id:other,quantity_per_item:1,applies_when_takeaway_only:false};
  const ingredient={id:other,name:"STOCK:1",base_unit:"piece",quantity_on_hand:25,avg_unit_cost:10};
  expect(bulkStockAssess(p,[r],ingredient,1).blocked).toBeNull();
  expect(bulkStockAssess(p,[r],{...ingredient,avg_unit_cost:0},1).blocked).toBe("cost");
  expect(bulkStockAssess(p,[r],ingredient,2).blocked).toBe("mapping");
  expect(bulkStockAssess(p,[r],{...ingredient,quantity_on_hand:999999950},1).blocked).toBe("quantity");
 });
});
