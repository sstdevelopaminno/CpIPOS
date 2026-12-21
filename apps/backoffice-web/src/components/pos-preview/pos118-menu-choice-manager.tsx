"use client";

import { useEffect, useRef, useState } from "react";
import { parsePos118Choices, type Pos118Choice } from "@/lib/pos118/ingredient-choice-model";
import { runPos118PriceRequest } from "@/lib/pos118/ingredient-price-editor-model";
import { parseMenuChoicePolicy, parseMenuChoiceWrite, confirmMenuChoiceSave, classifyMenuChoice,
  type MenuChoiceMode, type MenuChoicePolicy } from "@/lib/pos118/menu-choice-policy-model";

type Props = { productId: string; productName: string };
const endpoint = "/api/pos/pos118-menu-choice-policy";
export function Pos118MenuChoiceManager(props: Props) {
  return <Editor key={props.productId} {...props} />;
}
function Editor({ productId, productName }: Props) {
  const [status, setStatus] = useState<"closed" | "loading" | "ready" | "saving" | "check">("closed");
  const [policy, setPolicy] = useState<MenuChoicePolicy | null>(null);
  const [catalog, setCatalog] = useState<Pos118Choice[]>([]);
  const [mode, setMode] = useState<MenuChoiceMode | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  function begin() {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    return controller;
  }
  async function read() {
    const controller = begin(); if (!controller) return;
    setStatus("loading"); setMessage(""); setPolicy(null); setCatalog([]); setMode(null); setSelected([]);
    try {
      const value = await runPos118PriceRequest(async signal => {
        const res = await fetch(endpoint + "?product_id=" + encodeURIComponent(productId), { credentials: "same-origin", cache: "no-store", signal });
        if (!res.ok) throw new Error("policy_unavailable");
        const body = await res.json();
        if (body?.error !== null || body?.data?.product_id !== productId.toLowerCase()) throw new Error("wrong_product");
        return { policy: parseMenuChoicePolicy(body.data.policy), catalog: parsePos118Choices(body.data.ingredients) };
      }, controller);
      if (request.current !== controller) return;
      setPolicy(value.policy); setCatalog(value.catalog); setMode(value.policy.selection_mode);
      setSelected(value.policy.choice_ingredient_ids); setStatus("ready");
    } catch {
      if (request.current === controller) { setStatus("check"); setMessage("อ่านค่าล่าสุดไม่ได้ กรุณาตรวจสอบใหม่"); }
    } finally { if (request.current === controller) request.current = null; }
  }
  const classification = classifyMenuChoice(catalog, selected);
  const busy = status === "loading" || status === "saving";
  const canSave = status === "ready" && policy !== null && mode !== null && selected.length > 0 && classification.stale.length === 0;
  async function save() {
    if (!canSave || !policy || !mode || request.current) return;
    const write = parseMenuChoiceWrite({ product_id: productId, selection_mode: mode,
      choice_ingredient_ids: selected, expected_revision: policy.revision });
    if (!window.confirm("บันทึกตัวเลือกวัตถุดิบเฉพาะเมนู " + productName + " หรือไม่? การตั้งค่านี้ยังไม่เปิดการขายแบบเลือกวัตถุดิบ")) return;
    const controller = begin(); if (!controller) return;
    setStatus("saving"); setMessage("");
    try {
      const saved = await runPos118PriceRequest(async signal => {
        const res = await fetch(endpoint, { method: "POST", credentials: "same-origin", cache: "no-store",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(write), signal });
        if (!res.ok) throw new Error("policy_unconfirmed");
        const body = await res.json();
        if (body?.error !== null || body?.data?.product_id !== productId.toLowerCase()) throw new Error("wrong_product");
        return confirmMenuChoiceSave(parseMenuChoicePolicy(body.data.policy), write);
      }, controller);
      if (request.current !== controller) return;
      setPolicy(saved); setSelected(saved.choice_ingredient_ids); setMode(saved.selection_mode); setStatus("ready");
      setMessage("บันทึกการตั้งค่าเมนูแล้ว");
    } catch {
      // The write may have committed. Require read-back before any new save.
      if (request.current === controller) { setStatus("check"); setMessage("ยังไม่ยืนยันผลบันทึก กรุณาอ่านค่าล่าสุดก่อนทำรายการใหม่"); }
    } finally { if (request.current === controller) request.current = null; }
  }
  if (status === "closed") return <button type="button" className="mt-2 rounded border border-blue-300 px-2 py-1 text-xs text-blue-800"
    onClick={() => void read()}>ตั้งค่าการเลือกวัตถุดิบ</button>;
  return <section aria-label={"ตั้งค่าตัวเลือก " + productName} className="mt-2 min-w-64 space-y-2 rounded border border-slate-200 p-3 text-xs">
    <p className="font-bold">{productName}</p>
    {status === "loading" && <p role="status">กำลังอ่านสูตรและค่าล่าสุด...</p>}
    {(status === "ready" || status === "saving") && <>
      <p>{policy?.revision === 0 ? "ยังไม่ได้กำหนด — สูตรเดิมยังคงใช้งาน" : "ค่าที่บันทึกแล้ว รุ่น " + policy?.revision}</p>
      <fieldset disabled={busy} className="grid gap-2">
        <legend className="font-semibold">เลือกวิธีการแสดงป๊อปอัป</legend>
        {([["none","ไม่แสดงตัวเลือก"],["optional","เลือกได้ ไม่บังคับ"],["required","บังคับเลือกอย่างน้อยหนึ่งส่วน"]] as const).map(([value,label]) =>
          <label key={value} className="flex gap-2"><input type="radio" name={"pos118-mode-"+productId} checked={mode === value} onChange={() => setMode(value)} />{label}</label>)}
      </fieldset>
      <p>ระบุวัตถุดิบที่เป็นตัวเลือก ส่วนที่ไม่เลือกจะยังเป็นสูตรคงที่ เมื่อเปิดใช้ในอนาคตโหมดไม่แสดงตัวเลือกจะไม่หักวัตถุดิบที่กำหนดเป็นตัวเลือก</p>
      <fieldset disabled={busy} className="grid gap-1">
        <legend className="font-semibold">วัตถุดิบจากสูตรเมนูนี้</legend>
        {catalog.map(row => <label key={row.ingredient_id} className="flex gap-2">
          <input type="checkbox" checked={selected.includes(row.ingredient_id)} onChange={() => setSelected(prev =>
            prev.includes(row.ingredient_id) ? prev.filter(id => id !== row.ingredient_id) : [...prev, row.ingredient_id])} />
          <span>{row.name} — {row.price_satang === null ? "ยังไม่ตั้งราคาเพิ่ม" : (row.price_satang / 100).toFixed(2) + " บาท/ส่วน"}</span>
        </label>)}
      </fieldset>
      {classification.stale.length > 0 && <div role="alert">มีตัวเลือกเดิมที่ไม่อยู่ในสูตรล่าสุด {classification.stale.length} รายการ
        <button type="button" disabled={busy} onClick={() => setSelected(prev => prev.filter(id => !classification.stale.includes(id)))}>นำตัวเลือกที่ไม่อยู่ในสูตรออก</button></div>}
      <p>ตัวเลือก: {classification.choices.map(row => row.name).join(", ") || "ยังไม่ได้เลือก"}</p>
      <p>วัตถุดิบที่ยังคงตามสูตร: {classification.fixed.map(row => row.name).join(", ") || "ไม่มีในรายการที่แสดง"} (ส่วนอื่นของสูตรที่ไม่เข้าข่ายยังคงเดิม)</p>
      <button type="button" disabled={!canSave || busy} className="rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-50" onClick={() => void save()}>{busy ? "กำลังบันทึก" : "บันทึกการตั้งค่า"}</button>
    </>}
    {status === "check" && <button type="button" onClick={() => void read()}>อ่านค่าล่าสุด</button>}
    <button type="button" disabled={busy} className="ml-2 rounded border px-3 py-2" onClick={() => { setStatus("closed"); setMessage(""); }}>ปิด</button>
    {message && <p role="status">{message}</p>}
  </section>;
}
