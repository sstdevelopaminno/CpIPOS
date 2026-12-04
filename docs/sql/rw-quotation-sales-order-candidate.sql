-- Disposable UAT only. No canonical order, payment, reservation or tax invoice.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_quotation_candidate(
 tenant_id uuid not null,branch_id uuid not null,id uuid not null,actor_id uuid not null,
 request jsonb not null,snapshot jsonb not null,expires_at timestamptz not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,id)
);
create table public.rw_sales_order_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,actor_id uuid not null,
 snapshot jsonb not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_quotation_candidate on delete restrict
);
alter table public.rw_quotation_candidate enable row level security;
alter table public.rw_sales_order_candidate enable row level security;
revoke all on public.rw_quotation_candidate,public.rw_sales_order_candidate from public,anon,authenticated,service_role;
grant select,insert on public.rw_quotation_candidate,public.rw_sales_order_candidate to service_role;
-- Scoped running numbers use Bangkok calendar month; allocate only on new documents.
create table public.rw_document_counter_candidate(
 tenant_id uuid not null,branch_id uuid not null,kind text not null check(kind in ('QT','SO')),month_key text not null,last_no bigint not null check(last_no between 1 and 999999999),
 primary key(tenant_id,branch_id,kind,month_key));
create table public.rw_quotation_acceptance_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,actor_id uuid not null,
 evidence text not null check(length(evidence) between 3 and 300),accepted_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_quotation_candidate on delete restrict);
alter table public.rw_document_counter_candidate enable row level security;
alter table public.rw_quotation_acceptance_candidate enable row level security;
revoke all on public.rw_document_counter_candidate,public.rw_quotation_acceptance_candidate from public,anon,authenticated,service_role;
grant select,insert,update on public.rw_document_counter_candidate to service_role;
grant select,insert on public.rw_quotation_acceptance_candidate to service_role;
create unique index rw_quotation_number_candidate on public.rw_quotation_candidate(tenant_id,branch_id,(snapshot->>'quotationNo'));
create unique index rw_sales_order_number_candidate on public.rw_sales_order_candidate(tenant_id,branch_id,(snapshot->>'salesOrderNo'));
create function public.rw_next_document_no_candidate(t uuid,b uuid,k text,ts timestamptz)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $number$
declare m text:=to_char(ts at time zone 'Asia/Bangkok','YYYYMM');n bigint;
begin
 if current_database()<>'rw_warehouse_test' or current_user<>'service_role' or k is null or k not in ('QT','SO') or ts is null then raise exception 'RW_DOCUMENT_NUMBER_DENIED';end if;
 insert into public.rw_document_counter_candidate values(t,b,k,m,1)
 on conflict(tenant_id,branch_id,kind,month_key) do update set last_no=rw_document_counter_candidate.last_no+1 returning last_no into n;
 return k||'-'||m||'-'||lpad(n::text,greatest(6,length(n::text)),'0');
end $number$;
create function public.rw_quotation_accept_candidate(t uuid,b uuid,a uuid,p_id uuid,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $accept$
declare q public.rw_quotation_candidate%rowtype;e public.rw_quotation_acceptance_candidate%rowtype;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_id is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 300 then raise exception 'RW_ACCEPTANCE_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_quotation:'||t::text||':'||b::text||':'||p_id::text,0));
 select * into q from public.rw_quotation_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_QUOTATION_NOT_FOUND';end if;
 select * into e from public.rw_quotation_acceptance_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if found then
  if e.evidence<>btrim(p_evidence) then raise exception 'RW_ACCEPTANCE_CONFLICT';end if;
  return jsonb_build_object('quotationId',p_id,'acceptedAt',e.accepted_at,'evidence',e.evidence,'duplicate',true,'checkoutEnabled',false);
 end if;
 if q.expires_at<=clock_timestamp() then raise exception 'RW_QUOTATION_EXPIRED';end if;
 insert into public.rw_quotation_acceptance_candidate(tenant_id,branch_id,quotation_id,actor_id,evidence) values(t,b,p_id,a,btrim(p_evidence)) returning * into e;
 return jsonb_build_object('quotationId',p_id,'acceptedAt',e.accepted_at,'evidence',e.evidence,'duplicate',false,'checkoutEnabled',false);
