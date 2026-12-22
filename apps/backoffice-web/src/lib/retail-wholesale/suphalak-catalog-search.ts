// Product-management search only. No cashier or write-path behavior.
const SUPHALAK_TENANT = "5abc8248-7218-43fa-8e93-a3c64b74b81e";
const SUPHALAK_BRANCHES = new Set([
  "deb0edfd-28eb-4e4f-ac2b-b31521818f71",
  "a0972f6d-204e-448d-afc1-535b3fdadf1c"
]);

export function isSuphalakCatalogSearchScope(tenantId: string | null | undefined, branchId: string | null | undefined): boolean {
  return tenantId === SUPHALAK_TENANT && !!branchId && SUPHALAK_BRANCHES.has(branchId);
}

type Searchable = { id: string; name: string; sku: string | null; category?: string | null };
type SearchEntry = { name: string; compactName: string; category: string; sku: string };
type SearchIndex = ReadonlyMap<string, SearchEntry>;

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50))
    .trim();
}

// Preserve meaningful SKU punctuation and leading zeroes. Only numeric scans
// may contain interspersed whitespace.
function skuKey(value: string): string {
  const key = normalize(value);
  return /^[\d\s]+$/.test(key) ? key.replace(/\s/g, "") : key;
}

function nameKey(value: string): string {
  return normalize(value)
    .replace(/(\d)\s*[x×*]\s*(?=\d)/g, "$1x")
    .replace(/[^\p{L}\p{M}\p{N}.]+/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ").trim();
}

// Keep a separator between adjacent numeric tokens (e.g. "1 23" != "12 3").
const compact = (value: string) => value.replace(/(?<!\d) |\s(?!\d)/g, "");

export function buildSuphalakCatalogSearchIndex(products: readonly Searchable[]): SearchIndex {
  return new Map(products.map(product => {
    const name = nameKey(product.name);
    return [product.id, { name, compactName: compact(name), category: nameKey(product.category ?? ""), sku: skuKey(product.sku ?? "") }];
  }));
}

// A size of 500 must not match 1500 or 5000. Barcodes intentionally allow
// partial matches, but their full, exact value always takes precedence.
function containsTerm(haystack: string, term: string): boolean {
  let offset = 0;
  while (offset <= haystack.length) {
    const at = haystack.indexOf(term, offset);
    if (at < 0) return false;
    const before = haystack[at - 1] ?? "";
    const after = haystack[at + term.length] ?? "";
    if ((!/^\d/.test(term) || !/[\d.]/.test(before)) &&
        (!/\d$/.test(term) || !/[\d.]/.test(after))) return true;
    offset = at + 1;
  }
  return false;
}

function nameContains(entry: SearchEntry, term: string): boolean {
  return containsTerm(entry.name, term) || containsTerm(entry.compactName, compact(term));
}

export function searchSuphalakCatalog<T extends Searchable>(
  eligibleProducts: readonly T[], index: SearchIndex, query: string
): { exact: T | null; items: T[] } {
  if (!query.trim()) return { exact: null, items: [...eligibleProducts] };
  if (query.length > 160) return { exact: null, items: [] };
  const sku = skuKey(query);
  const name = nameKey(query);
  // Accept a size typed directly after a word, but do not split dimensions (7x11).
  const terms = [...new Set(name.replace(/(?<=[\p{L}\p{M}])(?=\d)(?<!\dx)/gu, " ").split(" ").filter(Boolean))];
  if (!sku || !terms.length || terms.length > 16) return { exact: null, items: [] };
  const exact = eligibleProducts.filter(product => index.get(product.id)?.sku === sku);
  if (exact.length) return { exact: exact.length === 1 ? exact[0] : null, items: exact };

  const ranked: { product: T; score: number; order: number }[] = [];
  eligibleProducts.forEach((product, order) => {
    const entry = index.get(product.id);
    if (!entry) return;
    const allInName = terms.every(term => nameContains(entry, term));
    let score = 0;
    if (entry.name === name || entry.compactName === compact(name)) score = 600;
    else if (allInName && entry.name.startsWith(name) && containsTerm(entry.name, name)) score = 500;
    else if (allInName && containsTerm(entry.name, name)) score = 400;
    else if (allInName) score = 300;
    else if (terms.every(term => nameContains(entry, term) || containsTerm(entry.category, term))) score = 200;
    else if (entry.sku && entry.sku.includes(sku)) score = entry.sku.startsWith(sku) ? 180 : 150;
    if (score) ranked.push({ product, score, order });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return { exact: null, items: ranked.map(row => row.product) };
}
