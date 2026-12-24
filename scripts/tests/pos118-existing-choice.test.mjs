import test from "node:test";
import assert from "node:assert/strict";
import {POS118_CHOICE_SCOPE,POS118_CHOICE_PRODUCTS,POS118_CHOICE_INGREDIENTS,isPos118ChoiceScope,selectExistingPos118Choices,selectPlainPos118Choice,FIRST_GROUP,EXTRA_GROUP} from "../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts";
const productId=POS118_CHOICE_PRODUCTS[0];
const ingredients=POS118_CHOICE_INGREDIENTS.map((id,i)=>({id,name:["บะหมี่กลม","บะหมี่แบน","วุ้นเส้น","เส้นมาม่า","เส้นเล็ก","เส้นหมี่ขาว","เส้นใหญ่"][i],quantity:1}));
const groups=[{id:"first",product_id:productId,name:FIRST_GROUP,selection_type:"single",is_required:true,min_select:1,max_select:1},{id:"extra",product_id:productId,name:EXTRA_GROUP,selection_type:"multiple",is_required:false,min_select:0,max_select:7}];
const options=ingredients.map(i=>({id:"first:"+i.id,group_id:"first",name:"POS118_FIRST:"+i.id,price_delta:0,ingredients:ingredients.filter(j=>j.id!==i.id).map(j=>({ingredient_id:j.id,quantity_delta_per_item:-1}))}));
for(let n=1;n<=23;n++)options.push({id:"extra:"+n,group_id:"extra",name:"POS118_EXTRA:"+ingredients[1].id+":"+n,price_delta:10*n,ingredients:[{ingredient_id:ingredients[1].id,quantity_delta_per_item:n}]});
const quote=(optionNotes,claimed,changes={})=>selectExistingPos118Choices({productId,regular:60,special:70,claimed,optionNotes,ingredients,groups,options,...changes});
test("only exact tenant branch device allowlist",()=>{assert.equal(isPos118ChoiceScope(POS118_CHOICE_SCOPE),true);for(const key of Object.keys(POS118_CHOICE_SCOPE))assert.equal(isPos118ChoiceScope({...POS118_CHOICE_SCOPE,[key]:"other"}),false)});
test("first portion included, configured flat extra 10, exact special and regular",()=>{
 assert.equal(quote("บะหมี่แบน",70).price_kind,"special");
 assert.equal(quote("บะหมี่แบน x2",80).extra_price,10);
 assert.equal(quote("บะหมี่แบน x3",90).extra_price,20);
 assert.equal(quote("บะหมี่แบน x2",70).price_kind,"regular");
 assert.equal(quote("เส้นใหญ่, บะหมี่แบน",80).extra_price,10);
 for(const name of ingredients.map(i=>i.name))assert.equal(quote(name,60).extra_price,0);
});
test("selected requirements net precisely and no other stock",()=>{
 const q=quote("เส้นเล็ก, บะหมี่แบน x2",90);
 const grams=Object.fromEntries(ingredients.map(i=>[i.id,1]));
 for(const id of q.modifier_option_ids)for(const d of options.find(o=>o.id===id).ingredients)grams[d.ingredient_id]+=d.quantity_delta_per_item;
 assert.equal(grams[ingredients[1].id],2);assert.equal(grams[ingredients[4].id],1);
 assert.equal(Object.values(grams).reduce((a,b)=>a+b,0),3);
});
test("reject unspecified extras, arbitrary prices, duplicate/unknown choices and invalid scope",()=>{
 for(const [note,price] of [["บะหมี่กลม x2",80],["บะหมี่แบน x2",81],["บะหมี่แบน x2",60],["บะหมี่แบน, บะหมี่แบน",80],["เส้นปลอม",70],["",70],["บะหมี่แบน x25",310]])assert.throws(()=>quote(note,price));
 assert.throws(()=>quote("บะหมี่แบน x2",80,{productId:"unapproved"}));
 assert.throws(()=>quote("บะหมี่แบน x2",80,{ingredients:ingredients.map(i=>({...i,quantity:2}))}));
 assert.throws(()=>quote("บะหมี่แบน x2",80,{options:options.map(o=>o.id==="extra:1"?{...o,ingredients:[{ingredient_id:ingredients[0].id,quantity_delta_per_item:1}]}:o)}));
});
test("display uses configured catalog rather than manual price", async()=>{
 const {configuredPos118ChoiceExtra}=await import("../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts");
 const linked=ingredients.map(i=>({ingredient_id:i.id,name:i.name}));
 const display=groups.map(g=>({...g,options:options.filter(o=>o.group_id===g.id)}));
 assert.equal(configuredPos118ChoiceExtra("บะหมี่แบน x2",linked,display),10);
 assert.equal(configuredPos118ChoiceExtra("เส้นใหญ่, บะหมี่แบน x2",linked,display),20);
 assert.equal(configuredPos118ChoiceExtra("เส้นใหญ่ x2",linked,display),null);
 assert.equal(configuredPos118ChoiceExtra("บะหมี่แบน",linked,display),0);
});
test("mixed cart plain items have a canonical snapshot without altering stock modifiers",()=>{
 const plain=selectPlainPos118Choice({regular:15,special:18,claimed:15,groupCount:0});
 assert.deepEqual(plain,{price_kind:"regular",modifier_option_ids:[]});
 assert.equal(selectPlainPos118Choice({regular:15,special:18,claimed:18,groupCount:0}).price_kind,"special");
 assert.throws(()=>selectPlainPos118Choice({regular:15,special:18,claimed:25,groupCount:0}));
 assert.throws(()=>selectPlainPos118Choice({regular:15,special:null,claimed:15,groupCount:1}));
});
