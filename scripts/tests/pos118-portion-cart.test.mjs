import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makePortionCartLine,buildPortionCommitBody,markPortionCommitted,hydratePortionCartLine,
  matchesPortionDraft,parsePortionPending,portionStorageKey} from '../../apps/backoffice-web/src/lib/pos/pos118-portion-cart.ts';
import {buildCheckoutSubmitPayload} from '../../apps/backoffice-web/src/components/pos/features/checkout-flow.ts';

const id=(n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const table=id(1),session=id(2),shift=id(3),order=id(4),product=id(5),ingredient=id(6);
const orderRef={id:order,status:'queued',portion_revision:1};
const newLine=(n=7,price=80,qty=1,ref=null)=>makePortionCartLine({lineId:id(n),productId:product,name:'noodles',
  quantity:qty,price,priceKind:'special',primaryIngredientId:ingredient,selections:[{ingredientId:ingredient,portions:2}],note:'quiet',displayNotes:'noodle x2',order:ref});
const build=(cart,ref=null,total=cart.reduce((s,l)=>s+l.price*l.quantity,0))=>buildPortionCommitBody({tableId:table,order:ref,cart,discount:0,grandTotal:total});
test('new order preserves stable line identity, selected portions and satang',()=>{
  const cart=[newLine(7,80),newLine(8,70)];
  const body=build(cart);
  assert.equal(body.expectedRevision,0);assert.equal(body.orderId,null);assert.equal(body.claimedGrandTotalSatang,15000);
  assert.equal(body.items[0].claimedUnitPriceSatang,8000);assert.equal(body.items[0].selections[0].portions,2);
  assert.notEqual(body.items[0].lineId,body.items[1].lineId);
});
test('legacy lines, order or mixed cart never silently enter atomic path',()=>{
  const legacy={product_id:product,name:'legacy',quantity:1,price:70};
  assert.throws(()=>build([legacy]));assert.throws(()=>build([newLine(),legacy]));
  assert.throws(()=>build([newLine()],{id:order,status:'queued'}));
  assert.throws(()=>build([newLine(),newLine()]));
});
test('committed lines retain server snapshots; only reduction or removal allowed',()=>{
  const [line]=markPortionCommitted([newLine(7,80,2)],order,1);
  assert.deepEqual(build([{...line,quantity:1},newLine(8,70,1,orderRef)],orderRef).items[0],
    {lineId:id(7),productId:product,quantity:1,claimedUnitPriceSatang:8000,retain:true});
  assert.throws(()=>build([{...line,quantity:3}],orderRef));
  assert.deepEqual(build([],orderRef).items,[]);
  assert.throws(()=>build([line],{...orderRef,portion_revision:2}));
  assert.throws(()=>build([{...line,price:70}],orderRef));
});
test('hydrate checks snapshot identity and price',()=>{
  const base={product_id:product,name:'noodle',price:80,quantity:2};
  const snapshot={version:1,productId:product,lineId:id(7),unitPriceSatang:8000};
  const line=hydratePortionCartLine(base,snapshot,order,1);
  assert.equal(line.pos118_portion.retain,true);assert.equal(line.cart_line_id,id(7));
  assert.equal(matchesPortionDraft([line],order,1),true);assert.equal(matchesPortionDraft([line],order,2),false);
  assert.throws(()=>hydratePortionCartLine(base,null,order,1));
  assert.throws(()=>hydratePortionCartLine(base,{...snapshot,unitPriceSatang:7000},order,1));
});
test('serialized retry stays identical and bound to original session, shift, cart and bill',()=>{
  const cart=[newLine()];
  const pending={key:'pos118-portions-'+id(9),tableId:table,sessionId:session,shiftId:shift,body:build(cart),cart};
  const raw=JSON.stringify(pending);
  assert.deepEqual(parsePortionPending(raw,table,session,shift),pending);
  assert.equal(parsePortionPending(null,table,session,shift),null);
  assert.throws(()=>parsePortionPending(raw,table,id(10),shift));
  assert.throws(()=>parsePortionPending(raw,table,session,id(10)));
  assert.throws(()=>parsePortionPending(JSON.stringify({...pending,cart:[{...cart[0],price:70}]}),table,session,shift));
  assert.throws(()=>parsePortionPending(JSON.stringify({...pending,body:{...pending.body,expectedRevision:2}}),table,session,shift));
  assert.ok(portionStorageKey(session).endsWith(session));
});
test('legacy checkout refuses atomic cart or enrolled bill',()=>{
  const common={idempotencyKey:'legacy',shiftId:shift,orderType:'dine_in',selectedTableId:table,subtotal:80,summaryDiscount:0};
  assert.throws(()=>buildCheckoutSubmitPayload({...common,activeOrder:null,cart:[newLine()]}),/PORTION_ORDER_REQUIRES_SCOPED_WRITE/);
  assert.throws(()=>buildCheckoutSubmitPayload({...common,activeOrder:orderRef,cart:[]}),/PORTION_ORDER_REQUIRES_SCOPED_WRITE/);
  assert.equal(buildCheckoutSubmitPayload({...common,activeOrder:null,cart:[{product_id:product,name:'legacy',quantity:1,price:80}]}).payload.items[0].unit_price,80);
});
test('manual POS pilot persists request before dedicated fetch and never calls legacy route',()=>{
  const src=readFileSync(new URL('../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx',import.meta.url),'utf8');
  const atomic=src.slice(src.indexOf('  async function confirmPos118Portions()'),src.indexOf('  async function confirmPos118Kitchen()'));
  assert.ok(atomic.indexOf('localStorage.setItem(storageKey')<atomic.indexOf('fetch("/api/pos/ingredient-portions/commit"'));
  assert.ok(atomic.includes('"x-idempotency-key":pending.key'));
  assert.ok(!atomic.includes('submitOrder('));assert.ok(!atomic.includes('clear-dine-in'));
  assert.ok(src.includes('Pos118PricedPortionsPicker'));assert.ok(src.includes('Ingredient-priced bill payment is not released'));
});

import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {portionRevision} from '../../apps/backoffice-web/src/lib/pos/pos118-portion-cart.ts';

function uiFixture(){
  const src=readFileSync(new URL('../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx',import.meta.url),'utf8');
  const actual=stripTypeScriptTypes(src.slice(src.indexOf('  async function confirmPos118Portions()'),src.indexOf('  async function runDineInKitchenAutoSend(')));
  const selected={id:table,active_session_id:session,table_code:'3'};
  const saved=new Map(),calls=[],messages=[],replies=[];
  const ref=current=>({current});
  const ctx={Error,AbortSignal,JSON,Math,Number,portionRevision,parsePortionPending,portionStorageKey,buildPortionCommitBody,markPortionCommitted,
    selectedTable:selected,selectedTableRef:ref(selected),shift:{id:shift,status:'open'},activeOrder:null,
    portionCatalogState:'enabled',portionMode:true,portionEnrolled:false,pos118ManualKitchen:true,selectedMember:null,
    cart:[newLine()],cartRef:ref([newLine()]),summaryDiscount:0,total:80,
    deviceSalesBlocked:false,isOnline:true,isBusy:false,hasBlockingPaymentOverlay:false,showTableBrowser:false,
    manualKitchenPendingCreateRef:ref(new Map()),manualKitchenCommittedRef:ref(new Map()),
    dineInCashierMutationVersionRef:ref({[table]:1}),committedDineInCartByTableIdRef:ref({}),
    dineInAutoSendInFlightRef:ref(new Set()),manualKitchenLockRef:ref(false),checkoutRequestLockRef:ref(false),
    hasUnconfirmedPos118KitchenCart:()=>true,hasStoredPortionPending:()=>saved.has(portionStorageKey(session)),
    buildCartSignature:cart=>JSON.stringify(cart.map(x=>[x.cart_line_id,x.quantity,x.price])),
    cloneCartItems:cart=>cart.map(x=>({...x})),crypto:{randomUUID:()=>id(9)},
    localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
    fetch:async(url,options)=>{
      assert.equal(url,'/api/pos/ingredient-portions/commit');
      const pending=JSON.parse(saved.get(portionStorageKey(session)));
      assert.equal(options.headers['x-idempotency-key'],pending.key);
      assert.equal(options.body,JSON.stringify(pending.body));
      calls.push(options);
      const next=replies.shift();if(next instanceof Error)throw next;return next;
    },
    buildDineInAutoSendJob:()=>{throw Error('legacy fallback forbidden')},
    setManualKitchenSubmitting:()=>{},pushSubmitMessage:m=>messages.push(m),localSaleLabel:(_th,en)=>en,
    setActiveOrder:o=>{ctx.activeOrder=o;ctx.portionEnrolled=true;},
    setCart:cart=>{ctx.cart=cart;},setLastCommittedCartSignature:s=>{ctx.lastCommittedCartSignature=s;},
    rememberDineInDraft:()=>{},commitDineInCashierMutation:()=>{},invalidateTableBillCache:()=>{},
    hasLocalWindowsPrintBridge:()=>false,wakeNativePrintAgent:()=>{},fetchPosTables:async()=>{},
    loadTableBillContextRef:ref(async()=>{}),
  };
  runInNewContext(actual,ctx,{timeout:1000});
  const receipt={id:order,order_no:'SYNTHETIC',status:'queued',created_at:'2026-12-24T00:00:00Z',table_id:table,
    total_amount:80,portion_revision:1,duplicate_request:true};
  return {ctx,saved,calls,messages,replies,receipt};
}
test('actual manual handler keeps exact stored request across ambiguous network then recovers once',async()=>{
  const f=uiFixture();
  f.replies.push(new Error('synthetic timeout'));
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1);assert.equal(f.saved.size,1);
  const persisted=f.saved.get(portionStorageKey(session));
  f.replies.push({ok:true,json:async()=>({data:f.receipt})});
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);assert.equal(f.calls[0].body,f.calls[1].body);
  assert.equal(f.calls[0].headers['x-idempotency-key'],f.calls[1].headers['x-idempotency-key']);
  assert.equal(JSON.parse(persisted).key,f.calls[1].headers['x-idempotency-key']);
  assert.equal(f.saved.size,0);assert.equal(f.ctx.activeOrder.id,order);
  assert.equal(f.ctx.cart[0].pos118_portion.retain,true);assert.equal(f.ctx.manualKitchenLockRef.current,false);
  await f.ctx.confirmPos118Kitchen();assert.equal(f.calls.length,2);
});
test('actual manual handler releases only known first rejection; rejects ambiguous follow-up and stays same-key',async()=>{
  const known=()=>({ok:false,status:409,json:async()=>({error:{code:'ingredient_price_changed'}})});
  const first=uiFixture();first.replies.push(known());await first.ctx.confirmPos118Kitchen();
  assert.equal(first.saved.size,0);
  const ambiguous=uiFixture();ambiguous.replies.push(new Error('synthetic timeout'));await ambiguous.ctx.confirmPos118Kitchen();
  ambiguous.replies.push(known());await ambiguous.ctx.confirmPos118Kitchen();
  assert.equal(ambiguous.saved.size,1);assert.equal(ambiguous.calls.length,2);
  assert.equal(ambiguous.calls[0].headers['x-idempotency-key'],ambiguous.calls[1].headers['x-idempotency-key']);
});
