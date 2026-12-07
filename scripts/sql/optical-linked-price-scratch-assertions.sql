-- Synthetic scratch only, after the existing stock and payment fixtures.
\set ON_ERROR_STOP on
alter table public.products add column if not exists updated_at timestamptz not null default now();
\ir ../../supabase/proposals/optical-linked-price-atomic-v1.sql
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';
 b uuid:='00000000-0000-4000-8000-000000000011';
 a uuid:='00000000-0000-4000-8000-000000000101';
 p uuid:='00000000-0000-4000-8000-000000000201';
 pt timestamptz;bt timestamptz;qty int;
begin
 select updated_at into pt from public.products where id=p;
 select updated_at,on_hand into bt,qty from public.optical_stock_bins where product_id=p;
 if has_function_privilege('authenticated','public.optical_edit_linked_price_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text)','EXECUTE')
 or has_function_privilege('anon','public.optical_edit_linked_price_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text)','EXECUTE') then raise exception 'unsafe grants';end if;
 begin
  perform public.optical_edit_linked_price_v1(t,b,a,p,pt,bt,1250,'synthetic reserved');
  raise exception 'reserved edit permitted';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_CONFLICT' then raise;end if;end;
 update public.optical_stock_bins set reserved=0 where product_id=p;
 begin
  perform public.optical_edit_linked_price_v1(t,b,a,p,pt,bt,1250,'synthetic queued');
  raise exception 'queued edit permitted';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_CONFLICT' then raise;end if;end;
 update public.orders set status='cancelled' where tenant_id=t and status='queued';
 select updated_at into bt from public.optical_stock_bins where product_id=p;
 begin
  perform public.optical_edit_linked_price_v1(t,b,'00000000-0000-4000-8000-000000000102',p,pt,bt,1250,'synthetic foreign actor');
  raise exception 'foreign actor permitted';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_FORBIDDEN' then raise;end if;end;
 if not public.optical_edit_linked_price_v1(t,b,a,p,pt,bt,1250,'synthetic price change') then raise exception 'edit failed';end if;
 if (select price from public.products where id=p)<>1250 or
 (select unit_price from public.optical_stock_bins where product_id=p)<>1250 or
 (select on_hand from public.optical_stock_bins where product_id=p)<>qty or
 (select count(*) from public.payments)<>1 or
 (select count(*) from public.audit_logs where action='optical_linked_price_edited')<>1 then raise exception 'atomic price invariant failed';end if;
 begin
  perform public.optical_edit_linked_price_v1(t,b,a,p,pt,bt,1500,'synthetic stale');
  raise exception 'stale edit permitted';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_CONFLICT' then raise;end if;end;
 if (select price from public.products where id=p)<>1250 then raise exception 'stale write';end if;
end $$;
select 'optical_linked_price_scratch_passed' as result;
