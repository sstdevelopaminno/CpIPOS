import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {parseRwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
import {normalizeProductSku,isValidProductSku} from "@/lib/product-sku";
const base={action:"edit",branchId:"00000000-0000-0000-0000-000000000011",productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-12-10T01:02:03Z",skuMode:"manual",sku:"0000123456789",name:"Fixture",category:"General",storePrice:"10",onlinePrice:"",specialPrice:"",wholesalePrice:"",recommended:false};
const parse=(v:unknown)=>parseRwCatalogCommand(v,()=> "AUTO");
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW edit barcode popup",()=>{
 it("accepts opt-in manual barcode correction without losing leading zeroes",()=>{
  expect(parse({...base,skuEdit:true})).toMatchObject({sku:"0000123456789",skuEdit:true});
  expect(parse(base)).not.toHaveProperty("skuEdit");
  expect(normalizeProductSku(" ０００１２３ ")).toBe("000123");
  expect(isValidProductSku(normalizeProductSku(" https://example.com/ "))).toBe(false);
 });
 it("rejects empty, invalid, auto edit, create opt-in and extra authority or stock fields",()=>{
  for(const patch of [{sku:""},{sku:"a b"},{skuMode:"auto"},{skuEdit:false},{tenantId:base.branchId},{actorId:base.productId},{stockQuantity:4},{action:"create",productId:null,expectedUpdatedAt:null}])expect(()=>parse({...base,skuEdit:true,...patch})).toThrow();
 });
 it("requires explicit edit toggle, clear and camera, restores old value and never submits on scanner Enter",()=>{
  const s=read("components/pos-preview/rw-product-popup.tsx");
  for(const marker of ['checked={skuEdit}','setSkuEdit(false)','if(!e.target.checked)setSku(product.sku??"")','readOnly={!barcodeEditable}','setSku("");skuInput.current?.focus()','<RwMobileBarcodeCamera','normalizeProductSku(raw)','isValidProductSku(value)','product&&skuEdit?{skuEdit:true as const}','if(e.key==="Enter")e.preventDefault()'])expect(s).toContain(marker);
  const route=read("app/api/backoffice/rw-catalog/route.ts");
  for(const marker of ['c.skuEdit?"rw_catalog_edit_barcode_v1"','!await catalogTargetAllowed(a,c.branchId)','RW_BARCODE_HISTORY_REVIEW','strictWrite:true'])expect(route).toContain(marker);
 });
 it("retains permission fallback and releases camera stream",()=>{
  const s=read("components/pos-preview/rw-mobile-barcode-camera.tsx");
  for(const marker of ['getUserMedia','facingMode:{ideal:"environment"}','getTracks().forEach(t=>t.stop())','permission denied','<svg aria-hidden="true"','playsInline'])expect(s).toContain(marker);
 });
});


describe("camera decoder compatibility",()=>{
 it("opens camera independently of native detector and bundles a local fallback",()=>{
  const s=read("components/pos-preview/rw-mobile-barcode-camera.tsx");
  for(const marker of ['import("@/lib/retail-wholesale/barcode-frame-decoder")','if(!navigator.mediaDevices?.getUserMedia)','if(!detector){fallback??=await loadFallback()','codes[0]===prior','getImageData','decodeBarcodeFrame(rgba,canvas.width,canvas.height)'])expect(s).toContain(marker);
  expect(s).not.toContain("if(!Ctor||");
 });
});
