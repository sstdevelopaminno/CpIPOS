-- Disposable, marked clone only. Must be run inside rollback transaction.
-- Native VAT writer variant retains order, payment, stock and authorization code.
-- 10% cap is a FIXTURE policy, not a production commercial decision.
\ir rw-cash-vat-writer-fixture.sql
\ir rw-multi-tier-pricing-candidate.sql
\ir rw-promotion-persistence-candidate.sql
create table app.rw_promotion_intent_fixture(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,member_id uuid,promotion_revision integer not null check(promotion_revision>0),
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict);
create table app.rw_promotion_snapshot_fixture(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,context jsonb not null,lines jsonb not null,snapshot_hash text not null,
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes on delete restrict,
 foreign key(tenant_id,branch_id,request_id) references app.rw_promotion_intent_fixture on delete restrict);
alter table app.rw_promotion_intent_fixture enable row level security;
alter table app.rw_promotion_snapshot_fixture enable row level security;
revoke all on app.rw_promotion_intent_fixture,app.rw_promotion_snapshot_fixture from public,anon,authenticated,service_role;
create function app.rw_promotion_immutable_fixture() returns trigger language plpgsql set search_path=pg_catalog as $$begin raise exception 'RW_PROMOTION_IMMUTABLE';end$$;
create trigger rw_promo_intent_immutable before update or delete on app.rw_promotion_intent_fixture for each row execute function app.rw_promotion_immutable_fixture();
create trigger rw_promo_snapshot_immutable before update or delete on app.rw_promotion_snapshot_fixture for each row execute function app.rw_promotion_immutable_fixture();
create function app.rw_register_promotion_intent_fixture(t uuid,b uuid,a uuid,s uuid,r uuid,lines jsonb,expected bigint,received bigint,mode text,policy uuid,policy_revision text,member uuid,promo_revision integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app as $register$
declare x jsonb;old app.rw_promotion_intent_fixture%rowtype;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if promo_revision is null or promo_revision<1 then raise exception 'RW_PROMOTION_CONFLICT';end if;
 x:=public.rw_cash_register_intent_v1(t,b,a,s,r,lines,expected,received,mode,policy,policy_revision);
 select * into old from app.rw_promotion_intent_fixture where tenant_id=t and branch_id=b and request_id=r;
 if found then
  if old.member_id is distinct from member or old.promotion_revision<>promo_revision then raise exception 'RW_PROMOTION_INTENT_CONFLICT';end if;
 elsif x->>'duplicate'='true' then raise exception 'RW_PROMOTION_INTENT_CONFLICT';
 else insert into app.rw_promotion_intent_fixture values(t,b,r,member,promo_revision);end if;
 return x;
end $register$;
revoke all on function app.rw_register_promotion_intent_fixture(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text,uuid,integer) from public,anon,authenticated,service_role;
create function app.rw_promotion_line_fixture(rules jsonb,pid uuid,gid text,mode text,base numeric,price numeric,asof timestamptz)
returns jsonb language sql immutable security invoker set search_path=pg_catalog as $line$
 with eligible as (
 select v,case v->'benefit'->>'kind' when 'unit_price' then base*(price-(v->'benefit'->>'unitMinor')::numeric) else round(base*price*(v->'benefit'->>'bps')::numeric/10000) end saving
 from jsonb_array_elements(rules) v where v->>'productId'=pid::text and (v->>'groupId' is null or v->>'groupId'=gid)
 and v->>'mode' in ('both',mode) and (v->>'minimumBaseUnits')::numeric<=base and (v->>'startsAt')::timestamptz<=asof and asof<(v->>'endsAt')::timestamptz
 ),winner as (select * from eligible where saving>0 and saving<base*price order by (v->>'priority')::numeric desc,saving desc,(v->>'id') collate "C" limit 1)
 select coalesce((select jsonb_build_object('rule',v,'discountMinor',saving) from winner),'{"rule":null,"discountMinor":0}'::jsonb)
$line$;
create function app.rw_promotion_fiscal_fixture(p_lines jsonb,p_rate integer,p_policy uuid,p_revision text)
returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog as $f$
declare gross numeric;discount numeric;net numeric;tax numeric;details jsonb;
begin
 select sum((x->>'gross')::numeric),sum((x->>'discount')::numeric) into gross,discount from jsonb_array_elements(p_lines) x;
 net:=gross-discount;
 if p_rate not between 0 and 10000 or gross not between 1 and 999999999999 or net not between 1 and gross or exists(select 1 from jsonb_array_elements(p_lines) x where (x->>'discount')::numeric not between 0 and (x->>'gross')::numeric-1) then raise exception 'RW_PROMOTION_FISCAL_INVALID';end if;
 tax:=round(net*p_rate/10000);
 if net+tax>999999999999 then raise exception 'RW_LIVE_AMOUNT_OVERFLOW';end if;
 with raw as (select x->>'id' id,(x->>'gross')::numeric g,(x->>'discount')::numeric d from jsonb_array_elements(p_lines) x),
 weights as (select *,floor(tax*(g-d)/net) share,row_number() over(order by mod(tax*(g-d),net) desc,id collate "C") rank from raw),
 allocated as (select *,share+case when rank<=tax-sum(share) over() then 1 else 0 end v from weights)
 select jsonb_agg(jsonb_build_object('id',id,'grossMinor',g,'lineDiscountMinor',d,'billDiscountMinor',0,'netBeforeTaxMinor',g-d,'vatMinor',v,'grandTotalMinor',g-d+v) order by id collate "C") into details from allocated;
 return jsonb_build_object('policyId',p_policy,'revision',p_revision,'vat',jsonb_build_object('mode',case when p_rate=0 then 'disabled' else 'exclusive' end,'rateBps',p_rate),'subtotalMinor',gross,'lineDiscountMinor',discount,'billDiscountMinor',0,'discountMinor',discount,'discountedMinor',net,'taxableBaseMinor',case when p_rate=0 then 0 else net end,'netBeforeTaxMinor',net,'vatMinor',tax,'grandTotalMinor',net+tax,'canonicalSubtotalMinor',gross,'canonicalDiscountMinor',discount,'lines',details);
end $f$;
create function app.rw_promotion_fiscal_matches_fixture(q public.rw_checkout_quotes)
returns boolean language plpgsql stable security invoker set search_path=pg_catalog,public,app as $match$
declare bind app.rw_promotion_intent_fixture%rowtype;snap app.rw_promotion_snapshot_fixture%rowtype;lines jsonb;expected jsonb;
begin
 select * into bind from app.rw_promotion_intent_fixture where tenant_id=q.tenant_id and branch_id=q.branch_id and request_id=q.request_id;
 if not found then return app.rw_fixture_fiscal_matches_v1(q);end if;
 select * into snap from app.rw_promotion_snapshot_fixture where tenant_id=q.tenant_id and branch_id=q.branch_id and request_id=q.request_id;
 if not found or snap.context->'memberId' is distinct from coalesce(to_jsonb(bind.member_id),'null'::jsonb) or (snap.context->>'revision')::integer<>bind.promotion_revision or snap.snapshot_hash<>encode(sha256(convert_to(jsonb_build_array(snap.context,snap.lines)::text,'UTF8')),'hex') then return false;end if;
 select jsonb_agg(jsonb_build_object('id',l.product_id,'gross',l.gross_minor,'discount',l.line_discount_minor) order by l.product_id) into lines from public.rw_checkout_quote_lines l where l.tenant_id=q.tenant_id and l.branch_id=q.branch_id and l.request_id=q.request_id;
 expected:=app.rw_promotion_fiscal_fixture(lines,q.rate_bps,q.policy_id,q.policy_revision);
 return q.fiscal_snapshot=expected and q.gross_minor=(expected->>'subtotalMinor')::numeric and q.discount_minor=(expected->>'discountMinor')::numeric and q.net_minor=(expected->>'netBeforeTaxMinor')::numeric and q.vat_minor=(expected->>'vatMinor')::numeric and q.payable_minor=(expected->>'grandTotalMinor')::numeric and q.vat_mode=expected->'vat'->>'mode'
 and jsonb_array_length(snap.lines)=jsonb_array_length(lines)
 and not exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=q.tenant_id and l.branch_id=q.branch_id and l.request_id=q.request_id and (l.bill_discount_minor<>0 or l.net_minor<>l.gross_minor-l.line_discount_minor or not exists(select 1 from jsonb_array_elements(expected->'lines') x where x->>'id'=l.product_id::text and (x->>'vatMinor')::numeric=l.vat_minor and (x->>'grandTotalMinor')::numeric=l.payable_minor) or not exists(select 1 from jsonb_array_elements(snap.lines) x where x->>'productId'=l.product_id::text and (x->>'baseQuantity')::numeric=l.base_quantity and (x->>'unitMinor')::numeric=l.unit_minor and (x->>'grossMinor')::numeric=l.gross_minor and (x->>'discountMinor')::numeric=l.line_discount_minor)));
