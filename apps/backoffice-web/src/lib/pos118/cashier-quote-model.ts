/** A quote is read-only, not an order, payment or stock authorization. */
export type Choice = { ingredient_id: string; name: string; price_satang: number | null };
export type Pick = { ingredient_id: string; quantity: number };
export type Context = { product_id: string; order_type: "dine_in" | "takeaway"; price_kind: "regular" | "special" };
export type Catalog = Context & { selection_mode: "none" | "optional" | "required" | null; policy_revision: number; base_satang: number | null; choices: Choice[] };
export type QuoteRequest = Context & { quantity: number; policy_revision: number; expected_unit_satang: number; choices: Pick[] };
export type Quote = Context & { quantity: number; policy_revision: number; base_satang: number; extra_satang: number; unit_satang: number; line_total_satang: number; choices: (Choice & Pick & {billable_quantity: number})[]; stock_requirements: {ingredient_id: string; required_quantity: number}[] };
const MAX_MONEY = 999_999_999_999;
function record(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("invalid_quote");
  return x as Record<string, unknown>;
}
function exact(x: Record<string, unknown>, keys: string[]) {
  if (Object.keys(x).length !== keys.length || keys.some(k => !Object.prototype.hasOwnProperty.call(x, k))) throw new Error("invalid_quote_keys");
}
function integer(x: unknown, min: number, max: number): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < min || x > max) throw new Error("invalid_quote_number");
  return x;
}
function uuid(x: unknown): string {
  if (typeof x !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)) throw new Error("invalid_quote_id");
  return x.toLowerCase();
}
export function parseContext(value: unknown): Context {
  const x = record(value);
  if (x.order_type !== "dine_in" && x.order_type !== "takeaway") throw new Error("invalid_order_type");
  if (x.price_kind !== "regular" && x.price_kind !== "special") throw new Error("invalid_price_kind");
  return {product_id: uuid(x.product_id), order_type: x.order_type, price_kind: x.price_kind};
}
function sameContext(x: unknown, expected: Context): Context {
  const c = parseContext(x);
  if (c.product_id !== expected.product_id || c.order_type !== expected.order_type || c.price_kind !== expected.price_kind) throw new Error("quote_context_mismatch");
  return c;
}
function array(x: unknown, max: number): unknown[] {
  if (!Array.isArray(x) || x.length > max) throw new Error("invalid_quote_array");
  return x;
}
function unique<T extends {ingredient_id: string}>(xs: T[]): T[] {
  if (new Set(xs.map(x => x.ingredient_id)).size !== xs.length) throw new Error("duplicate_ingredient");
  return xs;
}
function choice(x: Record<string, unknown>): Choice {
  if (typeof x.name !== "string" || !x.name.trim() || x.name.length > 500 ||
      /^(stock:|__archived__:)/i.test(x.name.trim())) throw new Error("invalid_choice_name");
  return {ingredient_id: uuid(x.ingredient_id), name: x.name, price_satang: x.price_satang === null ? null : integer(x.price_satang, 0, 9_999_999)};
}
export function parseCatalog(value: unknown, expected: Context): Catalog {
  const x = record(value), c = sameContext(x, expected);
  exact(x, ["product_id","order_type","price_kind","selection_mode","policy_revision","base_satang","choices"]);
  const mode = x.selection_mode;
  if (mode !== null && mode !== "none" && mode !== "optional" && mode !== "required") throw new Error("invalid_selection_mode");
  const rev = integer(x.policy_revision, 0, Number.MAX_SAFE_INTEGER);
  const choices = unique(array(x.choices, 100).map(v => { const a=record(v); exact(a,["ingredient_id","name","price_satang"]); return choice(a); }));
  if (mode === null) {
    if (rev !== 0 || x.base_satang !== null || choices.length) throw new Error("invalid_unconfigured_catalog");
    return {...c,selection_mode:null,policy_revision:0,base_satang:null,choices};
  }
  if (rev < 1 || (mode === "none" && choices.length) || (mode === "required" && !choices.length)) throw new Error("invalid_catalog_mode");
  return {...c,selection_mode:mode,policy_revision:rev,base_satang:integer(x.base_satang,0,MAX_MONEY),choices};
}
export function parseQuoteRequest(value: unknown): QuoteRequest {
  const x = record(value), c = parseContext(x);
  exact(x,["product_id","order_type","price_kind","quantity","policy_revision","expected_unit_satang","choices"]);
  const choices = unique(array(x.choices,100).map(v => {
    const a=record(v); exact(a,["ingredient_id","quantity"]);
    return {ingredient_id:uuid(a.ingredient_id),quantity:integer(a.quantity,1,99)};
  }));
  return {...c,quantity:integer(x.quantity,1,999),policy_revision:integer(x.policy_revision,1,Number.MAX_SAFE_INTEGER),
    expected_unit_satang:integer(x.expected_unit_satang,0,MAX_MONEY),choices};
}
export function buildQuoteRequest(c: Catalog, quantity: number, picks: Pick[]): QuoteRequest | null {
  if (c.selection_mode === null || c.base_satang === null ||
      (c.selection_mode === "required" && !picks.length) || (c.selection_mode === "none" && picks.length)) return null;
  try {
    let unit=c.base_satang, free=1;
    for(const p of picks) {
      const a=c.choices.find(x=>x.ingredient_id===p.ingredient_id);
      if (!a) return null;
      const n=integer(p.quantity,1,99), included=Math.min(n,free); free-=included;
      if(n>included) { if(a.price_satang===null) return null; unit+=(n-included)*a.price_satang; }
    }
    if (unit*quantity>MAX_MONEY) return null;
    return parseQuoteRequest({product_id:c.product_id,order_type:c.order_type,price_kind:c.price_kind,quantity,policy_revision:c.policy_revision,expected_unit_satang:unit,choices:picks});
  } catch { return null; }
}
export function parseQuote(value: unknown, expected: QuoteRequest): Quote {
  const x=record(value), c=sameContext(x, expected);
  exact(x,["product_id","order_type","price_kind","quantity","policy_revision","base_satang","extra_satang","unit_satang","line_total_satang","choices","stock_requirements"]);
  const quantity=integer(x.quantity,1,999), rev=integer(x.policy_revision,1,Number.MAX_SAFE_INTEGER);
  const base=integer(x.base_satang,0,MAX_MONEY), extra=integer(x.extra_satang,0,MAX_MONEY), unit=integer(x.unit_satang,0,MAX_MONEY), total=integer(x.line_total_satang,0,MAX_MONEY);
  if(quantity!==expected.quantity || rev!==expected.policy_revision || unit!==expected.expected_unit_satang || base+extra!==unit || unit*quantity!==total) throw new Error("quote_amount_mismatch");
  let free=1, calculated=0;
  const choices=unique(array(x.choices,100).map((v,i)=>{
    const a=record(v); exact(a,["ingredient_id","name","price_satang","quantity","billable_quantity"]);
    const option=choice(a), n=integer(a.quantity,1,99), included=Math.min(n,free); free-=included;
    const billable=integer(a.billable_quantity,0,99);
    if (option.ingredient_id!==expected.choices[i]?.ingredient_id || n!==expected.choices[i]?.quantity ||
        billable!==n-included || (billable>0 && option.price_satang===null)) throw new Error("quote_choice_mismatch");
    calculated+=billable*(option.price_satang??0);
    return {...option,quantity:n,billable_quantity:billable};
  }));
  if(choices.length!==expected.choices.length || calculated!==extra) throw new Error("quote_surcharge_mismatch");
  const stock_requirements=unique(array(x.stock_requirements,1000).map(v=>{
    const a=record(v); exact(a,["ingredient_id","required_quantity"]);
    return {ingredient_id:uuid(a.ingredient_id),required_quantity:integer(a.required_quantity,1,Number.MAX_SAFE_INTEGER)};
  }));
  return {...c,quantity,policy_revision:rev,base_satang:base,extra_satang:extra,unit_satang:unit,line_total_satang:total,choices,stock_requirements};
}
