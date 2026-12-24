export type Pos118MenuOrder = { categories: string[]; products: Record<string, string[]> };
type Product = { id: string; category: string; name?: string };
export const POS118_MENU_ORDER_KEY = "pos118_qr_menu_order_v1";
export const EMPTY_POS118_MENU_ORDER: Pos118MenuOrder = { categories: [], products: {} };

const strings = (value: unknown, max: number) => Array.isArray(value)
  ? [...new Set(value.slice(0, max).filter((v): v is string => typeof v === "string" && v.length <= 160))] : [];
export function filterPos118MenuOrder(value: unknown, available: Product[]): Pos118MenuOrder {
  const input = value && typeof value === "object" ? value as Partial<Pos118MenuOrder> : {};
  const categories = new Set(available.map(p => p.category));
  const ids = new Map(available.map(p => [p.id, p.category]));
  const products: Record<string,string[]> = Object.create(null);
  for (const category of ["all", ...categories]) {
    const order = strings(input.products && Object.hasOwn(input.products, category) ? input.products[category] : null, 1000)
      .filter(id => ids.has(id) && (category === "all" || ids.get(id) === category));
    if (order.length) products[category] = order;
  }
  return { categories: strings(input.categories, 100).filter(c => categories.has(c)), products };
}
export function applyPos118CategoryOrder(categories: string[], saved: string[]) {
  const allowed = new Set(categories);
  return [...new Set([...saved.filter(c => allowed.has(c)), ...categories])];
}
export function applyPos118ProductOrder<T extends { id: string; name: string }>(products: T[], order: string[]) {
  if (!order.length) return products;
  const index = new Map(order.map((id,i) => [id,i]));
  return [...products].sort((a,b) => (index.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (index.get(b.id) ?? Number.MAX_SAFE_INTEGER)
    || a.name.localeCompare(b.name, "th"));
}
export function makePos118MenuOrderSnapshot(categories: string[], branchName: string, storage: unknown): Pos118MenuOrder {
  const products: Record<string,string[]> = Object.create(null);
  const value = storage && typeof storage === "object" ? storage as Record<string,unknown> : {};
  for (const category of ["all", ...categories.filter(Boolean)]) {
    const order = strings(value[branchName + ":" + category], 1000);
    if (order.length) products[category] = order;
  }
  return { categories: strings(categories, 100).filter(Boolean), products };
}