exception when others then return false;
end $match$;
revoke all on function app.rw_promotion_immutable_fixture(),app.rw_promotion_line_fixture(jsonb,uuid,text,text,numeric,numeric,timestamptz),app.rw_promotion_fiscal_fixture(jsonb,integer,uuid,text),app.rw_promotion_fiscal_matches_fixture(public.rw_checkout_quotes) from public,anon,authenticated,service_role;

create or replace function public.rw_checkout_cash_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_lines jsonb,p_expected_minor bigint,p_received_minor bigint,p_price_mode text,p_policy uuid,p_policy_revision text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $writer$
declare s public.pos_sessions%rowtype;rel public.rw_checkout_release%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 p public.products%rowtype;stock public.ingredients%rowtype;tax public.tenant_tax_settings%rowtype;recipe public.recipes%rowtype;
 item jsonb;pid uuid;qty numeric;mult numeric;base numeric;retail numeric;wholesale numeric;minimum numeric;selected numeric;
 promo_context jsonb;promo_line jsonb;promo_details jsonb:='[]';promo_discount numeric:=0;line_discount numeric;binding app.rw_promotion_intent_fixture%rowtype;promo_asof timestamptz;gid text;cfg public.rw_promotion_config_candidate%rowtype;
 cost numeric;gross numeric:=0;vat_amount numeric;due numeric;rate int;vm text;prepared jsonb:='[]';canonical jsonb:='[]';fiscal_lines jsonb:='[]';items jsonb:='[]';seller jsonb;fiscal jsonb;tender jsonb;
 k text:='rw-live:'||p_request::text;group_key text:='rw-live-cash:'||p_request::text;h text;oid uuid;created record;paid record;line_count int;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 -- Fixture only; all original scope checks retained.
 if p_tenant is null or p_branch is null or p_actor is null or p_session is null or p_request is null or p_policy is null or p_policy_revision is null or p_price_mode is null or p_price_mode not in ('retail','wholesale') or p_expected_minor is null or p_received_minor is null or p_expected_minor not between 1 and 999999999999 or p_received_minor not between p_expected_minor and 999999999999 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_LIVE_INVALID_REQUEST';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'RW_LIVE_INVALID_REQUEST';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 select * into rel from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch for share;
 if not found or not rel.checkout_enabled or not rel.payment_enabled or rel.document_enabled or rel.print_enabled then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 -- Lock the existing tenant key before contract reads. The verified live
 -- contract FK requires a key-share lock on this tenant for new inserts.
 -- Existing contract/role/scope mutations must also wait on the rows below.
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_LIVE_TENANT_DENIED';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_LIVE_BRANCH_DENIED';end if;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 -- Existing helper accepts trial and uses transaction-start now(). For a
 -- Primary cash sale require exactly one currently active paid contract.
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))
 then raise exception 'RW_LIVE_CONTRACT_DENIED';end if;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null for share;
 if not found then raise exception 'RW_LIVE_DATA_HOME_DENIED';end if;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' for share;
 if not found then raise exception 'RW_LIVE_NOT_ENROLLED';end if;
 select * into s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and status='active' and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found or s.role not in ('owner','manager') or s.device_id is null or s.shift_id is null or coalesce(btrim(s.device_code),'')='' then raise exception 'RW_LIVE_SESSION_DENIED';end if;
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role::text=s.role for share;
 if not found or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1 then raise exception 'RW_LIVE_ROLE_DENIED';end if;
 perform 1 from public.users_profiles where id=p_actor and is_active for share;
 if not found then raise exception 'RW_LIVE_ACTOR_DENIED';end if;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch and device_code=s.device_code and status='active' and is_active and not is_locked for share;
 if not found then raise exception 'RW_LIVE_DEVICE_DENIED';end if;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 if (select count(*) from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1 or not exists(select 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and ((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id))) then raise exception 'RW_LIVE_DEVICE_SCOPE_DENIED';end if;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch and device_code=s.device_code and status='open' for share;
 if not found then raise exception 'RW_LIVE_SHIFT_DENIED';end if;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>clock_timestamp() for share;
 if not found then raise exception 'RW_LIVE_SUBSCRIPTION_DENIED';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(p_tenant,p_branch,p_actor,p_session,s.device_id,s.shift_id,p_request,p_lines,p_expected_minor,p_received_minor,p_price_mode,p_policy,p_policy_revision)::text,'UTF8')),'hex');
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  select * into strict t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
  if q.request_hash<>h or q.actor_id<>p_actor or q.session_id<>p_session or q.device_id<>s.device_id or q.shift_id<>s.shift_id or q.payable_minor<>p_expected_minor or t.cash_minor<>p_expected_minor or t.received_minor<>p_received_minor or t.transfer_minor<>0 then raise exception 'RW_LIVE_REPLAY_CONFLICT';end if;
  tender:=jsonb_build_object('cashReceivedMinor',p_received_minor,'changeMinor',p_received_minor-p_expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',p_expected_minor)));
  if q.payload is distinct from p_lines or q.price_mode<>p_price_mode or q.policy_id<>p_policy or q.policy_revision<>p_policy_revision
  or not app.rw_promotion_fiscal_matches_fixture(q)
  or t.payment_group_key<>group_key or t.change_minor<>p_received_minor-p_expected_minor or t.snapshot is distinct from tender or t.tender_hash<>encode(sha256(convert_to(tender::text,'UTF8')),'hex')
  or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.buyer_snapshot is null and x.identity_hash=encode(sha256(convert_to(jsonb_build_array(x.seller_snapshot,x.buyer_snapshot,x.item_snapshot)::text,'UTF8')),'hex'))
  then raise exception 'RW_LIVE_REPLAY_RECONCILIATION';end if;
  oid:=q.order_id;
  if not exists(select 1 from public.orders o where o.id=oid and o.tenant_id=p_tenant and o.branch_id=p_branch and o.request_id=k and o.status='completed' and o.pos_session_id=p_session and o.cashier_user_id=p_actor and o.shift_id=s.shift_id and o.grand_total*100=p_expected_minor and o.paid_total*100=p_expected_minor and o.tax_total*100=q.vat_minor and o.subtotal*100=q.gross_minor and o.discount_amount*100=q.discount_minor and o.cash_received*100=p_received_minor and o.change_amount*100=p_received_minor-p_expected_minor and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot)
   or (select count(*) from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid)<>1
   or not exists(select 1 from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid and x.method='cash' and x.amount*100=p_expected_minor and x.request_group_id=group_key and x.pos_session_id=p_session and x.shift_id=s.shift_id and x.status='paid')
   or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)
   or (select count(*) from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)<>jsonb_array_length(p_lines)
   or (select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid)<>jsonb_array_length(p_lines)
   or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=oid and x.movement_type='sale_deduction')<>jsonb_array_length(p_lines)
   or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and
    ((select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid and x.product_id=l.product_id and x.quantity=l.base_quantity and x.unit_price*100=l.unit_minor and x.line_total*100=l.gross_minor)<>1
     or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=oid and x.ingredient_id=l.ingredient_id and x.movement_type='sale_deduction' and x.quantity_delta=-l.base_quantity)<>1))
  then raise exception 'RW_LIVE_REPLAY_RECONCILIATION';end if;
  if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
  return jsonb_build_object('requestId',p_request,'orderId',oid,'paidMinor',p_expected_minor,'changeMinor',p_received_minor-p_expected_minor,'duplicate',true);
 end if;
 if exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id=k) then raise exception 'RW_LIVE_UNLINKED_ORDER';end if;
 -- Recheck the registered customer and rule revision inside the transaction,
 -- never trust a browser-provided group, price, timestamp, or discount.
 select * into binding from app.rw_promotion_intent_fixture where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request for share;
 if not found then raise exception 'RW_PROMOTION_INTENT_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_promotion:'||p_tenant::text||':'||p_branch::text,0));
 select * into cfg from public.rw_promotion_config_candidate where tenant_id=p_tenant and branch_id=p_branch for share;
 if not found or cfg.revision<>binding.promotion_revision then raise exception 'RW_PROMOTION_CONFLICT';end if;
 if binding.member_id is not null then
  perform 1 from public.mobile_members where id=binding.member_id and tenant_id=p_tenant and branch_id=p_branch and status='active' and deleted_at is null for share;
  if not found then raise exception 'RW_PROMOTION_MEMBER_DENIED';end if;
  select value->>'groupId' into gid from jsonb_array_elements(cfg.members) where value->>'memberId'=binding.member_id::text;
 end if;
 promo_asof:=clock_timestamp();
 promo_context:=jsonb_build_object('memberId',binding.member_id,'groupId',gid,'revision',cfg.revision,'asOf',promo_asof,'maxDiscountBps',1000);
 select * into tax from public.tenant_tax_settings where id=p_policy and tenant_id=p_tenant and branch_id=p_branch and calculation_base='net_after_discount' for share;
 if not found or tax.updated_at is distinct from p_policy_revision::timestamptz then raise exception 'RW_LIVE_TAX_POLICY_DENIED';end if;
 if (select count(*) from public.tenant_tax_settings where tenant_id=p_tenant and branch_id=p_branch)<>1 then raise exception 'RW_LIVE_TAX_POLICY_DENIED';end if;
 rate:=app.rw_fixture_vat_rate_v1(tax.is_enabled,tax.settings);vm:=case when rate=0 then 'disabled' else 'exclusive' end;
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['product_id','unit','quantity','revision']) or item-array['product_id','unit','quantity','revision']<>'{}'::jsonb or jsonb_typeof(item->'product_id') is distinct from 'string' or jsonb_typeof(item->'revision') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number' or coalesce(item->>'unit','') not in ('piece','pack','carton') then raise exception 'RW_LIVE_INVALID_LINE';end if;
 end loop;
 if (select count(distinct (x->>'product_id')::uuid) from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then raise exception 'RW_LIVE_DUPLICATE_PRODUCT';end if;
 for item in select value from jsonb_array_elements(p_lines) order by (value->>'product_id')::uuid loop
  pid:=(item->>'product_id')::uuid;qty:=(item->>'quantity')::numeric;
  if qty<>trunc(qty) or qty not between 1 and 999999999 then raise exception 'RW_LIVE_INVALID_LINE';end if;
  select * into p from public.products where id=pid and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found or p.updated_at is distinct from (item->>'revision')::timestamptz then raise exception 'RW_LIVE_CATALOG_CONFLICT';end if;
  if exists(select 1 from public.product_modifier_groups where tenant_id=p_tenant and branch_id=p_branch and product_id=pid and is_active) then raise exception 'RW_LIVE_MODIFIER_UNSUPPORTED';end if;
  retail:=p.price*100;wholesale:=null;minimum:=null;mult:=1;
  if retail<>trunc(retail) or retail not between 1 and 999999999999 then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  if jsonb_typeof(p.metadata->'rw_wholesale_price')='number' and jsonb_typeof(p.metadata->'rw_wholesale_min_pieces')='number' then
   wholesale:=(p.metadata->>'rw_wholesale_price')::numeric*100;minimum:=(p.metadata->>'rw_wholesale_min_pieces')::numeric;
   if wholesale<>trunc(wholesale) or wholesale not between 1 and retail or minimum<>trunc(minimum) or minimum not between 1 and 999999999 then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  elsif coalesce(jsonb_typeof(p.metadata->'rw_wholesale_price'),'null')<>'null' or coalesce(jsonb_typeof(p.metadata->'rw_wholesale_min_pieces'),'null')<>'null' then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  if item->>'unit'<>'piece' then
   if jsonb_typeof(p.metadata->(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end)) is distinct from 'number' then raise exception 'RW_LIVE_UNIT_UNSUPPORTED';end if;
   mult:=(p.metadata->>(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end))::numeric;
  end if;
  if mult<>trunc(mult) or mult not between 1 and 999999999 then raise exception 'RW_LIVE_UNIT_UNSUPPORTED';end if;
  base:=qty*mult;if base>999999999 then raise exception 'RW_LIVE_QUANTITY_OVERFLOW';end if;
  selected:=case when p_price_mode='wholesale' and wholesale is not null and base>=minimum then wholesale else retail end;
  if p.metadata ? 'rw_price_tiers_v1' then
   selected:=(public.rw_quote_price_tiers_candidate(retail,p.metadata,item->>'unit',qty::bigint,p_price_mode)->>'unitPriceSatang')::numeric;
  end if;
  promo_line:=app.rw_promotion_line_fixture(cfg.promotions,pid,gid,p_price_mode,base,selected,promo_asof);
  line_discount:=(promo_line->>'discountMinor')::numeric;
  promo_discount:=promo_discount+line_discount;
  promo_details:=promo_details||jsonb_build_array(promo_line||jsonb_build_object('productId',pid,'baseQuantity',base,'unitMinor',selected,'grossMinor',base*selected));
  select * into recipe from public.recipes where tenant_id=p_tenant and branch_id=p_branch and product_id=pid and quantity_per_item=1 and not applies_when_takeaway_only for share;
  if not found or (select count(*) from public.recipes where product_id=pid)<>1 or (select count(*) from public.recipes where ingredient_id=recipe.ingredient_id)<>1 then raise exception 'RW_LIVE_STOCK_MAPPING';end if;
  select * into stock from public.ingredients where id=recipe.ingredient_id and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' and name like 'STOCK:%' for update;
  if not found or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.quantity_on_hand<base or stock.avg_unit_cost is null or stock.avg_unit_cost<0 then raise exception 'RW_LIVE_INSUFFICIENT_STOCK';end if;
  cost:=round(base*stock.avg_unit_cost*100);gross:=gross+base*selected;
  if cost>999999999999 or gross>999999999999 then raise exception 'RW_LIVE_AMOUNT_OVERFLOW';end if;
  insert into app.rw_cash_price_permits_v1 values(p_tenant,p_branch,k,txid_current(),p_actor,s.shift_id,rel.revision,pid,p.updated_at,base::bigint,selected::bigint);
  prepared:=prepared||jsonb_build_array(jsonb_build_object('id',pid,'ingredient',stock.id,'revision',p.updated_at,'unit',item->>'unit','quantity',qty,'mult',mult,'base',base,'price',selected,'gross',base*selected,'discount',line_discount,'cogs',cost));
  canonical:=canonical||jsonb_build_array(jsonb_build_object('product_id',pid,'quantity',base,'unit_price',selected/100));
  fiscal_lines:=fiscal_lines||jsonb_build_array(jsonb_build_object('id',pid,'grossMinor',base*selected,'lineDiscountMinor',0,'billDiscountMinor',0,'netBeforeTaxMinor',base*selected,'vatMinor',0,'grandTotalMinor',base*selected));
  items:=items||jsonb_build_array(jsonb_build_object('id',pid,'name',p.name,'sku',p.sku,'unit',item->>'unit','quantity',qty,'piecesPerUnit',mult,'baseQuantity',base,'unitMinor',selected));
 end loop;
 if promo_discount*10000>gross*1000 then raise exception 'RW_PROMOTION_DISCOUNT_LIMIT';end if;
 fiscal:=app.rw_promotion_fiscal_fixture(prepared,rate,p_policy,p_policy_revision);vat_amount:=(fiscal->>'vatMinor')::numeric;due:=(fiscal->>'grandTotalMinor')::numeric;
 if due<>p_expected_minor then raise exception 'RW_LIVE_QUOTE_CONFLICT';end if;
 select jsonb_build_object('display_name',coalesce(nullif(btrim(shop.display_name),''),shop.name),'branch_name',branch.name,'address',shop.company_address) into strict seller from public.tenants shop join public.branches branch on branch.tenant_id=shop.id where shop.id=p_tenant and branch.id=p_branch and shop.is_active and branch.is_active for share of shop,branch;
 if coalesce(btrim(seller->>'display_name'),'')='' or coalesce(btrim(seller->>'branch_name'),'')='' then raise exception 'RW_LIVE_IDENTITY_REQUIRED';end if;
 select * into strict created from public.create_pos_order_tx(p_tenant,p_branch,s.shift_id,p_actor,'takeaway','pos',null,null,null,null,gross/100,promo_discount/100,0,p_items=>canonical,p_request_id=>k);
 if created.duplicate_request then raise exception 'RW_LIVE_UNLINKED_ORDER';end if;oid:=created.order_id;
 if (select count(*) from public.order_items where tenant_id=p_tenant and branch_id=p_branch and order_id=oid)<>jsonb_array_length(prepared)
 or (select count(*) from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=oid and movement_type='sale_deduction')<>jsonb_array_length(prepared)
 or exists(select 1 from jsonb_array_elements(prepared) x where
  (select count(*) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=oid and i.product_id=(x->>'id')::uuid and i.quantity=(x->>'base')::numeric and i.unit_price*100=(x->>'price')::numeric and i.line_total*100=(x->>'gross')::numeric)<>1
  or (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=oid and m.ingredient_id=(x->>'ingredient')::uuid and m.movement_type='sale_deduction' and m.quantity_delta=-(x->>'base')::numeric)<>1)
 then raise exception 'RW_LIVE_STOCK_RECONCILIATION';end if;
 update public.orders set tax_total=vat_amount/100,total_amount=due/100,grand_total=due/100,pos_session_id=p_session,device_code=s.device_code,cashier_user_id=p_actor,cash_received=p_received_minor::numeric/100,change_amount=(p_received_minor-p_expected_minor)::numeric/100,metadata=metadata||jsonb_build_object('rw_fiscal_snapshot',fiscal) where id=oid and tenant_id=p_tenant and branch_id=p_branch and status='queued' and subtotal*100=gross and discount_amount*100=promo_discount and grand_total*100=gross-promo_discount and tax_total=0;
 if not found then raise exception 'RW_LIVE_ORDER_RECONCILIATION';end if;
 select * into strict paid from public.complete_pos_payment_tx(p_tenant,p_branch,oid,p_actor,jsonb_build_array(jsonb_build_object('method','cash','amount',due/100)),group_key);
 if paid.duplicate_request or paid.total_paid*100<>due or paid.order_status<>'completed' then raise exception 'RW_LIVE_PAYMENT_RECONCILIATION';end if;
 update public.payments set pos_session_id=p_session,shift_id=s.shift_id where tenant_id=p_tenant and branch_id=p_branch and order_id=oid and method='cash' and amount*100=due and request_group_id=group_key and status='paid';
 get diagnostics line_count=row_count;if line_count<>1 or (select count(*) from public.payments where tenant_id=p_tenant and branch_id=p_branch and order_id=oid)<>1 then raise exception 'RW_LIVE_PAYMENT_RECONCILIATION';end if;
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot) values(p_tenant,p_branch,p_request,oid,p_actor,p_session,s.device_id,s.shift_id,rel.revision,p_price_mode,h,p_lines,vm,rate,p_policy,p_policy_revision,gross::bigint,promo_discount::bigint,(gross-promo_discount)::bigint,vat_amount::bigint,due::bigint,fiscal);
 insert into public.rw_checkout_quote_lines select p_tenant,p_branch,p_request,(x->>'id')::uuid,(x->>'ingredient')::uuid,(x->>'revision')::timestamptz,x->>'unit',(x->>'quantity')::numeric::bigint,(x->>'mult')::numeric::bigint,(x->>'base')::numeric::bigint,(x->>'price')::numeric::bigint,(x->>'gross')::numeric::bigint,(x->>'discount')::numeric::bigint,0,((x->>'gross')::numeric-(x->>'discount')::numeric)::bigint,(fl->>'vatMinor')::numeric::bigint,(fl->>'grandTotalMinor')::numeric::bigint,(x->>'cogs')::numeric::bigint from jsonb_array_elements(prepared) x join lateral (select value fl from jsonb_array_elements(fiscal->'lines') where value->>'id'=x->>'id') z on true;
 insert into app.rw_promotion_snapshot_fixture values(p_tenant,p_branch,p_request,promo_context,promo_details,encode(sha256(convert_to(jsonb_build_array(promo_context,promo_details)::text,'UTF8')),'hex'));
 tender:=jsonb_build_object('cashReceivedMinor',p_received_minor,'changeMinor',p_received_minor-p_expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',p_expected_minor)));
 insert into public.rw_checkout_tenders values(p_tenant,p_branch,p_request,group_key,encode(sha256(convert_to(tender::text,'UTF8')),'hex'),p_expected_minor,0,p_received_minor,p_received_minor-p_expected_minor,tender);
 insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,item_snapshot,identity_hash) values(p_tenant,p_branch,p_request,seller,items,encode(sha256(convert_to(jsonb_build_array(seller,null,items)::text,'UTF8')),'hex'));
 delete from app.rw_cash_price_permits_v1 where tenant_id=p_tenant and branch_id=p_branch and request_key=k and transaction_id=txid_current();
 get diagnostics line_count=row_count;if line_count<>jsonb_array_length(prepared) then raise exception 'RW_LIVE_PERMIT_RECONCILIATION';end if;
 -- Actual authorization rows are locked; the existing contract FK and
 -- scoped unique role/device keys are required assumptions. Other destructive
 -- paths and cross-module lock order still require independent review.
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
 return jsonb_build_object('requestId',p_request,'orderId',oid,'paidMinor',p_expected_minor,'changeMinor',p_received_minor-p_expected_minor,'duplicate',false);
