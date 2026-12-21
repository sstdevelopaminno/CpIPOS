-- REVIEW/REHEARSAL ONLY. Do not install on PRIMARY.
-- Candidate narrower than full cashier integration: configured recipe lines,
-- dine-in/takeaway only, tax-disabled branch, unpaid cancellation only.
-- No shared order RPC replacement; exact, scoped one-use catalog trigger extension.
begin;
create table app.pos118_order_line_permits_v1(
 tx_id bigint not null, order_id uuid not null, item_id uuid not null,
 product_id uuid not null, quantity numeric not null, unit_price numeric not null,
 snapshot jsonb not null, primary key(tx_id,order_id,item_id)
);
alter table app.pos118_order_line_permits_v1 enable row level security;
revoke all on app.pos118_order_line_permits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on app.pos118_order_line_permits_v1 to service_role;

-- Preserve every byte of the current shared guard body outside the inserted branch.
-- Abort on schema drift. No generic price exception, no disabled trigger, no user GUC.
do $install$
declare original text; patched text; anchor text:=E'  if v_order_type <> \'delivery_manual\'::public.order_type then\n';
begin
 original:=pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure);
 if md5(original)<>'a5bcd4a97e6d2dc632205fe62608c595'
   or length(original)-length(replace(original,anchor,''))<>length(anchor) then
   raise exception 'POS118_CATALOG_TRIGGER_BASELINE_DRIFT';
 end if;
 patched:=replace(original,anchor,$insert$
  if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
     and coalesce(new.metadata,'{}'::jsonb) ? 'pos118_line_v1' then
    if tg_op<>'INSERT' or current_user<>'service_role' then
      raise exception 'POS118_LINE_PERMIT_REQUIRED';
    end if;
    delete from app.pos118_order_line_permits_v1 q
    where q.tx_id=txid_current() and q.order_id=new.order_id and q.item_id=new.id
      and q.product_id=new.product_id and q.quantity=new.quantity and q.unit_price=new.unit_price
      and q.snapshot=new.metadata->'pos118_line_v1'
      and exists(select 1 from public.orders o where o.id=new.order_id
        and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.device_code='POS-118'
        and o.metadata ? 'pos118_order_v1' and o.order_type in ('dine_in','takeaway'));
    if not found then raise exception 'POS118_LINE_PERMIT_REQUIRED'; end if;
    new.line_total:=round(new.unit_price*new.quantity,2);
    return new;
  end if;
$insert$||anchor);
 execute patched;
end;
$install$;

-- Once stamped, no legacy line append/replacement may alter the stock snapshot.
-- Future revision RPC requires a separate versioned, ledger-reconciled design.
create function app.pos118_guard_order_items_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare protected boolean;
begin
 if tg_op='INSERT' then
   if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
        and o.branch_id=new.branch_id and o.metadata ? 'pos118_order_v1')
      and not (new.metadata ? 'pos118_line_v1') then raise exception 'POS118_ATOMIC_APPEND_REQUIRED'; end if;
   return new;
 end if;
 if tg_op='UPDATE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
    and o.branch_id=new.branch_id and o.metadata ? 'pos118_order_v1') then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 if old.tenant_id<>'81c69db0-930a-4312-9319-80fcf61b4449'::uuid or old.branch_id<>'98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
   if tg_op='DELETE' then return old; end if; return new;
 end if;
 select exists(select 1 from public.orders o where o.id=old.order_id and o.tenant_id=old.tenant_id
   and o.branch_id=old.branch_id and o.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and o.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and o.metadata ? 'pos118_order_v1') into protected;
 if protected then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_order_items_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_order_items_v1() to service_role;
create trigger trg_pos118_guard_order_items_v1 before insert or update or delete on public.order_items
for each row execute function app.pos118_guard_order_items_v1();

create function app.pos118_guard_order_snapshot_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.metadata ? 'pos118_order_v1' then
   if tg_op='DELETE' then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
   if row(new.id,new.tenant_id,new.branch_id,new.shift_id,new.order_type,new.table_id,new.pos_session_id,new.request_id,
     new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.total_amount,new.grand_total,new.metadata->'pos118_order_v1')
    is distinct from row(old.id,old.tenant_id,old.branch_id,old.shift_id,old.order_type,old.table_id,old.pos_session_id,old.request_id,
     old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.total_amount,old.grand_total,old.metadata->'pos118_order_v1') then
      raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_order_snapshot_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_order_snapshot_v1() to service_role;
