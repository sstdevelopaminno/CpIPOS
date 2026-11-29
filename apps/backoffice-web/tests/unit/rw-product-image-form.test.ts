import {describe,it,expect} from "vitest";
import {productImageFormData,optimizeProductImage} from "../../src/lib/pos/product-image-optimizer";
import {mergeCategoryNames,normalizeCategoryName} from "../../src/lib/pos/category-normalization";
import {readFileSync} from "node:fs";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("RW product form and existing image protocol",()=>{
 it("uses normalized categories without duplicates",()=>{
  expect(normalizeCategoryName("  เครื่อง   ดื่ม ")).toBe("เครื่อง ดื่ม");
  expect(mergeCategoryNames(["Food"," food ","เครื่องดื่ม"])).toHaveLength(2);
 });
 it("sends optimized display and thumbnail with the existing multipart keys",()=>{
  const form=productImageFormData("branch",{display:new Blob(["display"],{type:"image/webp"}),thumbnail:new Blob(["thumb"],{type:"image/jpeg"}),displayWidth:1200,displayHeight:1200,thumbnailWidth:400,thumbnailHeight:400,displayFormat:"webp",thumbnailFormat:"jpeg"});
  expect(form.get("branch_id")).toBe("branch");
  expect(form.get("display_width")).toBe("1200");
  expect(form.get("thumbnail_height")).toBe("400");
  expect((form.get("display") as File).name).toBe("display.webp");
  expect((form.get("thumbnail") as File).name).toBe("thumbnail.jpg");
 });
 it("rejects invalid media types and oversized source before decoding",async()=>{
  await expect(optimizeProductImage({type:"image/svg+xml",size:10} as File)).rejects.toThrow();
  await expect(optimizeProductImage({type:"image/png",size:21*1024*1024} as File)).rejects.toThrow();
 });
 it("shares optimization and preserves catalogue gating and retry ordering",()=>{
  const ui=read("components/pos-preview/rw-product-popup.tsx");
  expect(ui).not.toContain("ฟอร์มพร้อมให้ตรวจสอบ");
  expect(ui).toContain("<select");
  expect(ui).toContain('action:"create_category",branch_id:branchId');
  expect(ui).toContain("j.data?.persisted!==true");
  expect(ui).toContain("setSavedId(id)");
  expect(ui.indexOf("setSavedId(id)")).toBeLessThan(ui.indexOf("if(image)await uploadImage(id,image)"));
  expect(ui).toContain("if(!id)");
  expect(ui).toContain("!enabled||disabled");
  expect(read("components/pos-preview/product-media-manager.tsx")).toContain('import { optimizeProductImage, productImageFormData }');
 });
});
