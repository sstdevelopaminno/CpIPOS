"use client";
import {useEffect,useRef,useState} from "react";
import {RwProductPricingWorkspace} from "./rw-product-pricing-workspace";
import {RwPromotionWorkspace} from "./rw-promotion-workspace";
import {RwProcurementLifecycleWorkspace} from "./rw-procurement-lifecycle-workspace";
import {RwAdvancedWarehouseWorkspace} from "./rw-advanced-warehouse-workspace";
import {RwCreditProfitabilityWorkspace} from "./rw-credit-profitability-workspace";
import {RwExecutiveDashboardWorkspace} from "./rw-executive-dashboard-workspace";
import {addRwSaleUnit,scanRwSaleSku} from "@/lib/retail-wholesale/barcode-sales";
import {buildRwCheckoutIntent,classifyRwCheckoutBoundary} from "@/lib/retail-wholesale/checkout-request";
import {readRwPending,beginRwPending,finishRwPending,RW_RECOVERY_KEY} from "@/lib/retail-wholesale/checkout-recovery";
import {aging,bangkokDay,exposure,integer,outstanding,previewRevenue,priceMinor,quoteCart,simulateReceipt,simulateSale,type Rule,type CartLine,type Customer,type Sale,type Receipt,type Unit,type RwPriceMode} from "@/lib/retail-wholesale/sales-preview";
const field="min-h-10 rounded border border-slate-300 bg-white p-2 text-sm text-slate-900";
const button="rounded bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
export function RwSalesPreview(){
 const [rules,setRules]=useState<(Rule&{revision?:string})[]>([]),[loaded,setLoaded]=useState(false),[excluded,setExcluded]=useState(0),[error,setError]=useState("");
 const [cart,setCart]=useState<CartLine[]>([]),[product,setProduct]=useState(""),[unit,setUnit]=useState<Unit>("piece"),[qty,setQty]=useState("1");
 const [priceMode,setPriceMode]=useState<RwPriceMode>("wholesale");
 const [barcode,setBarcode]=useState("");
 const [canConfigure,setCanConfigure]=useState(false),[pricingInvalidated,setPricingInvalidated]=useState(false);
 const [customers,setCustomers]=useState<Customer[]>([]),[customer,setCustomer]=useState(""),[name,setName]=useState(""),[limit,setLimit]=useState("");
 const [sales,setSales]=useState<Sale[]>([]),[receipts,setReceipts]=useState<Receipt[]>([]),[method,setMethod]=useState<Sale["method"]>("cash"),[due,setDue]=useState("");
 const [paySale,setPaySale]=useState(""),[payAmount,setPayAmount]=useState(""),[payMethod,setPayMethod]=useState<Receipt["method"]>("cash");
 useEffect(()=>{const c=new AbortController();void fetch("/api/backoffice/rw-sales-preview",{cache:"no-store",signal:c.signal}).then(async r=>{const j=await r.json();if(!r.ok||!j.data)throw new Error(j.error?.code??"RW_CATALOG_UNAVAILABLE");if(!c.signal.aborted){setRules(j.data.rules);setExcluded(j.data.excluded);setCanConfigure(j.data.canConfigure===true);setLoaded(true);}}).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:"RW_CATALOG_UNAVAILABLE");});return()=>c.abort();},[]);
 const [policyRef,setPolicyRef]=useState(""),[policyRevision,setPolicyRevision]=useState("1"),[boundaryStatus,setBoundaryStatus]=useState(""),[checking,setChecking]=useState(false);
 const busy=useRef(false);
 const [pendingId,setPendingId]=useState(""),[serverQuote,setServerQuote]=useState<number|null>(null);
 useEffect(()=>{function refresh(){try{setPendingId(readRwPending(localStorage)?.requestId??"");}catch{setPendingId("storage-error");}}refresh();window.addEventListener("storage",refresh);return()=>window.removeEventListener("storage",refresh);},[]);
 async function lookupPending(){
  if(busy.current)return;busy.current=true;setChecking(true);
  try{
   const row=readRwPending(localStorage);if(!row)throw new Error("RW_NO_PENDING");
   const res=await fetch("/api/pos/rw-checkout?view=status&requestId="+encodeURIComponent(row.requestId),{cache:"no-store",signal:AbortSignal.timeout(10000)});
   const j=await res.json();
   setBoundaryStatus(res.ok&&j.data?.scopeKey===row.scopeKey&&j.data?.requestId===row.requestId&&j.data?.status==="record_observed_review_required"?"พบข้อมูลที่ต้องตรวจรับ — ห้ามขายซ้ำ":"ยังยืนยันสถานะไม่ได้ — เก็บคำขอเดิมไว้ ห้ามส่งใหม่");
  }catch{setBoundaryStatus("ไม่สามารถตรวจสอบสถานะคำขอเดิมได้");}
  finally{busy.current=false;setChecking(false);}
 }
 async function checkBoundary(){
  if(busy.current||pricingInvalidated)return;
  busy.current=true;setChecking(true);setBoundaryStatus("");setServerQuote(null);
  try{
   const currentQuote=quote;
   if(!currentQuote||!navigator.locks)throw new Error("RW_RECOVERY_LOCK_UNAVAILABLE");
   await navigator.locks.request(RW_RECOVERY_KEY,{ifAvailable:true},async lock=>{
    if(!lock||readRwPending(localStorage))throw new Error("RW_RECOVERY_PENDING");
    const context=await fetch("/api/pos/rw-checkout?view=context",{cache:"no-store",signal:AbortSignal.timeout(10000)});
    const ctx=await context.json();
    if(!context.ok||ctx.data?.checkoutEnabled!==false||ctx.data?.synthetic!==true||typeof ctx.data?.scopeKey!=="string")throw new Error("RW_CONTEXT_UNAVAILABLE");
    const requestId=crypto.randomUUID();
    const intent=buildRwCheckoutIntent({requestId,rules,cart,priceMode,expectedMinor:currentQuote.totalMinor,tender:{cash_minor:currentQuote.totalMinor,transfer_minor:0,cash_received_minor:currentQuote.totalMinor,evidence_id:null},fiscal:{policy_id:policyRef,revision:Number(policyRevision),bill_discount:null,line_discounts:{}}});
    const q=await fetch("/api/pos/rw-checkout?view=quote",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(intent),cache:"no-store",signal:AbortSignal.timeout(10000)});
    const jq=await q.json();const amount=jq.data?.fiscal?.grandTotalMinor;
    if(!q.ok||jq.data?.requestId!==requestId||jq.data?.checkoutEnabled!==false||jq.data?.readOnly!==true||jq.data?.synthetic!==true||typeof amount!=="number"||!Number.isSafeInteger(amount)||amount<1)throw new Error("RW_QUOTE_UNAVAILABLE");
    setServerQuote(amount);
    // The preview does not accept a changed total without operator confirmation.
    if(amount!==intent.expected_minor){setBoundaryStatus("ยอดประเมินจาก Server ต่างจากตะกร้า — ไม่ส่ง Checkout");return;}
    const pending=beginRwPending(localStorage,requestId,ctx.data.scopeKey);setPendingId(requestId);
    const res=await fetch("/api/pos/rw-checkout",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(intent),cache:"no-store",signal:AbortSignal.timeout(10000)});
    const j:unknown=await res.json();const outcome=classifyRwCheckoutBoundary(res.status,j);
    finishRwPending(localStorage,pending,outcome);setPendingId(readRwPending(localStorage)?.requestId??"");
    setBoundaryStatus(outcome==="blocked"?"ระบบปิดการขายจริง (503) — ไม่มีการบันทึกขาย":"ผลตรวจสอบไม่ยืนยัน — ไม่บันทึกหรือส่งซ้ำอัตโนมัติ");
   });
  }catch{setBoundaryStatus("ไม่สามารถยืนยันผลตรวจสอบ — หากมีคำขอค้างให้ตรวจสอบสถานะ ห้ามส่งใหม่");try{setPendingId(readRwPending(localStorage)?.requestId??"");}catch{setPendingId("storage-error");}}
  finally{busy.current=false;setChecking(false);}
 }
 const selected=rules.find(p=>p.id===product),client=customers.find(c=>c.id===customer)??null,today=bangkokDay();
 let quote:ReturnType<typeof quoteCart>|null=null;try{if(cart.length&&!pricingInvalidated)quote=quoteCart(rules,cart,priceMode);}catch{/* invalid cart cannot submit */}
 const latest=sales.at(-1),rows=aging(sales,receipts,today);
 function attempt(fn:()=>void){try{setError("");fn();}catch(e){setError(e instanceof Error?(e.message==="RW_MIXED_SALE_UNIT"?"สินค้านี้อยู่ในตะกร้าคนละหน่วย กรุณาลบรายการเดิมหรือเลือกหน่วยเดิม":e.message):"RW_INVALID_INPUT");}}
 return <main className="h-full overflow-auto space-y-4 bg-slate-50 p-4 text-slate-900">
 <header><h1 className="text-xl font-bold">CUSTOM RW · ขายปลีก / ขายส่ง</h1><p className="rounded bg-amber-100 p-3 text-sm">UAT — หน้าจอจำลองเท่านั้น: อ่านราคาจาก Catalog ของสาขาทดสอบ ไม่บันทึก Checkout, สต๊อก, ลูกค้า CRM, การรับเงินจริง หรือ GL/VAT ตะกร้าจำลองจะหายเมื่อโหลดหน้าใหม่ แต่ Request ID ที่ยังไม่ยืนยันจะคงอยู่ในเบราว์เซอร์</p></header>
 {error&&<p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
 {loaded&&<RwProductPricingWorkspace rules={rules} canConfigure={canConfigure} blocked={cart.length>0||checking||!!pendingId} invalidated={pricingInvalidated} onInvalidate={()=>setPricingInvalidated(true)}/>}
 {loaded&&<RwProcurementLifecycleWorkspace blocked={cart.length>0||checking||!!pendingId}/> }
 {loaded&&canConfigure&&<RwAdvancedWarehouseWorkspace blocked={cart.length>0||checking||!!pendingId}/>}
 {loaded&&canConfigure&&<RwCreditProfitabilityWorkspace blocked={cart.length>0||checking||!!pendingId}/>}
 {loaded&&canConfigure&&<RwExecutiveDashboardWorkspace blocked={cart.length>0||checking||!!pendingId}/>}
 {!loaded?<p>ยังโหลด Catalog ไม่สำเร็จ / กำลังโหลด</p>:<p className="text-sm">สินค้า {rules.length} รายการ · ไม่รวมราคาที่ใช้ไม่ได้ {excluded} รายการ · หน่วยแพ็ก/ลังและขั้นต่ำราคาส่งแสดงเฉพาะที่กำหนดไว้ในข้อมูลสินค้า</p>}
 {loaded&&<RwPromotionWorkspace rules={rules} cart={cart} mode={priceMode} blocked={pricingInvalidated||checking||!!pendingId} canConfigure={canConfigure} policyRef={policyRef} policyRevision={policyRevision}/>}
 <div className="grid gap-4 lg:grid-cols-2">
 <section className="space-y-3 rounded-xl border bg-white p-4"><h2 className="font-bold">สินค้าและตะกร้า</h2>
 <label className="grid gap-1">รูปแบบราคา (จำลอง)<select className={field} value={priceMode} onChange={e=>setPriceMode(e.target.value==="retail"?"retail":"wholesale")}><option value="retail">ราคาขายปลีก</option><option value="wholesale">ราคาขายส่งตามจำนวน</option></select></label>
 <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(pricingInvalidated||checking||pendingId||!loaded)return;attempt(()=>{setCart(scanRwSaleSku(rules,cart,barcode,priceMode));setBarcode("");});}}><label className="grid flex-1 min-w-0 gap-1">สแกน Barcode / SKU (เพิ่มครั้งละ 1 ชิ้น)<input className={field} autoComplete="off" maxLength={40} value={barcode} onChange={e=>setBarcode(e.target.value)} disabled={pricingInvalidated||checking||!!pendingId||!loaded}/></label><button type="submit" className={button} disabled={!barcode.trim()||pricingInvalidated||checking||!!pendingId||!loaded}>สแกนเพิ่ม</button></form>
 <form className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();if(pricingInvalidated||checking||pendingId)return;attempt(()=>{const q=integer(Number(qty),1);setCart(addRwSaleUnit(rules,cart,product,unit,q,priceMode));setProduct("");setUnit("piece");setQty("1");});}}>
 <label className="grid gap-1">สินค้า<select className={field} required value={product} onChange={e=>{setProduct(e.target.value);setUnit("piece");}}><option value="">เลือกสินค้า</option>{rules.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name} · {money(p.retailMinor)}</option>)}</select></label>
 <label className="grid gap-1">หน่วย<select className={field} value={unit} onChange={e=>setUnit(e.target.value as Unit)}><option value="piece">ชิ้น</option>{selected?.pack&&<option value="pack">แพ็ก ({selected.pack})</option>}{selected?.carton&&<option value="carton">ลัง ({selected.carton})</option>}</select></label>
 <label className="grid gap-1">จำนวน<input className={field} type="number" min="1" step="1" required value={qty} onChange={e=>setQty(e.target.value)}/></label>
 <button type="submit" disabled={!selected||pricingInvalidated||checking||!!pendingId} className={button}>เพิ่มรายการ</button></form>
 {quote?.lines.map(l=><div key={l.productId} className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm"><span className="flex-1">{l.name} · {l.quantity} {l.unit} = {l.baseQuantity} ชิ้น · {l.appliedTier!==null?"ส่งขั้นต่ำ "+l.appliedTier+" ชิ้น":"ปลีก"} · {money(l.unitPriceSatang)}/ชิ้น · {money(l.lineTotalSatang)}</span><button className={field} type="button" onClick={()=>setCart(old=>old.filter(x=>x.productId!==l.productId))}>ลบ</button></div>)}
 <p className="text-lg font-bold">ยอดสุทธิจำลอง {money(quote?.totalMinor??0)}</p>
 <div className="space-y-2 rounded border border-amber-300 p-3 text-sm"><h3 className="font-bold">ตรวจสอบ Checkout API (ไม่ขายจริง)</h3><p>ระบุ Policy ID และ Revision ของชุดทดสอบเท่านั้น ยอดจำลองไม่ใช่ยอดภาษีจริง ระบบจะปฏิเสธการขายเสมอ</p><label className="grid gap-1">Policy ID<input className={field} value={policyRef} onChange={e=>setPolicyRef(e.target.value)} disabled={checking}/></label><label className="grid gap-1">Policy Revision<input className={field} type="number" min="1" step="1" value={policyRevision} onChange={e=>setPolicyRevision(e.target.value)} disabled={checking}/></label><button type="button" className={button} disabled={!quote||!policyRef||checking||!!pendingId} onClick={()=>void checkBoundary()}>{checking?"กำลังตรวจสอบ":"ตรวจสอบคำขอ (เงินสดจำลอง)"}</button>{serverQuote!==null&&<p>ยอดประเมินจาก Server (ไม่ใช่ยอดยืนยันขาย): {money(serverQuote)}</p>}{pendingId&&<div><p>คำขอค้าง: {pendingId}</p><button type="button" className={button} disabled={checking} onClick={()=>void lookupPending()}>ตรวจสอบสถานะคำขอเดิม</button></div>}{boundaryStatus&&<p role="status">{boundaryStatus}</p>}</div></section>
 <section className="space-y-3 rounded-xl border bg-white p-4"><h2 className="font-bold">ทะเบียนลูกค้าขายส่งจำลอง</h2>
 <form className="grid gap-2" onSubmit={e=>{e.preventDefault();attempt(()=>{const n=priceMinor(limit);if(!n||!name.trim()||name.trim().length>120)throw new Error("RW_INVALID_CUSTOMER");const c={id:crypto.randomUUID(),name:name.trim(),limitMinor:n};setCustomers(old=>[...old,c]);setCustomer(c.id);setName("");setLimit("");});}}>
 <label className="grid gap-1">ชื่อลูกค้าทดสอบ<input className={field} required maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label><label className="grid gap-1">วงเงินเครดิต (บาท)<input className={field} required inputMode="decimal" value={limit} onChange={e=>setLimit(e.target.value)}/></label><button className={button}>เพิ่มลูกค้าจำลอง</button></form>
 <label className="grid gap-1">ลูกค้า<select className={field} value={customer} onChange={e=>setCustomer(e.target.value)}><option value="">ไม่ระบุ</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
 {client&&<p className="text-sm">วงเงิน {money(client.limitMinor)} · คงเหลือ {money(client.limitMinor-exposure(client.id,sales,receipts))}</p>}
 <form className="space-y-2" onSubmit={e=>{e.preventDefault();if(pricingInvalidated)return;attempt(()=>{const s=simulateSale({id:crypto.randomUUID(),rules,cart,method,priceMode,customer:client,date:today,due:method==="credit"?due:null,sales,receipts});setSales(old=>[...old,s]);setCart([]);});}}>
 <label className="grid gap-1">วิธีชำระจำลอง<select className={field} value={method} onChange={e=>setMethod(e.target.value as Sale["method"])}><option value="cash">สด</option><option value="bank_transfer">โอน</option><option value="credit">เชื่อ</option></select></label>
 {method==="credit"&&<label className="grid gap-1">ครบกำหนด<input className={field} required type="date" min={today} value={due} onChange={e=>setDue(e.target.value)}/></label>}
 <button className={button} disabled={!quote||method==="credit"&&!client}>จำลอง Checkout (ไม่บันทึกขาย)</button></form></section>
 <section className="space-y-3 rounded-xl border bg-white p-4"><h2 className="font-bold">ประวัติซื้อและ AR Aging (จำลอง)</h2>
 {sales.filter(s=>!customer||s.customerId===customer).map(s=><p key={s.id} className="border-b py-2 text-sm">{s.id.slice(0,8)} · {s.date} · {s.method} · {money(s.totalMinor)}{s.method==="credit"?" · ค้าง "+money(outstanding(s,receipts)):""}</p>)}
 {rows.map(r=><p key={r.saleId} className="text-sm">{r.saleId.slice(0,8)} · ครบ {r.due} · {r.bucket} · {money(r.balance)}</p>)}
 <form className="grid gap-2" onSubmit={e=>{e.preventDefault();attempt(()=>{const n=priceMinor(payAmount);if(!n)throw new Error("RW_INVALID_AMOUNT");const r=simulateReceipt({id:crypto.randomUUID(),saleId:paySale,date:today,amountMinor:n,method:payMethod},sales,receipts);setReceipts(old=>[...old,r]);setPayAmount("");});}}>
 <label className="grid gap-1">บิลขายเชื่อ<select className={field} value={paySale} required onChange={e=>setPaySale(e.target.value)}><option value="">เลือกบิล</option>{sales.filter(s=>s.method==="credit"&&outstanding(s,receipts)>0).map(s=><option key={s.id} value={s.id}>{s.id.slice(0,8)} · {money(outstanding(s,receipts))}</option>)}</select></label>
 <label className="grid gap-1">ยอดรับจำลอง (บาท)<input className={field} required inputMode="decimal" value={payAmount} onChange={e=>setPayAmount(e.target.value)}/></label><select className={field} aria-label="วิธีรับชำระ" value={payMethod} onChange={e=>setPayMethod(e.target.value as Receipt["method"])}><option value="cash">สด</option><option value="bank_transfer">โอน</option></select><button className={button} disabled={!paySale}>จำลองรับชำระ</button></form></section>
 <section className="space-y-3 rounded-xl border bg-white p-4"><h2 className="font-bold">Finance Preview</h2><p className="text-sm text-amber-800">ยังไม่คำนวณ VAT หรือ COGS จากสต๊อกจริง · ไม่มี GL posting · ยังไม่เชื่อม CRM จริง</p>
 {latest&&previewRevenue(latest).map(l=><p key={l.account} className="text-sm">{l.account} · Dr {money(l.debitMinor)} · Cr {money(l.creditMinor)}</p>)}</section>
 </div></main>;
}
