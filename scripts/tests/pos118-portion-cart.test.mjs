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