end $accept$;
revoke all on function public.rw_next_document_no_candidate(uuid,uuid,text,timestamptz),public.rw_quotation_accept_candidate(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_next_document_no_candidate(uuid,uuid,text,timestamptz),public.rw_quotation_accept_candidate(uuid,uuid,uuid,uuid,text) to service_role;
create function public.rw_quotation_promotion_line_candidate(rules jsonb,pid uuid,gid text,mode text,base numeric,price numeric,asof timestamptz)
returns jsonb language sql immutable security invoker set search_path=pg_catalog as $line$
 with eligible as (
 select v,case v->'benefit'->>'kind' when 'unit_price' then base*(price-(v->'benefit'->>'unitMinor')::numeric) else round(base*price*(v->'benefit'->>'bps')::numeric/10000) end saving
 from jsonb_array_elements(rules) v where v->>'productId'=pid::text and (v->>'groupId' is null or v->>'groupId'=gid)
 and v->>'mode' in ('both',mode) and (v->>'minimumBaseUnits')::numeric<=base and (v->>'startsAt')::timestamptz<=asof and asof<(v->>'endsAt')::timestamptz
 ),winner as (select * from eligible where saving>0 and saving<base*price order by (v->>'priority')::numeric desc,saving desc,(v->>'id') collate "C" limit 1)
 select coalesce((select jsonb_build_object('rule',v,'discountMinor',saving) from winner),'{"rule":null,"discountMinor":0}'::jsonb)
$line$;
create function public.rw_quotation_fiscal_candidate(p_lines jsonb,p_rate integer,p_policy uuid,p_revision text)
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

create function public.rw_quotation_create_candidate(t uuid,b uuid,a uuid,p_id uuid,p_member uuid,p_revision integer,p_mode text,p_policy uuid,p_policy_revision bigint,p_days integer,p_terms text,p_lines jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $q$
declare q public.rw_quotation_candidate%rowtype; cfg public.rw_promotion_config_candidate%rowtype; pol public.rw_canonical_test_fiscal_policy%rowtype; p public.products%rowtype;
 req jsonb; snap jsonb; details jsonb:='[]'; calc jsonb:='[]'; item jsonb; meta jsonb; tiers jsonb; price jsonb; promo jsonb; fiscal jsonb; gid text; customer_name text;seller jsonb; ts timestamptz; expiry timestamptz; base numeric; unit_minor numeric; gross numeric; d numeric; qty numeric; pid uuid;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_id is null or p_revision is null or p_revision<0 or p_mode is null or p_mode not in ('retail','wholesale') or p_policy is null or p_policy_revision is null or p_policy_revision<1 or p_days is null or p_days not between 1 and 30 or p_terms is null or length(p_terms)>500 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_QUOTATION_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'RW_QUOTATION_INVALID';end if;
 req:=jsonb_build_object('memberId',p_member,'promotionRevision',p_revision,'mode',p_mode,'policyId',p_policy,'policyRevision',p_policy_revision,'validDays',p_days,'terms',p_terms,'lines',p_lines);
 perform pg_advisory_xact_lock(hashtextextended('rw_quotation:'||t::text||':'||b::text||':'||p_id::text,0));
 select * into q from public.rw_quotation_candidate where tenant_id=t and branch_id=b and id=p_id;
 if found then
  if q.actor_id<>a or q.request is distinct from req then raise exception 'RW_QUOTATION_CONFLICT';end if;
  return q.snapshot||jsonb_build_object('duplicate',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_promotion:'||t::text||':'||b::text,0));
 select * into cfg from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b for share;
 if coalesce(cfg.revision,0)<>p_revision then raise exception 'RW_PROMOTION_CONFLICT';end if;
 if p_member is not null then
  select name into customer_name from public.mobile_members where id=p_member and tenant_id=t and branch_id=b and status='active' and deleted_at is null for share;
  if not found then raise exception 'RW_PROMOTION_MEMBER_DENIED';end if;
  select value->>'groupId' into gid from jsonb_array_elements(coalesce(cfg.members,'[]')) where value->>'memberId'=p_member::text;
 end if;
 select * into pol from public.rw_canonical_test_fiscal_policy where tenant_id=t and (branch_id=b or branch_id is null) order by (branch_id is not null) desc limit 1 for share;
 if not found or pol.id<>p_policy or pol.revision<>p_policy_revision or pol.vat_mode not in ('disabled','exclusive') then raise exception 'RW_QUOTATION_POLICY_CONFLICT';end if;
 ts:=clock_timestamp();expiry:=ts+make_interval(days=>p_days);
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['product_id','unit','quantity','revision']) or item-array['product_id','unit','quantity','revision']<>'{}'::jsonb or jsonb_typeof(item->'product_id') is distinct from 'string' or jsonb_typeof(item->'revision') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number' or coalesce(item->>'unit','') not in ('piece','pack','carton') then raise exception 'RW_QUOTATION_INVALID';end if;
 end loop;
 if (select count(distinct (v->>'product_id')::uuid) from jsonb_array_elements(p_lines) v)<>jsonb_array_length(p_lines) then raise exception 'RW_QUOTATION_INVALID';end if;
 for item in select value from jsonb_array_elements(p_lines) order by (value->>'product_id')::uuid loop
  pid:=(item->>'product_id')::uuid;qty:=(item->>'quantity')::numeric;
  if qty<>trunc(qty) or qty not between 1 and 999999999 then raise exception 'RW_QUOTATION_INVALID';end if;
  select * into p from public.products where id=pid and tenant_id=t and branch_id=b and is_active and deleted_at is null for share;
  if not found or p.updated_at is distinct from (item->>'revision')::timestamptz then raise exception 'RW_CATALOG_CONFLICT';end if;
  meta:=coalesce(p.metadata,'{}');
  if not(meta?'rw_price_tiers_v1') then
   if jsonb_typeof(meta->'rw_wholesale_price')='number' and jsonb_typeof(meta->'rw_wholesale_min_pieces')='number' then
    tiers:=jsonb_build_array(jsonb_build_object('unitPriceSatang',(meta->>'rw_wholesale_price')::numeric*100,'minBaseUnits',(meta->>'rw_wholesale_min_pieces')::numeric));
   elsif coalesce(jsonb_typeof(meta->'rw_wholesale_price'),'null')='null' and coalesce(jsonb_typeof(meta->'rw_wholesale_min_pieces'),'null')='null' then tiers:='[]';
   else raise exception 'RW_INVALID_TIERS';end if;
   meta:=jsonb_build_object('rw_price_tiers_v1',tiers,'rw_wholesale_price',meta->'rw_wholesale_price','rw_wholesale_min_pieces',meta->'rw_wholesale_min_pieces','rw_pack_pieces',meta->'rw_pack_pieces','rw_carton_pieces',meta->'rw_carton_pieces');
  end if;
  price:=public.rw_quote_price_tiers_candidate(p.price*100,meta,item->>'unit',qty::bigint,p_mode);
  base:=(price->>'baseQuantity')::numeric;unit_minor:=(price->>'unitPriceSatang')::numeric;gross:=(price->>'lineTotalSatang')::numeric;
  promo:=public.rw_quotation_promotion_line_candidate(coalesce(cfg.promotions,'[]'),pid,gid,p_mode,base,unit_minor,ts);d:=(promo->>'discountMinor')::numeric;
  if jsonb_typeof(promo->'rule')='object' then expiry:=least(expiry,(promo->'rule'->>'endsAt')::timestamptz);end if;
  details:=details||jsonb_build_array(jsonb_build_object('productId',pid,'sku',p.sku,'name',p.name,'unit',item->>'unit','quantity',qty,'revision',p.updated_at,'pricing',price,'promotion',promo));
  calc:=calc||jsonb_build_array(jsonb_build_object('id',pid,'gross',gross,'discount',d));
 end loop;
 fiscal:=public.rw_quotation_fiscal_candidate(calc,pol.rate_bps,pol.id,pol.revision::text);
 if (fiscal->>'discountMinor')::numeric*10000>(fiscal->>'subtotalMinor')::numeric*pol.max_discount_bps then raise exception 'RW_PROMOTION_DISCOUNT_LIMIT';end if;
 if expiry<=clock_timestamp() then raise exception 'RW_QUOTATION_EXPIRED';end if;
 select jsonb_build_object('name',coalesce(nullif(tn.display_name,''),tn.name),'address',coalesce(nullif(br.address,''),tn.company_address,''),'branch',br.name,'phone',coalesce(tn.contact_phone,''),'logoUrl',tn.logo_url) into seller from public.tenants tn join public.branches br on br.tenant_id=tn.id where tn.id=t and br.id=b;
 if seller is null or nullif(btrim(seller->>'name'),'') is null then raise exception 'RW_SELLER_PROFILE_REQUIRED';end if;
 snap:=jsonb_build_object('seller',seller,'id',p_id,'quotationNo',public.rw_next_document_no_candidate(t,b,'QT',ts),'memberId',p_member,'customerName',customer_name,'groupId',gid,'promotionRevision',p_revision,'priceMode',p_mode,'issuedAt',ts,'expiresAt',expiry,'terms',p_terms,'lines',details,'fiscal',fiscal,'checkoutEnabled',false,'stockReserved',false,'synthetic',true);
 insert into public.rw_quotation_candidate(tenant_id,branch_id,id,actor_id,request,snapshot,expires_at) values(t,b,p_id,a,req,snap,expiry);
 return snap||jsonb_build_object('duplicate',false);
end $q$;
create function public.rw_quotation_convert_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $so$
declare q public.rw_quotation_candidate%rowtype;o public.rw_sales_order_candidate%rowtype;result jsonb;member uuid;rev integer;pol public.rw_canonical_test_fiscal_policy%rowtype;line jsonb;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_id is null then raise exception 'RW_QUOTATION_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_quotation:'||t::text||':'||b::text||':'||p_id::text,0));
 select * into q from public.rw_quotation_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_QUOTATION_NOT_FOUND';end if;
 select * into o from public.rw_sales_order_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if found then return o.snapshot||jsonb_build_object('duplicate',true);end if;
 if q.expires_at<=clock_timestamp() then raise exception 'RW_QUOTATION_EXPIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_promotion:'||t::text||':'||b::text,0));
 select revision into rev from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b for share;
 if coalesce(rev,0)<>(q.request->>'promotionRevision')::integer then raise exception 'RW_PROMOTION_CONFLICT';end if;
 member:=(q.request->>'memberId')::uuid;
 if member is not null then
  perform 1 from public.mobile_members where id=member and tenant_id=t and branch_id=b and status='active' and deleted_at is null for share;
  if not found then raise exception 'RW_PROMOTION_MEMBER_DENIED';end if;
 end if;
 select * into pol from public.rw_canonical_test_fiscal_policy where tenant_id=t and (branch_id=b or branch_id is null) order by (branch_id is not null) desc limit 1 for share;
 if not found or pol.id<>(q.request->>'policyId')::uuid or pol.revision<>(q.request->>'policyRevision')::bigint then raise exception 'RW_QUOTATION_POLICY_CONFLICT';end if;
 for line in select value from jsonb_array_elements(q.request->'lines') order by (value->>'product_id')::uuid loop
  perform 1 from public.products p where p.id=(line->>'product_id')::uuid and p.tenant_id=t and p.branch_id=b and p.is_active and p.deleted_at is null and p.updated_at=(line->>'revision')::timestamptz for share;
  if not found then raise exception 'RW_CATALOG_CONFLICT';end if;
 end loop;
 if q.expires_at<=clock_timestamp() then raise exception 'RW_QUOTATION_EXPIRED';end if;
 if not exists(select 1 from public.rw_quotation_acceptance_candidate where tenant_id=t and branch_id=b and quotation_id=p_id) then raise exception 'RW_ACCEPTANCE_REQUIRED';end if;
 result:=jsonb_build_object('quotationId',p_id,'salesOrderNo',public.rw_next_document_no_candidate(t,b,'SO',clock_timestamp()),'status','pending_fulfillment','quotation',q.snapshot,'createdAt',clock_timestamp(),'checkoutEnabled',false,'stockReserved',false,'paymentRecorded',false);
 insert into public.rw_sales_order_candidate(tenant_id,branch_id,quotation_id,actor_id,snapshot) values(t,b,p_id,a,result);
 return result||jsonb_build_object('duplicate',false);
