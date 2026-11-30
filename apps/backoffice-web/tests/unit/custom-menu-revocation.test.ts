import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {isCustomPosMenuVisible,POS_MENU_CATALOG} from "../../src/lib/pos-menu-policy";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("CUSTOM IT menu revocation",()=>{
 it("hides every explicitly denied CUSTOM menu and cascades parent denial, except core shift",()=>{
 for(const item of POS_MENU_CATALOG){
 const grants=Object.fromEntries(POS_MENU_CATALOG.map(x=>[x.key,true]));
 grants[item.key]=false;
 expect(isCustomPosMenuVisible(item.key,grants,true),item.key).toBe(item.key==="main.shift");
 for(const child of POS_MENU_CATALOG.filter(x=>x.parent===item.key))expect(isCustomPosMenuVisible(child.key,grants,true),child.key).toBe(false);
 }
 });
 it("keeps missing CUSTOM grants hidden and CRM controls isolated",()=>{
 expect(isCustomPosMenuVisible("settings.taxes",{"main.settings":true,"settings.crm_taxes":true},true)).toBe(false);
 expect(isCustomPosMenuVisible("settings.taxes",{"main.settings":true,"settings.taxes":true,"settings.crm_taxes":false},true)).toBe(true);
 expect(isCustomPosMenuVisible("settings.taxes",{},false)).toBe(true);
 });
 it("loads fresh sidebar state and rejects incomplete snapshots on all three navigation surfaces",()=>{
 for(const p of ["pos-shell-sidebar","pos-more-workspace","pos-settings-workspace"]){
 const s=read("components/pos-preview/"+p+".tsx");expect(s).toContain('/api/pos/features?refresh=1');expect(s).toContain('typeof body.data.is_custom !== "boolean"');expect(s).toContain("setPolicyReady(false)");
 }
 expect(read("app/api/pos/features/route.ts")).toContain("isCustom: customMenuIdentity");
 });
 it("revokes active settings panels and popups and passes live policy to QR cards",()=>{
 const s=read("components/pos-preview/pos-settings-workspace.tsx");
 expect(s).toContain('view === "store" && viewAllowed(view)');
 expect(s).toContain('view === "users" && viewAllowed(view)');
 expect(s).toContain('menuVisible("settings.store")');
 expect(s).toContain('languagePopupOpen && menuVisible("settings.language")');
 expect(s).toContain("menuPolicy={menuPolicy} isCustom={isCustom}");
 });
 it("enforces IT policy on dedicated POS management endpoints without gating shared runtime reads",()=>{
 const mapping={store:"store",branches:"branches",devices:"devices","payment-accounts":"payments",tax:"taxes",notifications:"notifications","inet-nops":"inet_nops","activity-audit":"activity",language:"language","recycling-document-time":"store"};
 for(const [route,key] of Object.entries(mapping)){
 const s=read("app/api/pos/settings/"+route+"/route.ts");
 expect(s,route).toContain("isPosManagementMenuAllowed");expect(s,route).toContain('"settings.'+key+'"');expect(s,route).toContain('"pos_menu_disabled"');
 }
 expect(read("app/api/pos/users/route.ts")).toContain('isPosManagementMenuAllowed(auth.tenantId, "settings.users")');
 expect(read("lib/server/pos-menu-policy-service.ts")).toContain("if (!await isTenantCustomPosPackage(tenantId)) return true");
 });
});