create trigger trg_pos118_guard_order_snapshot_v1 before update or delete on public.orders
for each row execute function app.pos118_guard_order_snapshot_v1();

-- Dedicated transaction, not exposed to browser. All inputs are choices or
-- expected amounts; authoritative price/stock from current locked recipe data.
create function public.pos118_create_order_v1(p_session uuid,p_request uuid,p_type text,p_table uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare
 e record; existing record; line jsonb; plan jsonb; plans jsonb:='[]'; rec record;
 p_id uuid; v_order uuid:=gen_random_uuid(); v_item uuid; v_request text;
 v_subtotal bigint:=0; v_total bigint; v_payload jsonb; v_note text;
 v_allow_negative boolean:=false; v_expected numeric; v_qty numeric; v_rev numeric;
begin
 if current_user<>'service_role' or p_session is null or p_request is null or p_type is null
   or p_type not in ('dine_in','takeaway') or (p_type='dine_in')<>(p_table is not null)
   or p_discount_satang is null or p_discount_satang<0 or p_expected_total_satang is null
   or p_expected_total_satang not between 0 and 999999999999 or jsonb_typeof(p_lines) is distinct from 'array'
   then raise exception 'POS118_ORDER_INPUT_INVALID'; end if;
 if jsonb_array_length(p_lines) not between 1 and 100 or pg_column_size(p_lines)>131072 then
   raise exception 'POS118_ORDER_INPUT_INVALID'; end if;
 for line in select value from jsonb_array_elements(p_lines) loop
   if jsonb_typeof(line) is distinct from 'object' or (select count(*) from jsonb_object_keys(line))<>5
     or jsonb_typeof(line->'product_id') is distinct from 'string'
     or (line->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(line->>'price_kind','') not in ('regular','special')
     or jsonb_typeof(line->'quantity') is distinct from 'number'
     or jsonb_typeof(line->'policy_revision') is distinct from 'number'
     or jsonb_typeof(line->'selection') is distinct from 'object' then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
   if (select count(*) from jsonb_object_keys(line->'selection'))<>2 or
      jsonb_typeof(line->'selection'->'choices') is distinct from 'array' or
      jsonb_typeof(line->'selection'->'expected_unit_satang') is distinct from 'number' then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
   v_qty:=(line->>'quantity')::numeric; v_rev:=(line->>'policy_revision')::numeric;
   v_expected:=(line->'selection'->>'expected_unit_satang')::numeric;
   if v_qty not between 1 and 999 or trunc(v_qty)<>v_qty or v_rev not between 1 and 9007199254740991
     or trunc(v_rev)<>v_rev or v_expected not between 0 and 999999999999 or trunc(v_expected)<>v_expected then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
 end loop;
 -- Pin session and exact device/shift, then validate fresh context through the
 -- same scope as quote. Product/ingredient locks serialize catalog FK inserts.
 perform 1 from public.pos_sessions s where s.id=p_session for update;
 select * into e from app.pos118_menu_scope_v1(p_session,(p_lines->0->>'product_id')::uuid,false);
 if not found then raise exception 'POS118_ORDER_SCOPE_DENIED' using errcode='42501'; end if;
 perform 1 from public.branch_devices d where d.id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid for share;
 perform 1 from public.shifts sh where sh.id=e.shift_id and sh.tenant_id=e.tenant_id and sh.branch_id=e.branch_id
   and sh.status='open' and sh.device_code='POS-118' for share;
 if not found then raise exception 'POS118_ORDER_SCOPE_DENIED' using errcode='42501'; end if;
 v_request:='pos118-v1:'||p_request::text;
 v_payload:=jsonb_build_object('order_type',p_type,'table_id',p_table,'lines',p_lines,'discount_satang',p_discount_satang,'expected_total_satang',p_expected_total_satang);
 perform pg_advisory_xact_lock(hashtextextended(e.tenant_id::text||e.branch_id::text||v_request,0));
 select o.id,o.status,o.pos_session_id,o.metadata,o.total_amount into existing from public.orders o
 where o.tenant_id=e.tenant_id and o.branch_id=e.branch_id and o.request_id=v_request;
 if found then
   if existing.pos_session_id is distinct from p_session or existing.metadata->'pos118_order_v1' is distinct from v_payload then
     raise exception 'POS118_ORDER_RETRY_CONFLICT'; end if;
   return jsonb_build_object('order_id',existing.id,'status',existing.status,'total_satang',round(existing.total_amount*100)::bigint,'duplicate_request',true);
 end if;
 if p_table is not null then
   perform 1 from public.dining_tables t where t.id=p_table and t.tenant_id=e.tenant_id and t.branch_id=e.branch_id
    and t.is_active is true and t.status not in ('disabled','reserved') for update;
   if not found then raise exception 'POS118_TABLE_UNAVAILABLE'; end if;
 end if;
 -- Lock scoped parent to prevent a new FK-backed tax/settings row while
 -- resolving absent settings; other branches never take this lock. Measure
 -- same-branch contention before activation.
 perform 1 from public.branches b where b.id=e.branch_id and b.tenant_id=e.tenant_id and b.is_active is true for update;
 if not found then raise exception 'POS118_ORDER_SCOPE_DENIED'; end if;
 perform 1 from public.tenant_tax_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id for share;
 perform 1 from public.branch_inventory_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id for share;
 -- Reviewed initial scope mirrors existing default disabled tax setting.
 -- Enabled tax settings must go through the canonical tax/discount integration, not this candidate.
 if exists(select 1 from public.tenant_tax_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id and t.is_enabled is true) then
   raise exception 'POS118_TAX_INTEGRATION_REQUIRED'; end if;
 perform 1 from public.products p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id
   and p.id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by p.id for update;
 perform 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
   and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by r.id for share;
 perform 1 from public.ingredients i where i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
   and i.id in(select r.ingredient_id from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
     and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x)) order by i.id for update;
 perform 1 from public.pos118_menu_choice_policies q where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
   and q.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by q.product_id for share;
 perform 1 from public.pos118_custom_ingredient_prices q where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
   and q.ingredient_id in(select r.ingredient_id from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
     and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x)) order by q.ingredient_id for share;
 for line in select value from jsonb_array_elements(p_lines) loop
   p_id:=(line->>'product_id')::uuid;
   plan:=app.pos118_menu_line_plan_v1(p_session,p_id,p_type,line->>'price_kind',(line->>'quantity')::integer,
     line->'selection'->'choices',(line->'selection'->>'expected_unit_satang')::bigint,(line->>'policy_revision')::bigint);
   v_subtotal:=v_subtotal+(plan->>'line_total_satang')::bigint;
   if v_subtotal>999999999999 then raise exception 'POS118_ORDER_TOTAL_RANGE'; end if;
   plans:=plans||jsonb_build_array(plan);
 end loop;
 v_total:=v_subtotal-p_discount_satang;
 if v_total<0 or v_total<>p_expected_total_satang then raise exception 'POS118_ORDER_TOTAL_CHANGED'; end if;
 insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,table_id,subtotal,discount_amount,gp_amount,
   tax_total,total_amount,grand_total,status,created_by,request_id,device_code,cashier_user_id,pos_session_id,metadata)
 values(v_order,e.tenant_id,e.branch_id,e.shift_id,'POS118-'||v_order::text,p_type::public.order_type,'walk_home',p_table,
   v_subtotal/100.0,p_discount_satang/100.0,0,0,v_total/100.0,v_total/100.0,'queued',e.user_id,v_request,'POS-118',e.user_id,p_session,
   jsonb_build_object('pos118_order_v1',v_payload));
 for plan in select value from jsonb_array_elements(plans) loop
   v_item:=gen_random_uuid(); p_id:=(plan->>'product_id')::uuid;
   select string_agg((x->>'name')||case when (x->>'quantity')::integer>1 then ' x'||(x->>'quantity') else '' end,', ' order by ord)
     into v_note from jsonb_array_elements(plan->'choices') with ordinality as s(x,ord);
   insert into app.pos118_order_line_permits_v1 values(txid_current(),v_order,v_item,p_id,(plan->>'quantity')::numeric,
     (plan->>'unit_satang')::numeric/100,plan);
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata)
   select v_item,e.tenant_id,e.branch_id,v_order,p.id,(plan->>'quantity')::numeric,(plan->>'unit_satang')::numeric/100,
     (plan->>'line_total_satang')::numeric/100,v_note,p.name,jsonb_build_object('pos118_line_v1',plan)
   from public.products p where p.id=p_id and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id;
   if not found or exists(select 1 from app.pos118_order_line_permits_v1 q where q.tx_id=txid_current() and q.item_id=v_item)
     then raise exception 'POS118_LINE_PERMIT_NOT_CONSUMED'; end if;
 end loop;
 select coalesce((select s.allow_negative_stock from public.branch_inventory_settings s where s.tenant_id=e.tenant_id and s.branch_id=e.branch_id),false) into v_allow_negative;
 for rec in select (r->>'ingredient_id')::uuid id,sum((r->>'required_quantity')::numeric) qty
   from jsonb_array_elements(plans) p cross join lateral jsonb_array_elements(p->'stock_requirements') r group by 1 order by 1 loop
   update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-rec.qty,0)
   where i.id=rec.id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
     and (v_allow_negative or i.quantity_on_hand>=rec.qty);
   if not found then raise exception 'POS118_INSUFFICIENT_STOCK'; end if;
   insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
   values(e.tenant_id,e.branch_id,rec.id,'sale_deduction',-rec.qty,'POS118 immutable selection deduction','orders',v_order,e.user_id,
     'pos118-deduct:'||v_order::text||':'||rec.id::text);
 end loop;
 return jsonb_build_object('order_id',v_order,'status','queued','total_satang',v_total,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_create_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_create_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) to service_role;
