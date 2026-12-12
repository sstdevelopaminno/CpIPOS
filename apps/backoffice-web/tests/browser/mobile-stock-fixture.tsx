import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {PosViewportGuard} from "@/components/pos-preview/pos-viewport-guard";
import {PosShellFrame} from "@/components/pos-preview/pos-shell-frame";
import {RwBranchStockAdjustment} from "@/components/pos-preview/rw-branch-stock-adjustment";
import {isMobileStockWorkspace} from "@/lib/retail-wholesale/mobile-workspace-viewport";
import {navigate,usePathname,useSearchParams} from "./mobile-stock-navigation-stub";
import "@/app/globals.css";

const tenantId="00000000-0000-4000-8000-000000000001", branchId="00000000-0000-4000-8000-000000000011", actorId="00000000-0000-4000-8000-000000000031";
const productId="00000000-0000-4000-8000-000000000021";
function Fixture(){
 const path=usePathname(),q=useSearchParams(),mobile=isMobileStockWorkspace(path,q);
 const [balance,setBalance]=useState(100);
 useEffect(()=>{
  const read=()=>{setBalance(Number(sessionStorage.getItem("fixture:balance")??100));};
  read();window.addEventListener("fixture:refresh",read);return()=>window.removeEventListener("fixture:refresh",read);
 },[]);
 const actor=q.get("actor")==="other"?"00000000-0000-4000-8000-000000000032":actorId;
 return <main className="pos-app-root flex h-screen w-screen overflow-hidden bg-slate-50">
  <PosViewportGuard lang="en"/>
  <PosShellFrame lang="en" settingsLabel="Settings" sessionRole="owner">
   {mobile?<main className="mx-auto min-h-0 w-full max-w-lg space-y-4 overflow-y-auto p-4">
    <h1>Mobile stock count</h1>
    <button className="hidden min-h-11 min-[768px]:landscape:inline-flex" onClick={()=>navigate("/preview/pos/stock")}>Open inventory (landscape)</button>
    <RwBranchStockAdjustment key={actor} th={false} branchId={branchId} products={[{id:productId,name:"Fixture product",sku:"12345678",is_active:true,stock_on_hand_units:balance,rw_cost:10}]} enabled mobile mobileScope={{tenantId,actorId:actor}}/>
   </main>:<main><h1>Landscape POS workspace</h1><button onClick={()=>navigate("/preview/pos/stock?view=mobile-count&branch_id="+branchId)}>Mobile count</button></main>}
  </PosShellFrame>
 </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
