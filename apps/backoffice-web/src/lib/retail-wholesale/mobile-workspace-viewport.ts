// Presentation policy only. Server-side POS session, menu, feature, branch and role gates remain authoritative.
const branchId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = Pick<URLSearchParams,"getAll">;
export function isMobileStockWorkspace(path:string|null, search:Search|null):boolean {
 if(!search)return false;
 const branches=search.getAll("branch_id");
 if(branches.length!==1||!branchId.test(branches[0]))return false;
 const views=search.getAll("view");
 return (path==="/preview/pos/stock/count"&&views.length===0)||
  (path==="/preview/pos/stock"&&views.length===1&&views[0]==="mobile-count");
}

export function shouldBlockPosViewport(path:string|null,search:Search|null,viewport:{hasSize:boolean;supported:boolean}):boolean {
 return viewport.hasSize&&!viewport.supported&&!isMobileStockWorkspace(path,search);
}
