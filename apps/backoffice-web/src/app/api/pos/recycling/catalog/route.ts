import {getRecyclingPriceUnits} from "@/lib/server/recycling-price-unit-registry";
import { fail, ok } from "@/lib/http";
import { appendAuditLog } from "@/lib/audit-log";
import { FeatureGateError } from "@/lib/feature-gate";
import { PosGuardError, requirePosSession } from "@/lib/pos-session-guard";
import { requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import { getRecyclingPriceBasis, isRecyclingPriceUnit, parseRecyclingUnitPrice, isSavedRecyclingPriceUnit } from "@/lib/recycling-price-units";
import { getRecyclingStockBranches, requireRecyclingStockBranch } from "@/lib/server/recycling-stock-branch-scope";

type CatalogPayload = {
  id?: unknown;
  branch_id?: unknown;
  sku?: unknown;
  name?: unknown;
  category?: unknown;
  price_basis?: unknown;
  price_unit?: unknown;
  buy_price?: unknown;
  sell_price?: unknown;
  image_url?: unknown;
  unit_correction?: unknown;
};

export async function POST(request: Request) {
  try {
    const scope = await requirePosSession();
    const { tenant_id: tenantId, role, user_id: actorId } = scope.session;
    if (role !== "owner" && role !== "manager") {
      return fail("recycling_catalog_forbidden", "Only owner and manager may change recycling material prices.", 403);
    }
    if (!await isAuthorizedRecyclingTenant(tenantId)) {
      return fail("recycling_not_authorized", "CUSTOM Recycling mode is not active for this tenant.", 403);
    }
    const body = await request.json().catch(() => null) as CatalogPayload | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("invalid_payload", "Invalid payload.", 422);
    // A catalog create/edit explicitly targets a branch. Never use an
    // untrusted client-supplied branch without rechecking target membership.
    const requestedBranchId = typeof body.branch_id === "string" ? body.branch_id.trim() : "";
    if (!requestedBranchId) return fail("recycling_branch_required", "กรุณาเลือกสาขาก่อนเพิ่มหรือแก้ไขวัสดุ", 422);
    const branches = await getRecyclingStockBranches(scope);
    const selectedBranch = requireRecyclingStockBranch(requestedBranchId, branches, true);
    const branchId = selectedBranch.id;
    await requirePosApiFeature({ tenantId, branchId }, "stock_management");
    const sku = String(body.sku ?? "").trim();
    const name = String(body.name ?? "").trim();
    const category = String(body.category ?? "").trim();
    const priceBasis = body.price_basis === "piece" ? "piece" : body.price_basis === "kg" ? "kg" : null;
    // Old clients omit price_unit and keep canonical baht/kg or baht/piece input.
    const priceUnit = body.price_unit === undefined ? priceBasis : body.price_unit;
    if (!isRecyclingPriceUnit(priceUnit) || getRecyclingPriceBasis(priceUnit) !== priceBasis) {
      return fail("recycling_price_unit_invalid", "Price unit does not match stock price basis.", 422);
    }
    const buyPrice = parseRecyclingUnitPrice(body.buy_price, priceUnit);
    const sellPrice = parseRecyclingUnitPrice(body.sell_price, priceUnit);
    if (!sku || sku.length > 90 || !name || name.length > 200 || !category || category.length > 120 ||
        !priceBasis || buyPrice === null || sellPrice === null) {
      return fail("invalid_material", "Name, category, SKU, price basis and both nonnegative prices are required.", 422);
    }
    const imageUrl = String(body.image_url ?? "").trim();
    if (imageUrl.length > 1000 || (imageUrl && !/^https:\/\/[^\s]+$/i.test(imageUrl))) {
      return fail("invalid_image_url", "Only an HTTPS image URL is allowed.", 422);
    }

    const db = getSupabaseServiceClient();
    const id = typeof body.id === "string" && /^[0-9a-f]{8}-[0-9a-f-]{27,36}$/i.test(body.id)
      ? body.id : null;
    let metadata: Record<string, unknown> = {};
    let previousUnit: string | null = null;
    if (id) {
      const { data: existing, error } = await db.from("products")
        .select("id,sell_unit,metadata").eq("id", id).eq("tenant_id", tenantId)
        .eq("branch_id", branchId).is("deleted_at", null).maybeSingle();
      if (error) return fail("recycling_material_lookup_failed", "Unable to load material.", 500);
      if (!existing) return fail("recycling_material_missing", "Material does not belong to the current branch.", 404);
      metadata = existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
        ? existing.metadata as Record<string, unknown> : {};
      if (metadata.business_mode !== "recycling") {
        return fail("not_recycling_material", "Cannot change an unrelated POS product from Recycling catalog.", 403);
      }
      const previousBasis = metadata.recycling_price_basis === "piece" || existing.sell_unit === "piece" ? "piece" : "kg";
      previousUnit = typeof metadata.recycling_price_unit === "string" ? metadata.recycling_price_unit : previousBasis;
    }
    // Retired units may only remain on their original material.
    if (!id || previousUnit !== priceUnit) {
      const units=await getRecyclingPriceUnits(tenantId,branchId);
      if(!units.some(u=>u.code===priceUnit&&u.active))return fail("recycling_unit_inactive","หน่วยราคานี้ไม่เปิดใช้งานในสาขา",409);
    }
    const patch = {
      sku, name, category,
      price: sellPrice,
      sell_unit: priceBasis,
      stock_deduction_mode: "unit_only" as const,
      metadata: {
        ...metadata,
        business_mode: "recycling",
        recycling_price_basis: priceBasis,
        recycling_price_unit: priceUnit,
        recycling_buy_price: buyPrice,
        image_url: imageUrl || null
      }
    };
    // The RPC locks the same product row as checkout before checking history.
    // Missing RPC must fail closed; never fall back to an unguarded update.
    const correction = body.unit_correction;
    const c = correction && typeof correction==="object" && !Array.isArray(correction) ? correction as Record<string,unknown> : null;
    const qtyPattern=/^\d{1,12}(?:\.\d{1,6})?$/;
    const isQuantity=(v:unknown)=>typeof v==="string" && qtyPattern.test(v);
    if (correction !== undefined && (!id || !c || c.confirmed!==true || c.expected_unit!==previousUnit ||
      !isQuantity(c.expected_quantity) || !isQuantity(c.new_quantity) ||
      !(c.expected_revision===null || typeof c.expected_revision==="string" && Number.isFinite(Date.parse(c.expected_revision))) ||
      typeof c.reason!=="string" || c.reason.trim().length<10 || c.reason.trim().length>500 ||
      (priceBasis==="piece" && !Number.isInteger(Number(c.new_quantity))))) {
      return fail("recycling_unit_correction_invalid","กรุณาตรวจนับจำนวนสต๊อกใหม่ ยืนยันและระบุเหตุผล หรือรีเฟรชหากข้อมูลเดิมเปลี่ยนแล้ว",422);
    }
    const { data, error } = id && c
      ? await db.rpc("recycling_correct_material_unit_guarded",{
          p_tenant_id:tenantId,p_branch_id:branchId,p_product_id:id,p_expected_unit:c.expected_unit,
          p_sku:sku,p_name:name,p_category:category,p_price:sellPrice,p_basis:priceBasis,p_unit:priceUnit,
          p_buy_price:buyPrice,p_image_url:imageUrl||null,p_actor_id:actorId,p_expected_quantity:c.expected_quantity,
          p_expected_revision:c.expected_revision,p_new_quantity:c.new_quantity,p_reason:c.reason
        })
      : id
      ? await db.rpc("recycling_edit_material_guarded", {p_tenant_id:tenantId,p_branch_id:branchId,p_product_id:id,p_expected_unit:previousUnit,p_sku:sku,p_name:name,p_category:category,p_price:sellPrice,p_basis:priceBasis,p_unit:priceUnit,p_buy_price:buyPrice,p_image_url:imageUrl||null})
      : await db.from("products").insert({ ...patch, tenant_id: tenantId, branch_id: branchId, is_active: true }).select("id,sku,name,category,price,sell_unit,metadata").single();
    if (error) {
      if (error.message === "recycling_material_unit_history_locked") return fail("price_basis_locked","กรุณายืนยันจำนวนสต๊อกในหน่วยใหม่และเหตุผลก่อนบันทึก SKU เดิม",409);
      if (error.message === "recycling_unit_correction_stale_stock") return fail("recycling_unit_correction_stale_stock","ยอดสต๊อกเปลี่ยนระหว่างแก้ไข กรุณารีเฟรชและตรวจนับใหม่",409);
      if (error.message === "recycling_unit_correction_requires_adjustment") return fail("recycling_unit_correction_requires_adjustment","การแก้หน่วยไม่ใช่การเพิ่มหรือล้างสต๊อก กรุณาตรวจสอบจำนวนและมูลค่าคงเหลือ",409);
      if (error.message === "recycling_unit_correction_invalid" || error.message === "recycling_unit_correction_not_needed") return fail("recycling_unit_correction_invalid","ข้อมูลแก้หน่วยไม่ถูกต้อง ต้องใช้ SKU เดิมและระบุจำนวนจริง",422);
      if (error.message === "recycling_material_unit_changed") return fail("recycling_material_unit_changed","หน่วยวัสดุเปลี่ยนแล้ว กรุณารีเฟรชก่อนบันทึก",409);
      if (error.message === "recycling_unit_inactive") return fail("recycling_unit_inactive","หน่วยราคานี้ไม่เปิดใช้งานในสาขา",409);
      if (error.code === "23505") return fail("duplicate_material_sku", "This barcode/SKU is already registered for this branch.", 409);
      console.error("[recycling-catalog] material save failed",{code:error.code,message:error.message});
      return fail("recycling_catalog_save_failed", "บันทึกวัสดุไม่สำเร็จ กรุณาลองใหม่", 500);
    }
    if (!isSavedRecyclingPriceUnit(data, id ?? undefined, priceUnit)) {
      console.error("[recycling-catalog] mutation unit confirmation failed");
      return fail("recycling_unit_save_unverified","ไม่สามารถยืนยันหน่วยที่บันทึกได้ กรุณาตรวจสอบรายการก่อนลองใหม่",409);
    }
    // Correction RPC must return its transactional audit evidence and confirmed quantity.
    if(c){
      const evidence=data as Record<string,unknown>;
      if(typeof evidence.unit_correction_id!=="string" || Number(evidence.quantity_base)!==Number(c.new_quantity)){
        return fail("recycling_unit_correction_unverified","ยังยืนยันหลักฐานการแก้หน่วยไม่ได้ กรุณารีเฟรชก่อนบันทึกซ้ำ",409);
      }
    }
    // Confirm the actual persisted row through the same scoped products read path as the catalog page.
    const {data: persisted,error: readError} = await db.from("products").select("id,sku,name,category,price,sell_unit,metadata")
      .eq("id",data.id).eq("tenant_id",tenantId).eq("branch_id",branchId).eq("is_active",true).is("deleted_at",null).maybeSingle();
    if (readError || !isSavedRecyclingPriceUnit(persisted,data.id,priceUnit)) {
      console.error("[recycling-catalog] persisted unit confirmation failed",{code:readError?.code});
      return fail("recycling_unit_readback_failed","ยังยืนยันหน่วยราคาใหม่จากฐานข้อมูลไม่ได้ กรุณารีเฟรชรายการก่อนลองใหม่",409);
    }
    const response = ok({ material: persisted });
    response.headers.set("Cache-Control","private, no-store");
    return response;
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof FeatureGateError) {
      return fail(error.code, error.message, error.status);
    }
    return fail("recycling_catalog_failed", "Unable to save recycling material.", 500);
  }
}

