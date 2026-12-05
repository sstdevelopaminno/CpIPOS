-- Disposable UAT candidate only; not a Production migration.
do $$begin if not (current_database()='rw_warehouse_test' or (current_database()='rw_cash_auth_test' and (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is not distinct from 'rw-cash-auth-disposable-v1')) or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create function public.rw_normalize_price_tiers_candidate(p_tiers jsonb,p_retail numeric)
returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog,public as $tiers$
declare item jsonb; n numeric; price numeric; prev_n numeric:=0; prev_price numeric:=p_retail; result jsonb:='[]';
begin
 if p_retail is null or p_retail<>trunc(p_retail) or p_retail not between 1 and 999999999999 or jsonb_typeof(p_tiers) is distinct from 'array' then raise exception 'RW_INVALID_TIERS';end if;
 if jsonb_array_length(p_tiers)>8 then raise exception 'RW_INVALID_TIERS';end if;
 for item in select value from jsonb_array_elements(p_tiers) loop
  if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['minBaseUnits','unitPriceSatang']) or item-array['minBaseUnits','unitPriceSatang']<>'{}'::jsonb or jsonb_typeof(item->'minBaseUnits') is distinct from 'number' or jsonb_typeof(item->'unitPriceSatang') is distinct from 'number' then raise exception 'RW_INVALID_TIERS';end if;
  n:=(item->>'minBaseUnits')::numeric;price:=(item->>'unitPriceSatang')::numeric;
  if n<>trunc(n) or n not between 1 and 999999999 or price<>trunc(price) or price not between 1 and p_retail then raise exception 'RW_INVALID_TIERS';end if;
 end loop;
 for item in select value from jsonb_array_elements(p_tiers) order by (value->>'minBaseUnits')::numeric loop
  n:=(item->>'minBaseUnits')::numeric;price:=(item->>'unitPriceSatang')::numeric;
  if n<=prev_n or price>prev_price then raise exception 'RW_INVALID_TIERS';end if;
  result:=result||jsonb_build_array(jsonb_build_object('minBaseUnits',n::bigint,'unitPriceSatang',price::bigint));prev_n:=n;prev_price:=price;
 end loop;
 return result;
end $tiers$;
create function public.rw_catalog_price_tiers_save_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_revision timestamptz,p_pack bigint,p_carton bigint,p_tiers jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $save$
declare p public.products%rowtype; tiers jsonb; m jsonb; rev timestamptz;
begin
 if current_database()<>'rw_warehouse_test' or current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 -- Until the native writer consumes versioned tiers, do not configure them in a database with that writer installed.
 if exists(select 1 from pg_proc f join pg_namespace n on n.oid=f.pronamespace where n.nspname='public' and f.proname in ('rw_checkout_cash_v1','rw_canonical_create_test','rw_canonical_cash_checkout_test','rw_canonical_tender_checkout_test')) then raise exception 'RW_TIER_NATIVE_WRITER_NOT_READY';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_revision is null or (p_pack is not null and p_pack not between 1 and 999999999) or (p_carton is not null and p_carton not between 1 and 999999999) then raise exception 'RW_INVALID_TIERS';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into p from public.products where tenant_id=p_tenant and branch_id=p_branch and id=p_product and is_active and deleted_at is null for update;
 if not found or p.updated_at is distinct from p_revision then raise exception 'RW_PRICE_CONFLICT';end if;
 if p.sku is null or p.sku !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' or exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and upper(sku)=p.sku and id<>p.id) then raise exception 'RW_INVALID_SKU';end if;
 tiers:=public.rw_normalize_price_tiers_candidate(p_tiers,p.price*100);
 if p.metadata is not null and jsonb_typeof(p.metadata)<>'object' then raise exception 'RW_INVALID_TIERS';end if;
 -- Legacy fields are display compatibility only; versioned tiers govern the UAT quote.
 m:=coalesce(p.metadata,'{}')||jsonb_build_object('rw_price_tiers_v1',tiers,'rw_wholesale_price',(tiers->0->>'unitPriceSatang')::numeric/100,'rw_wholesale_min_pieces',(tiers->0->>'minBaseUnits')::bigint,'rw_pack_pieces',p_pack,'rw_carton_pieces',p_carton);
 update public.products set metadata=m,updated_at=greatest(clock_timestamp(),p.updated_at+interval '1 microsecond') where id=p.id and tenant_id=p_tenant and branch_id=p_branch and updated_at=p_revision returning updated_at into rev;
 if not found or rev<=p_revision then raise exception 'RW_PRICE_CONFLICT';end if;
 return jsonb_build_object('id',p.id,'revision',rev,'tiers',tiers,'checkoutEnabled',false);