end $so$;
create function public.rw_quotation_read_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $read$
declare result jsonb;so jsonb;acceptance jsonb;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 select snapshot into result from public.rw_quotation_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_QUOTATION_NOT_FOUND';end if;
 select snapshot into so from public.rw_sales_order_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 select jsonb_build_object('quotationId',quotation_id,'acceptedAt',accepted_at,'evidence',evidence) into acceptance from public.rw_quotation_acceptance_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 return jsonb_build_object('quotation',result,'salesOrder',so,'acceptance',acceptance,'checkoutEnabled',false);
end $read$;
revoke all on function public.rw_quotation_promotion_line_candidate(jsonb,uuid,text,text,numeric,numeric,timestamptz),public.rw_quotation_fiscal_candidate(jsonb,integer,uuid,text),public.rw_quotation_create_candidate(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,bigint,integer,text,jsonb),public.rw_quotation_convert_candidate(uuid,uuid,uuid,uuid),public.rw_quotation_read_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_quotation_promotion_line_candidate(jsonb,uuid,text,text,numeric,numeric,timestamptz),public.rw_quotation_fiscal_candidate(jsonb,integer,uuid,text),public.rw_quotation_create_candidate(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,bigint,integer,text,jsonb),public.rw_quotation_convert_candidate(uuid,uuid,uuid,uuid),public.rw_quotation_read_candidate(uuid,uuid,uuid,uuid) to service_role;