-- Candidate adapter for one exact cash tender. Real payments must still retain
-- canonical permission, cash received/change, transfer verification and printing path.
create function public.pos118_cash_pay_v1(p_session uuid,p_order uuid,p_request uuid,p_paid_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare o record; e record; v record; item_id uuid; expected bigint; paid numeric;
begin
 if current_user<>'service_role' or p_request is null or p_paid_satang is null or p_paid_satang<=0 then raise exception 'POS118_PAYMENT_INVALID'; end if;
 select * into o from public.orders where id=p_order and tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
  and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and device_code='POS-118'
  and pos_session_id=p_session and metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_PAYMENT_SCOPE_DENIED'; end if;
 select product_id into item_id from public.order_items where order_id=o.id and tenant_id=o.tenant_id and branch_id=o.branch_id order by id limit 1;
 select * into e from app.pos118_menu_scope_v1(p_session,item_id,false);
 if not found or e.shift_id<>o.shift_id or not exists(select 1 from public.shifts sh where sh.id=e.shift_id and sh.status='open' and sh.device_code='POS-118') then
   raise exception 'POS118_PAYMENT_SCOPE_DENIED'; end if;
 expected:=round(o.grand_total*100)::bigint;
 if p_paid_satang<>expected or o.total_amount<>o.grand_total then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 select coalesce(sum(p.amount),0) into paid from public.payments p where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id;
 if paid<>0 and paid*100<>expected then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 select * into v from app.complete_pos_payment_tx(o.tenant_id,o.branch_id,o.id,e.user_id,
   jsonb_build_array(jsonb_build_object('method','cash','amount',p_paid_satang/100.0)), 'pos118-cash:'||p_request::text);
 if v.total_paid*100<>expected or v.order_status<>'completed' then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 return jsonb_build_object('order_id',o.id,'total_satang',expected,'paid_satang',round(v.total_paid*100)::bigint,'status',v.order_status,'duplicate_request',v.duplicate_request);
end;
$fn$;
revoke all on function public.pos118_cash_pay_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cash_pay_v1(uuid,uuid,uuid,bigint) to service_role;

-- Unpaid queued cancellation only; paid refunds and revised bills stay blocked.
create function public.pos118_unpaid_void_v1(p_session uuid,p_order uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare o record; e record; v record; item_id uuid;
begin
 if current_user<>'service_role' then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 select * into o from public.orders where id=p_order and tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and device_code='POS-118'
   and metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 select product_id into item_id from public.order_items where order_id=o.id and tenant_id=o.tenant_id and branch_id=o.branch_id order by id limit 1;
 select * into e from app.pos118_menu_scope_v1(p_session,item_id,true);
 if not found or e.shift_id<>o.shift_id or not exists(select 1 from public.shifts sh where sh.id=e.shift_id and sh.status='open' and sh.device_code='POS-118') then
   raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 if o.status not in ('queued','cancelled') or coalesce(o.paid_total,0)<>0 or exists(select 1 from public.payments p
   where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id) then raise exception 'POS118_REFUND_INTEGRATION_REQUIRED'; end if;
 select * into v from app.void_order_and_restore_stock_tx(o.tenant_id,o.branch_id,o.id,e.user_id,'POS118 unpaid bill cancellation',false);
 return jsonb_build_object('order_id',o.id,'already_cancelled',v.already_cancelled,'restored_ingredient_count',v.restored_ingredient_count,'restored_quantity',v.restored_quantity);
end;
$fn$;
revoke all on function public.pos118_unpaid_void_v1(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_unpaid_void_v1(uuid,uuid) to service_role;
commit;
