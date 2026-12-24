\set ON_ERROR_STOP on
-- Disposable synthetic database only: production data must never be used.
create schema app;
create role anon;
create role authenticated;
create role service_role;
create table public.dining_tables(id uuid primary key, tenant_id uuid, branch_id uuid,status text,is_active boolean);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,status text,updated_at timestamptz,grand_total numeric,paid_total numeric);
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,closed_at timestamptz,opened_at timestamptz,metadata jsonb);
create table public.order_items(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid);
\ir ../../../supabase/migrations/20260818053044_table_order_concurrency_payment_lock_hardening.sql
\ir 20261225_pos118_checkout_method_transaction.sql
do $$
declare t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
tab uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
other uuid:=gen_random_uuid(); m jsonb; marker jsonb; rec record;
begin
insert into public.dining_tables values(tab,t,b,'ordering',true);
insert into public.orders values(o,t,b,tab,'queued','2026-12-25 00:00:00+00',100,0);
insert into public.table_bill_sessions values(s,t,b,tab,o,'ordering',null,now(),'{}');
select * into strict rec from public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'bank_transfer');
select metadata into m from public.table_bill_sessions where id=s;
marker:=m->'pos118_qr_checkout';
assert rec.status='pending_payment' and marker->>'method'='bank_transfer';
assert marker->>'lock_revision'=m->>'payment_lock_updated_at' and (marker->>'total')::numeric=100;
assert marker->>'order_id'=o::text;
perform public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'cash');
assert (select metadata->'pos118_qr_checkout'->>'method' from public.table_bill_sessions where id=s)='cash';
perform public.set_table_payment_lock_tx(t,b,tab,o,false);
assert (select status from public.table_bill_sessions where id=s)='ordering';
begin
  perform public.pos118_set_payment_method_lock_tx(t,other,tab,o,true,'bank_transfer');
  raise exception 'FAIL foreign branch permitted';
exception when others then if sqlerrm<>'POS118_CHECKOUT_SCOPE_MISMATCH' then raise; end if; end;
begin
  perform public.pos118_set_payment_method_lock_tx(other,b,tab,o,true,'bank_transfer');
  raise exception 'FAIL foreign tenant permitted';
exception when others then if sqlerrm<>'POS118_CHECKOUT_SCOPE_MISMATCH' then raise; end if; end;
assert (select status from public.table_bill_sessions where id=s)='ordering';
assert (select paid_total=0 and grand_total=100 and status='queued' from public.orders where id=o);
update public.orders set grand_total=0 where id=o;
perform public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'cash');
assert (select status='pending_payment' and not(metadata?'pos118_qr_checkout') from public.table_bill_sessions where id=s);
update public.orders set grand_total=100,paid_total=10 where id=o;
perform public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'bank_transfer');
assert (select status='pending_payment' and not(metadata?'pos118_qr_checkout') from public.table_bill_sessions where id=s);
assert not has_function_privilege('anon','public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text)','EXECUTE');
assert not has_function_privilege('authenticated','public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text)','EXECUTE');
assert has_function_privilege('service_role','public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text)','EXECUTE');
raise notice 'PASS scoped cashier lock; safe zero/partial payment; cross tenant/branch denial; no order mutation';
end $$;
