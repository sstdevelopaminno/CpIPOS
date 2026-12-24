import { afterEach, describe, expect, it, vi } from "vitest";
import { POS118_CHOICE_SCOPE as scope, POS118_CHOICE_PRODUCTS as products, POS118_CHOICE_INGREDIENTS as ingredients, FIRST_GROUP, EXTRA_GROUP } from "@/lib/pos/pos118-existing-choice";
const mock = vi.hoisted(()=>({from:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>mock}));
import { loadPos118QrPortionRates, normalizePos118QrPortionItem, pos118QrPortionBillMode } from "@/lib/server/pos118-qr-portions";
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks()});
describe("scoped customer portion catalog",()=>{
  it("loads all 1,344 real-shape options in bounded batches, not truncated at 1,000",async()=>{
    vi.stubEnv("POS118_QR_PORTIONS_RELEASE_ENABLED","true");
    const groups=products.flatMap((id,index)=>[
      {id:"first-"+index,product_id:id,name:FIRST_GROUP,selection_type:"single",min_select:1,max_select:1,is_required:true},
      {id:"extra-"+index,product_id:id,name:EXTRA_GROUP,selection_type:"multiple",min_select:0,max_select:7,is_required:false}
    ]);
    const options=groups.flatMap(g=>ingredients.flatMap(id=>g.name===FIRST_GROUP?
      [{group_id:g.id,name:"POS118_FIRST:"+id,price_delta:0}]:
      Array.from({length:23},(_,n)=>({group_id:g.id,name:"POS118_EXTRA:"+id+":"+(n+1),price_delta:(n+1)*10}))));
    const filters:string[][]=[];
    mock.from.mockImplementation((table:string)=>{
      let selected:string[]=[];
      const chain={select:()=>chain,eq:()=>chain,in:(_key:string,values:string[])=>{
        selected=values;if(table==="product_modifier_groups")return Promise.resolve({data:groups,error:null});
        filters.push(values);return chain;
      },limit:(n:number)=>Promise.resolve({data:options.filter(o=>selected.includes(o.group_id)).slice(0,n),error:null})};
      return chain;
    });
    expect(options).toHaveLength(1344);
    const rates=await loadPos118QrPortionRates(scope,[...products]);
    expect(filters).toHaveLength(4);
    expect(filters.every(batch=>batch.length<=4)).toBe(true);
    expect(rates.size).toBe(8);
    for(const product of products)expect(rates.get(product)?.[ingredients[6]]["23"]).toBe(230);
  });
  it("never queries other branches or defaults the release flag on",async()=>{
    vi.stubEnv("POS118_QR_PORTIONS_RELEASE_ENABLED","true");
    expect((await loadPos118QrPortionRates({...scope,branch_id:"foreign"},[...products])).size).toBe(0);
    vi.stubEnv("POS118_QR_PORTIONS_RELEASE_ENABLED","false");
    expect((await loadPos118QrPortionRates(scope,[...products])).size).toBe(0);
    expect(mock.from).not.toHaveBeenCalled();
  });
  it("keeps legacy-only bills legacy, permits native-only and rejects mixed snapshots", async()=>{
    vi.stubEnv("POS118_QR_PORTIONS_RELEASE_ENABLED","true");
    expect(await pos118QrPortionBillMode(scope)).toBe("native");
    const current={...scope,table_session_order_id:"order-id"};
    let data: Array<{metadata: Record<string, unknown>}> = [];
    let error: unknown = null;
    const chain = {select:()=>chain,eq:()=>chain,gt:()=>chain,limit:()=>Promise.resolve({data,error})};
    mock.from.mockReturnValue(chain);
    data=[{metadata:{}}];
    expect(await pos118QrPortionBillMode(current)).toBe("legacy");
    data=[{metadata:{native_selection:{cart_line_id:"choice"}}}];
    expect(await pos118QrPortionBillMode(current)).toBe("native");
    data.push({metadata:{bill_line_state:"cancelled"}});
    expect(await pos118QrPortionBillMode(current)).toBe("native");
    data.push({metadata:{}});
    expect(await pos118QrPortionBillMode(current)).toBe("blocked");
    error={message:"lookup failed"};
    expect(await pos118QrPortionBillMode(current)).toBe("blocked");
    vi.stubEnv("POS118_QR_PORTIONS_RELEASE_ENABLED","false");
    expect(await pos118QrPortionBillMode(current)).toBe("legacy");
  });
  it("rejects invalid and duplicate quantities, and never rounds a client quote",()=>{
    const good={product_id:products[0],quantity:1,ingredient_portions:[{ingredient_id:ingredients[0],quantity:2}],quoted_unit_price:60};
    expect(normalizePos118QrPortionItem(good)).toEqual(good);
    expect(()=>normalizePos118QrPortionItem({...good,quoted_unit_price:60.001})).toThrow("POS118_PORTION_INVALID");
    expect(()=>normalizePos118QrPortionItem({...good,ingredient_portions:[...good.ingredient_portions,...good.ingredient_portions]})).toThrow("POS118_PORTION_INVALID");
  });
});