/**
 * Recycling-only material removal. Soft deletion keeps historic transaction
 * foreign keys, receipts and financial ledgers intact. Never touch standard
 * package products, another tenant, or an unassigned branch.
 */
export async function DELETE(request: Request) {
  try {
    const scope = await requirePosSession();
    const { tenant_id: tenantId, role, user_id: actorId } = scope.session;
    if (role !== "owner" && role !== "manager") {
      return fail("recycling_catalog_delete_forbidden", "เฉพาะเจ้าของร้านหรือผู้จัดการจึงลบรายการวัสดุได้", 403);
    }
    if (!await isAuthorizedRecyclingTenant(tenantId)) {
      return fail("recycling_not_authorized", "ไม่สามารถจัดการทะเบียนวัสดุจากแพ็กเกจนี้ได้", 403);
    }
    const body = await request.json().catch(() => null) as {
      branch_id?: unknown; id?: unknown; delete_all?: unknown;
      expected_count?: unknown; confirmation?: unknown; skip_stock?: unknown;
    } | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return fail("invalid_payload", "ข้อมูลยืนยันการลบไม่ถูกต้อง", 422);
    }
    const requestedBranchId = typeof body.branch_id === "string" ? body.branch_id.trim() : "";
    if (!requestedBranchId) return fail("recycling_branch_required", "กรุณาเลือกสาขาที่ต้องการลบ", 422);
    const branches = await getRecyclingStockBranches(scope);
    const branch = requireRecyclingStockBranch(requestedBranchId, branches, true);
    const branchId = branch.id;
    await requirePosApiFeature({ tenantId, branchId }, "stock_management");

    const deleteAll = body.delete_all === true;
    const skipStock = deleteAll && body.skip_stock === true;
    if (body.skip_stock === true && !deleteAll) return fail("invalid_payload","เลือกข้ามสต๊อกได้เฉพาะการลบเป็นชุด",422);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (deleteAll) {
      if (id || body.confirmation !== (skipStock ? "ลบเฉพาะไม่มีสต๊อก" : "ลบทั้งหมด") ||
          typeof body.expected_count !== "number" || !Number.isSafeInteger(body.expected_count) || body.expected_count <= 0) {
        return fail("recycling_delete_all_confirmation_required", "ต้องยืนยันข้อความ ลบทั้งหมด และจำนวนรายการให้ถูกต้อง", 422);
      }
    } else if (!uuid.test(id) || body.confirmation !== "ลบรายการนี้") {
      return fail("recycling_delete_confirmation_required", "ต้องยืนยันการลบวัสดุที่เลือก", 422);
    }

    const db = getSupabaseServiceClient();
    // The metadata + status predicates are enforced server-side, not inferred
    // from the visible UI. Never include unrelated catalog products.
    let select = db.from("products").select("id,sku,name")
      .eq("tenant_id", tenantId).eq("branch_id", branchId)
      .eq("is_active", true).is("deleted_at", null)
      .contains("metadata", {business_mode:"recycling"});
    if (!deleteAll) select = select.eq("id", id);
    const { data: materials, error: selectError } = await select.limit(1001);
    if (selectError) return fail("recycling_material_lookup_failed", "ตรวจสอบรายการวัสดุก่อนลบไม่สำเร็จ", 503);
    if (!materials?.length) {
      return fail("recycling_material_missing", "ไม่พบรายการวัสดุที่ยังใช้งานในสาขานี้", 404);
    }
    if (materials.length > 1000) {
      return fail("recycling_material_bulk_limit", "รายการเกิน 1,000 รายการ กรุณาติดต่อ IT สำหรับการลบเป็นชุด", 409);
    }
    if (deleteAll && materials.length !== body.expected_count) {
      return fail("recycling_material_list_changed", "จำนวนวัสดุเปลี่ยนไปแล้ว กรุณารีเฟรชและยืนยันใหม่", 409);
    }
    const ids = materials.map(item => item.id);

    const {data:retirement,error:retireError}=await db.rpc("recycling_retire_materials_guarded",{
      p_tenant_id:tenantId,p_branch_id:branchId,p_ids:ids,p_skip_stock:skipStock
    });
    if(retireError){
      if(retireError.message==="recycling_material_has_stock") return fail("recycling_material_has_stock","วัสดุยังมีสต๊อกหรือมูลค่าคงเหลือ เลือกลบเฉพาะรายการที่ไม่มีสต๊อก หรือจัดการยอดเดิมก่อน",409);
      if(retireError.message==="recycling_material_list_changed") return fail("recycling_material_list_changed","รายการเปลี่ยนแล้ว กรุณารีเฟรชก่อนยืนยันใหม่",409);
      console.error("[recycling-catalog] guarded retirement failed",{code:retireError.code,message:retireError.message});
      return fail("recycling_material_delete_failed","ไม่สามารถลบทะเบียนวัสดุได้ กรุณาลองใหม่",500);
    }
    const deletedIds: string[] = Array.isArray(retirement?.deleted_ids)?retirement.deleted_ids:[];
    const retainedIds: string[] = Array.isArray(retirement?.retained_ids)?retirement.retained_ids:[];
    if(deletedIds.length+retainedIds.length!==ids.length || new Set([...deletedIds,...retainedIds]).size!==ids.length || [...deletedIds,...retainedIds].some(value=>!ids.includes(value))){
      return fail("recycling_material_delete_unverified","ยังยืนยันผลการลบไม่ได้ กรุณารีเฟรชรายการ",409);
    }
    const deletedAt = new Date().toISOString();
    const audit = await appendAuditLog({
      tenantId,branchId,actorUserId:actorId,
      actorRole:role,
      action:deleteAll?"recycling_materials_soft_deleted_bulk":"recycling_material_soft_deleted",
      targetTable:"products",
      targetId:deleteAll ? undefined : id,
      module:"recycling_stock",
      metadata:{business_mode:"recycling",delete_all:deleteAll,
        count:deletedIds.length,material_ids:deletedIds,retained_count:retainedIds.length,deleted_at:deletedAt,
        affected_skus:materials.filter(item=>deletedIds.includes(item.id)).map(item=>item.sku)}
    });
    if (!audit.inserted) {
      console.error("[recycling-catalog] soft delete completed but audit writing failed",{
        tenantId,branchId,count:ids.length
      });
    }
    return ok({deleted_count:deletedIds.length,retained_count:retainedIds.length,scope:"recycling",branch_id:branchId});
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof FeatureGateError) {
      return fail(error.code,error.message,error.status);
    }
    console.error("[recycling-catalog] material delete failed",error);
    return fail("recycling_material_delete_failed","ลบวัสดุไม่สำเร็จ กรุณาลองใหม่",500);
  }
}
