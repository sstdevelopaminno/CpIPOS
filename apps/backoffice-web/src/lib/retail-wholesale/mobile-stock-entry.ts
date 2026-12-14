export function consumeStockEntry(storage:Pick<Storage,"getItem"|"removeItem">,fallback:string,now:number) {
  const entry = Number(storage.getItem("cpipos-stock-entry"));
  storage.removeItem("cpipos-stock-entry");
  return entry>0 && now>=entry && now-entry<900000 && !fallback.includes("kitchen")
    ? "/mobile/stock" : null;
}
