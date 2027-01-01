// POS-118 only: map the existing ingredient picker to existing catalog Choice IDs.
export const POS118_CHOICE_SCOPE={tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",device_id:"03af6b52-18e3-4a55-a480-8d10ba51d354",device_code:"POS-118"} as const;
export const POS118_CHOICE_PRODUCTS=["3e1cb8af-4106-4922-8566-0f2f7637a35e","137ea7f3-88e6-48a2-a327-4e9187db3ac8","f5635f3d-4a64-41c8-9f9b-b7198eaa6976","44932e7d-5c5e-44d2-a8d2-c610539b042f","4a0df799-ce20-4b6d-87d2-733545b574c2","8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84","dc9da1b2-f2f3-43a1-b210-579cd5d8862f","4a938dae-8866-44ae-8fcb-e58a41ee353e"] as const;
export const POS118_CHOICE_INGREDIENTS=["e14a2fee-37ca-465f-82c7-686ec7b362c6","f17d5446-abdf-4ad2-a64e-c02c4df7acc2","59072ed3-c403-4dc2-918c-c9731633945e","350d37d3-f17b-452d-965a-d6503901bcec","544ada52-15fb-492d-8ff2-2bd74fda6443","a9611df7-dd38-45e0-a763-9ee9d1ab328b","2bb05d57-628a-4bb7-9e9e-69872dcef69a"] as const;
export const FIRST_GROUP="POS118_NOODLE_FIRST";
export const EXTRA_GROUP="POS118_NOODLE_EXTRA";
export const isPos118ChoiceIngredient=(id:string)=>POS118_CHOICE_INGREDIENTS.some(value=>value===id);
export const isPos118ChoiceProduct=(id:string)=>POS118_CHOICE_PRODUCTS.some(value=>value===id);
export function isPos118ChoiceScope(scope:Partial<Record<keyof typeof POS118_CHOICE_SCOPE,unknown>>){
 return Object.entries(POS118_CHOICE_SCOPE).every(([key,value])=>scope[key as keyof typeof POS118_CHOICE_SCOPE]===value);
}
// The POS-118 pilot has one verified active print-capable zone. The display
// may be disabled independently of its existing routing/print ticket ledger.
export const POS118_FOOD_PRINT_ZONE_ID="4b39532e-d984-49e0-b569-0e86f90d4152";
export function isPos118FoodPrintZone(tenantId:unknown,branchId:unknown,zoneId:unknown){
 return tenantId===POS118_CHOICE_SCOPE.tenant_id&&branchId===POS118_CHOICE_SCOPE.branch_id&&zoneId===POS118_FOOD_PRINT_ZONE_ID;
}

type NoodlePortion={name:string;quantity:number};
function readNoodlePortions(notes:string,ingredients:readonly {name:string}[]):NoodlePortion[]|null{
 const portions:NoodlePortion[]=[];
 for(const part of notes.split(",").map(value=>value.trim()).filter(Boolean)){
  const match=/^(.*?)\s*(?:[xX×]\s*(\d+))?$/u.exec(part);
  const name=ingredients.find(i=>i.name.trim()===match?.[1]?.trim())?.name.trim();
  const quantity=Number(match?.[2]??1);
  if(!name||!Number.isSafeInteger(quantity)||quantity<1||quantity>24||portions.some(p=>p.name===name))return null;
  portions.push({name,quantity});
 }
 return portions.reduce((sum,p)=>sum+p.quantity,0)<=24?portions:null;
}
export function pos118NoodlePortions(notes:string,ingredients:readonly {name:string}[]){
 const rows=readNoodlePortions(notes,ingredients);
 return rows===null?null:{total:rows.reduce((sum,p)=>sum+p.quantity,0),quantities:new Map(rows.map(p=>[p.name,p.quantity]))};
}
// Keep selection order: the first portion is included in the menu price.
// Each +/- affects only its own noodle, never the quantity of the dish.
export function adjustPos118NoodlePortion(notes:string,ingredients:readonly {name:string}[],name:string,delta:-1|1):string{
 const rows=readNoodlePortions(notes,ingredients);
 const canonical=ingredients.find(i=>i.name.trim()===name.trim())?.name.trim();
 if(!rows||!canonical||(delta!==1&&delta!==-1))return notes;
 const index=rows.findIndex(p=>p.name===canonical);
 if(delta===1&&rows.reduce((sum,p)=>sum+p.quantity,0)>=24)return notes;
 if(index<0){if(delta===1)rows.push({name:canonical,quantity:1});}
 else{
  const quantity=rows[index].quantity+delta;
  if(quantity===0)rows.splice(index,1);
  else rows[index]={name:canonical,quantity};
 }
 return rows.map(p=>p.quantity===1?p.name:`${p.name} x${p.quantity}`).join(", ");
}
export type ChoiceIngredient={id:string;name:string;quantity:number};
export type ChoiceOption={id:string;group_id:string;name:string;price_delta:number;ingredients:{ingredient_id:string;quantity_delta_per_item:number}[]};
export type ChoiceGroup={id:string;name:string;selection_type:"single"|"multiple";is_required:boolean;min_select:number;max_select:number;product_id:string};
const error=(code:string):never=>{throw new Error(code);};
const satang=(value:unknown)=>{const n=Number(value);if(value==null||!Number.isFinite(n)||n<0||Math.abs(n*100-Math.round(n*100))>0.000001)error("invalid_pos118_choice_price");return Math.round(n*100);};
export function selectExistingPos118Choices(args:{productId:string;regular:number;special:number|null;claimed:number|null|undefined;optionNotes:string;ingredients:ChoiceIngredient[];groups:ChoiceGroup[];options:ChoiceOption[]}){
 const {groups,ingredients,options}=args;
 if(!isPos118ChoiceProduct(args.productId)||ingredients.length!==7||new Set(ingredients.map(i=>i.id)).size!==7||ingredients.some(i=>!POS118_CHOICE_INGREDIENTS.some(id=>id===i.id)||i.quantity!==1||!i.name.trim())||new Set(ingredients.map(i=>i.name.trim())).size!==7)error("pos118_recipe_changed");
 const first=groups.find(g=>g.name===FIRST_GROUP),extra=groups.find(g=>g.name===EXTRA_GROUP);
 if(groups.length!==2||groups.some(g=>g.product_id!==args.productId)||!first||!extra||first.selection_type!=="single"||!first.is_required||first.min_select!==1||first.max_select!==1||extra.selection_type!=="multiple"||extra.is_required||extra.min_select!==0||extra.max_select!==7)error("pos118_choice_configuration_missing");
 const picked=args.optionNotes.split(",").map(x=>x.trim()).filter(Boolean).map(part=>{
  const match=/^(.*?)\s*(?:[xX×]\s*(\d+))?$/u.exec(part);
  const name=match?.[1]?.trim()??"",qty=Number(match?.[2]??1);
  const ingredient=ingredients.find(i=>i.name.trim()===name);
  if(!ingredient||!Number.isSafeInteger(qty)||qty<1||qty>24)error("pos118_invalid_noodle_selection");
  return {ingredient:ingredient!,qty};
 });
 if(!picked.length||new Set(picked.map(p=>p.ingredient.id)).size!==picked.length||picked.reduce((n,p)=>n+p.qty,0)>24)error("pos118_invalid_noodle_selection");
 const primary=picked[0].ingredient.id;
 const option=(group:string,name:string)=>{const rows=options.filter(o=>o.group_id===group&&o.name===name);if(rows.length!==1)error("pos118_extra_price_not_configured");return rows[0];};
 const firstOption=option(first!.id,"POS118_FIRST:"+primary);
 if(satang(firstOption.price_delta)!==0||firstOption.ingredients.length!==6||new Set(firstOption.ingredients.map(i=>i.ingredient_id)).size!==6||firstOption.ingredients.some(i=>i.ingredient_id===primary||!ingredients.some(x=>x.id===i.ingredient_id)||Number(i.quantity_delta_per_item)!==-1))error("pos118_choice_stock_mismatch");
 const selected=[firstOption.id];let extraSatang=0;
 for(const p of picked){const count=p.qty-(p.ingredient.id===primary?1:0);if(!count)continue;
  const opt=option(extra!.id,"POS118_EXTRA:"+p.ingredient.id+":"+count);
  if(opt.ingredients.length!==1||opt.ingredients[0].ingredient_id!==p.ingredient.id||Number(opt.ingredients[0].quantity_delta_per_item)!==count)error("pos118_choice_stock_mismatch");
  selected.push(opt.id);extraSatang+=satang(opt.price_delta);
 }
 const claimed=satang(args.claimed),regular=satang(args.regular),special=args.special===null?null:satang(args.special);
 const price_kind: "regular" | "special"=claimed===regular+extraSatang?"regular":special!==null&&claimed===special+extraSatang?"special":error("pos118_choice_price_mismatch");
 return {price_kind,modifier_option_ids:selected,unit_price:claimed/100,extra_price:extraSatang/100};
}

// A mixed cart must preserve a canonical snapshot for plain items too.
export function selectPlainPos118Choice(args:{regular:number;special:number|null;claimed:number|null|undefined;groupCount:number}){
 if(args.groupCount!==0)error("pos118_other_choice_requires_native");
 const regular=satang(args.regular),claimed=satang(args.claimed??args.regular);
 const special=args.special===null?null:satang(args.special);
 const price_kind:"regular"|"special"=claimed===regular?"regular":claimed===special?"special":error("pos118_choice_price_mismatch");
 return {price_kind,modifier_option_ids:[] as string[]};
}

type DisplayChoiceGroup={name:string;options:{name:string;price_delta:number}[]};
export function configuredPos118ChoiceExtra(optionNotes:string,ingredients:{ingredient_id:string;name:string}[],groups:DisplayChoiceGroup[]):number|null{
 const first=groups.find(g=>g.name===FIRST_GROUP),extra=groups.find(g=>g.name===EXTRA_GROUP);
 if(!first||!extra)return null;
 const parts=optionNotes.split(",").map(s=>s.trim()).filter(Boolean);
 if(!parts.length)return null;
 let sum=0,total=0;const seen=new Set<string>();
 for(const [index,part] of parts.entries()){
  const match=/^(.*?)\s*(?:[xX×]\s*(\d+))?$/u.exec(part);
  const ingredient=ingredients.find(i=>i.name.trim()===match?.[1]?.trim());
  const quantity=Number(match?.[2]??1);
  if(!ingredient||!Number.isSafeInteger(quantity)||quantity<1||quantity>24||seen.has(ingredient.ingredient_id))return null;
  seen.add(ingredient.ingredient_id);total+=quantity;
  if(index===0&&!first.options.some(o=>o.name==="POS118_FIRST:"+ingredient.ingredient_id&&Number(o.price_delta)===0))return null;
  const count=quantity-(index===0?1:0);
  if(count>0){
   const matches=extra.options.filter(o=>o.name==="POS118_EXTRA:"+ingredient.ingredient_id+":"+count);
   if(matches.length!==1)return null;
   const price=Number(matches[0].price_delta);
   if(!Number.isFinite(price)||price<0)return null;
   sum+=Math.round(price*100);
  }
 }
 return total>24?null:sum/100;
}