end $save$;
create function public.rw_assert_versioned_tier_projection_candidate(p_retail numeric,p_metadata jsonb)
returns void language plpgsql immutable security invoker set search_path=pg_catalog,public as $projection$
declare tiers jsonb; first_tier jsonb; k text; n numeric;
begin
 tiers:=public.rw_normalize_price_tiers_candidate(p_metadata->'rw_price_tiers_v1',p_retail);
 foreach k in array array['rw_pack_pieces','rw_carton_pieces'] loop
  if jsonb_typeof(p_metadata->k)='null' then continue;end if;
  if jsonb_typeof(p_metadata->k) is distinct from 'number' then raise exception 'RW_INVALID_TIERS';end if;
  n:=(p_metadata->>k)::numeric;
  if n<>trunc(n) or n not between 1 and 999999999 then raise exception 'RW_INVALID_TIERS';end if;
 end loop;
 first_tier:=tiers->0;
 if first_tier is null then
  if jsonb_typeof(p_metadata->'rw_wholesale_price') is distinct from 'null' or jsonb_typeof(p_metadata->'rw_wholesale_min_pieces') is distinct from 'null' then raise exception 'RW_INVALID_TIERS';end if;
 else
  if jsonb_typeof(p_metadata->'rw_wholesale_price') is distinct from 'number' or jsonb_typeof(p_metadata->'rw_wholesale_min_pieces') is distinct from 'number' then raise exception 'RW_INVALID_TIERS';end if;
  if (p_metadata->>'rw_wholesale_price')::numeric*100<>(first_tier->>'unitPriceSatang')::numeric or (p_metadata->>'rw_wholesale_min_pieces')::numeric<>(first_tier->>'minBaseUnits')::numeric then raise exception 'RW_INVALID_TIERS';end if;
 end if;
end $projection$;
revoke all on function public.rw_assert_versioned_tier_projection_candidate(numeric,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rw_assert_versioned_tier_projection_candidate(numeric,jsonb) to service_role;
create function public.rw_quote_price_tiers_candidate(p_retail numeric,p_metadata jsonb,p_unit text,p_quantity bigint,p_mode text)
returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog,public as $quote$
declare tiers jsonb; mult numeric:=1; base numeric; price numeric:=p_retail; threshold numeric; item jsonb; k text;
begin
 perform public.rw_assert_versioned_tier_projection_candidate(p_retail,p_metadata);
 tiers:=public.rw_normalize_price_tiers_candidate(p_metadata->'rw_price_tiers_v1',p_retail);
 if p_mode is null or p_mode not in ('retail','wholesale') or p_unit is null or p_unit not in ('piece','pack','carton') or p_quantity is null or p_quantity not between 1 and 999999999 then raise exception 'RW_INVALID_TIERS';end if;
 if p_unit<>'piece' then
  k:=case when p_unit='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end;
  if jsonb_typeof(p_metadata->k) is distinct from 'number' then raise exception 'RW_INVALID_TIERS';end if;
  mult:=(p_metadata->>k)::numeric;
 end if;
 if mult<>trunc(mult) or mult not between 1 and 999999999 then raise exception 'RW_INVALID_TIERS';end if;
 base:=p_quantity*mult;
 if base>999999999 then raise exception 'RW_INVALID_TIERS';end if;
 if p_mode='wholesale' then
  for item in select value from jsonb_array_elements(tiers) loop
   if (item->>'minBaseUnits')::numeric<=base then threshold:=(item->>'minBaseUnits')::numeric;price:=(item->>'unitPriceSatang')::numeric;end if;
  end loop;
 end if;
 if base*price>999999999999 then raise exception 'RW_INVALID_TIERS';end if;
 return jsonb_build_object('baseQuantity',base,'unitPriceSatang',price,'lineTotalSatang',base*price,'appliedTier',threshold);
end $quote$;
revoke all on function public.rw_normalize_price_tiers_candidate(jsonb,numeric),public.rw_catalog_price_tiers_save_candidate(uuid,uuid,uuid,uuid,timestamptz,bigint,bigint,jsonb),public.rw_quote_price_tiers_candidate(numeric,jsonb,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_normalize_price_tiers_candidate(jsonb,numeric),public.rw_catalog_price_tiers_save_candidate(uuid,uuid,uuid,uuid,timestamptz,bigint,bigint,jsonb),public.rw_quote_price_tiers_candidate(numeric,jsonb,text,bigint,text) to service_role;
