export function consumeStockEntry(storage:Pick<Storage,"getItem"|"removeItem">,fallback:string,now:number) {
  const entry = Number(storage.getItem("cpipos-stock-entry"));
  const branch = storage.getItem("cpipos-stock-branch");
  storage.removeItem("cpipos-stock-entry");
  storage.removeItem("cpipos-stock-branch");
  return entry>0 && now>=entry && now-entry<900000 && !fallback.includes("kitchen")
    ? "/mobile/stock"+(branch&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(branch)?"?branch_id="+encodeURIComponent(branch):"") : null;
}