end $writer$;
create or replace function public.rw_cash_reconcile_atomic_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $status$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 unknown_result jsonb:=jsonb_build_object('status','unknown','requestId',p_request);review_result jsonb:=jsonb_build_object('status','review_required','requestId',p_request);tender jsonb;
begin
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 if not found then return unknown_result;end if;
 if exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request) then
  if i.resolved_at is not null and exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.request_hash=i.request_hash and c.created_at=i.resolved_at) and not exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) and not exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return jsonb_build_object('status','cancelled_uncommitted','requestId',p_request);end if;
  return review_result;
 end if;
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then
  if exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return review_result;end if;
  return jsonb_build_object('status','registered_unknown','requestId',p_request);
 end if;
 select * into t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then return review_result;end if;
 tender:=jsonb_build_object('cashReceivedMinor',i.received_minor,'changeMinor',i.received_minor-i.expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',i.expected_minor)));
 if i.request_hash<>encode(sha256(convert_to(jsonb_build_array(i.tenant_id,i.branch_id,i.actor_id,i.session_id,i.device_id,i.shift_id,i.request_id,i.payload,i.expected_minor,i.received_minor,i.price_mode,i.policy_id,i.policy_revision)::text,'UTF8')),'hex')
 or q.request_hash<>i.request_hash or q.actor_id<>i.actor_id or q.device_id<>i.device_id or q.session_id<>i.session_id or q.shift_id<>i.shift_id or q.payload is distinct from i.payload or q.price_mode<>i.price_mode or q.policy_id<>i.policy_id or q.policy_revision<>i.policy_revision
 or q.payable_minor<>i.expected_minor or not app.rw_promotion_fiscal_matches_fixture(q)
 or t.payment_group_key<>'rw-live-cash:'||p_request::text or t.cash_minor<>i.expected_minor or t.transfer_minor<>0 or t.received_minor<>i.received_minor or t.change_minor<>i.received_minor-i.expected_minor or t.snapshot is distinct from tender or t.tender_hash<>encode(sha256(convert_to(tender::text,'UTF8')),'hex')
 or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.buyer_snapshot is null and x.identity_hash=encode(sha256(convert_to(jsonb_build_array(x.seller_snapshot,x.buyer_snapshot,x.item_snapshot)::text,'UTF8')),'hex'))
 or not exists(select 1 from public.orders o where o.id=q.order_id and o.tenant_id=p_tenant and o.branch_id=p_branch and o.request_id='rw-live:'||p_request::text and o.status='completed' and o.pos_session_id=i.session_id and o.cashier_user_id=i.actor_id and o.shift_id=i.shift_id and o.grand_total*100=i.expected_minor and o.paid_total*100=i.expected_minor and o.tax_total*100=q.vat_minor and o.subtotal*100=q.gross_minor and o.discount_amount*100=q.discount_minor and o.cash_received*100=i.received_minor and o.change_amount*100=t.change_minor and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot)
 or (select count(*) from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>1
 or not exists(select 1 from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.method='cash' and x.amount*100=i.expected_minor and x.request_group_id=t.payment_group_key and x.pos_session_id=i.session_id and x.shift_id=i.shift_id and x.status='paid')
 or (select count(*) from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)<>jsonb_array_length(i.payload)
 or (select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>jsonb_array_length(i.payload)
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.movement_type='sale_deduction')<>jsonb_array_length(i.payload)
 or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and
 ((select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.product_id=l.product_id and x.quantity=l.base_quantity and x.unit_price*100=l.unit_minor and x.line_total*100=l.gross_minor)<>1
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.ingredient_id=l.ingredient_id and x.movement_type='sale_deduction' and x.quantity_delta=-l.base_quantity)<>1))
 then return review_result;end if;
 return jsonb_build_object('status','snapshot_paid','requestId',p_request,'orderId',q.order_id,'paidMinor',i.expected_minor,'receivedMinor',i.received_minor,'changeMinor',t.change_minor);
end $status$;
revoke all on function public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text),public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
