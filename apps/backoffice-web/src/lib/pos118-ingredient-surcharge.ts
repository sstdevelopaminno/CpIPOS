/** Pure POS-118 surcharge calculation. First selected portion is included in the base menu price.
 * Input is ordered by selection, not by catalog display order. Prices are integer satang,
 * not inventory cost. Invalid or unavailable configured pricing fails closed. */
export type Pos118IngredientSelection = { quantity: number; priceSatang: number | null };
export function calculatePos118IngredientSurcharge(items: readonly Pos118IngredientSelection[]): number | null {
  let free = 1;
  let total = 0;
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) return null;
    const included = Math.min(free, item.quantity);
    free -= included;
    const extra = item.quantity - included;
    if (!extra) continue;
    if (item.priceSatang === null || !Number.isSafeInteger(item.priceSatang) || item.priceSatang < 0) return null;
    total += item.priceSatang * extra;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

export type Pos118PricedIngredient = { name: string; priceSatang: number | null };
export type Pos118NamedSelection = Pos118IngredientSelection & { name: string };
export function parsePos118IngredientSelection(notes: string, ingredients: readonly Pos118PricedIngredient[]): Pos118NamedSelection[] | null {
  if (!notes.trim()) return [];
  const result: Pos118NamedSelection[] = [];
  const seen = new Set<string>();
  for(const part of notes.split(",").map(x=>x.trim()).filter(Boolean)){
    const match=part.match(/^(.*?)\s+(?:x|X|×)\s*(\d+)$/u);
    const name=(match?.[1]??part).trim(), quantity=Number(match?.[2]??1);
    const matches=ingredients.filter(x=>x.name.trim().toLowerCase()===name.toLowerCase());
    if(matches.length!==1 || seen.has(name.toLowerCase()) || !Number.isSafeInteger(quantity) || quantity<1 || quantity>99) return null;
    seen.add(name.toLowerCase());
    result.push({name:matches[0].name,quantity,priceSatang:matches[0].priceSatang});
  }
  return result;
}
export function formatPos118IngredientSelection(items: readonly Pos118NamedSelection[]): string {
  return items.map(item=>item.quantity>1?`${item.name} x${item.quantity}`:item.name).join(", ");
}

/** Change one option independently, preserving selection order and the included first portion. */
export function adjustPos118IngredientSelection(items: readonly Pos118NamedSelection[], ingredient: Pos118PricedIngredient, delta: number): Pos118NamedSelection[] {
  if (delta !== 1 && delta !== -1) return [...items];
  const index=items.findIndex(item=>item.name===ingredient.name);
  if(index<0) return delta>0?[...items,{...ingredient,quantity:1}]:[...items];
  const count=Math.min(99,items[index].quantity+delta);
  if(count===0)return items.filter((_,i)=>i!==index);
  return items.map((item,i)=>i===index?{...ingredient,quantity:count}:item);
}
