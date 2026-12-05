-- Disposable UAT only. No production GL, payment gateway, tax invoice or canonical sale.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_credit_account_candidate(
 tenant_id uuid not null,branch_id uuid not null,member_id uuid not null references public.mobile_members(id),
 revision integer not null check(revision between 1 and 2147483646),limit_minor bigint not null check(limit_minor between 0 and 999999999999),
 term_days integer not null check(term_days between 1 and 365),enabled boolean not null,
 actor_id uuid not null,updated_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,member_id));
create table public.rw_receivable_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,member_id uuid not null,actor_id uuid not null,
 document_no text not null,principal_minor bigint not null check(principal_minor between 1 and 999999999999),
 issued_on date not null,due_on date not null,credit_revision integer not null,term_days integer not null check(term_days between 1 and 365),
 evidence text not null check(length(evidence) between 3 and 300),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id),
 unique(tenant_id,branch_id,document_no),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_sales_order_candidate on delete restrict,
 foreign key(tenant_id,branch_id,member_id) references public.rw_credit_account_candidate on delete restrict,
 check(due_on=issued_on+term_days));
create table public.rw_receivable_payment_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,request_id uuid not null,actor_id uuid not null,
 amount_minor bigint not null check(amount_minor between 1 and 999999999999),method text not null check(method in ('cash','transfer')),
 evidence text not null check(length(evidence) between 3 and 300),received_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,method,evidence),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_receivable_candidate on delete restrict);
create index rw_ar_member_candidate on public.rw_receivable_candidate(tenant_id,branch_id,member_id);
create index rw_ar_payment_order_candidate on public.rw_receivable_payment_candidate(tenant_id,branch_id,quotation_id);
alter table public.rw_credit_account_candidate enable row level security;
alter table public.rw_receivable_candidate enable row level security;
alter table public.rw_receivable_payment_candidate enable row level security;
revoke all on public.rw_credit_account_candidate,public.rw_receivable_candidate,public.rw_receivable_payment_candidate from public,anon,authenticated,service_role;
grant select,insert,update on public.rw_credit_account_candidate to service_role;
grant select,insert on public.rw_receivable_candidate,public.rw_receivable_payment_candidate to service_role;
create function public.rw_credit_scope_candidate(t uuid,b uuid,a uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $scope$
begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_promotion_scope_candidate(t,b,a,true);
end $scope$;
create function public.rw_credit_account_read_candidate(t uuid,b uuid,a uuid,m uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $read$
declare c public.rw_credit_account_candidate%rowtype;outstanding numeric;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if m is null or not exists(select 1 from public.mobile_members where id=m and tenant_id=t and branch_id=b) then raise exception 'RW_CREDIT_MEMBER_DENIED';end if;
 select * into c from public.rw_credit_account_candidate where tenant_id=t and branch_id=b and member_id=m;
 select coalesce(sum(r.principal_minor-coalesce((select sum(p.amount_minor) from public.rw_receivable_payment_candidate p where p.tenant_id=r.tenant_id and p.branch_id=r.branch_id and p.quotation_id=r.quotation_id),0)),0) into outstanding
 from public.rw_receivable_candidate r where r.tenant_id=t and r.branch_id=b and r.member_id=m;
 return jsonb_build_object('memberId',m,'revision',coalesce(c.revision,0),'limitMinor',coalesce(c.limit_minor,0),'termDays',coalesce(c.term_days,30),'enabled',coalesce(c.enabled,false),'outstandingMinor',outstanding,'availableMinor',case when c.enabled then greatest(0,c.limit_minor-outstanding) else 0 end,'checkoutEnabled',false);
end $read$;
create function public.rw_credit_account_save_candidate(t uuid,b uuid,a uuid,m uuid,p_revision integer,p_limit bigint,p_days integer,p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $save$
declare c jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if m is null or p_revision is null or p_revision not between 0 and 2147483645 or p_limit is null or p_limit not between 0 and 999999999999 or p_days is null or p_days not between 1 and 365 or p_enabled is null or (p_enabled and p_limit=0) then raise exception 'RW_CREDIT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_credit:'||t::text||':'||b::text,0));
 perform 1 from public.mobile_members where id=m and tenant_id=t and branch_id=b and status='active' and deleted_at is null for share;
 if not found then raise exception 'RW_CREDIT_MEMBER_DENIED';end if;
 c:=public.rw_credit_account_read_candidate(t,b,a,m);
 if (c->>'revision')::integer<>p_revision then raise exception 'RW_CREDIT_CONFLICT';end if;
 -- Reducing or disabling a limit does not erase existing receivables.
 insert into public.rw_credit_account_candidate(tenant_id,branch_id,member_id,revision,limit_minor,term_days,enabled,actor_id)
 values(t,b,m,p_revision+1,p_limit,p_days,p_enabled,a)
 on conflict(tenant_id,branch_id,member_id) do update set revision=excluded.revision,limit_minor=excluded.limit_minor,term_days=excluded.term_days,enabled=excluded.enabled,actor_id=excluded.actor_id,updated_at=clock_timestamp();
 return public.rw_credit_account_read_candidate(t,b,a,m);
end $save$;
create function public.rw_receivable_read_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $read$
declare r public.rw_receivable_candidate%rowtype;paid numeric;history jsonb;today date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 select * into r from public.rw_receivable_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if not found then return jsonb_build_object('receivable',null,'checkoutEnabled',false);end if;
 select coalesce(sum(amount_minor),0),coalesce(jsonb_agg(jsonb_build_object('requestId',request_id,'amountMinor',amount_minor,'method',method,'evidence',evidence,'receivedAt',received_at) order by received_at,request_id),'[]') into paid,history from public.rw_receivable_payment_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if paid>r.principal_minor then raise exception 'RW_AR_INTEGRITY';end if;
 return jsonb_build_object('receivable',jsonb_build_object('quotationId',p_id,'memberId',r.member_id,'documentNo',r.document_no,'principalMinor',r.principal_minor,'paidMinor',paid,'outstandingMinor',r.principal_minor-paid,'issuedOn',r.issued_on,'dueOn',r.due_on,'termDays',r.term_days,'status',case when paid=r.principal_minor then 'paid' when today>r.due_on then 'overdue' when paid>0 then 'partial' else 'open' end,'payments',history),'checkoutEnabled',false);
end $read$;
create function public.rw_credit_fulfill_candidate(t uuid,b uuid,a uuid,p_id uuid,p_revision integer,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $issue$
declare so public.rw_sales_order_candidate%rowtype;r public.rw_receivable_candidate%rowtype;m uuid;c jsonb;amount numeric;today date;terms integer;life jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if p_id is null or p_revision is null or p_revision<1 or p_evidence is null or length(btrim(p_evidence)) not between 3 and 300 then raise exception 'RW_CREDIT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_credit:'||t::text||':'||b::text,0));
 -- Same lock as ordinary fulfillment: one winner, never convert a completed cash/noncredit delivery.
 perform pg_advisory_xact_lock(hashtextextended('rw_order_reservation:'||t::text||':'||b::text,0));
 select * into r from public.rw_receivable_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if found then
  if r.credit_revision<>p_revision or r.evidence<>btrim(p_evidence) then raise exception 'RW_CREDIT_ISSUE_CONFLICT';end if;
  return public.rw_receivable_read_candidate(t,b,a,p_id)||'{"duplicate":true}'::jsonb;
 end if;
 select * into so from public.rw_sales_order_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if not found then raise exception 'RW_ORDER_NOT_FOUND';end if;
 if public.rw_order_lifecycle_state_candidate(t,b,a,p_id)->>'status'<>'reserved' then raise exception 'RW_CREDIT_ORDER_NOT_RESERVED';end if;
 m:=(so.snapshot->'quotation'->>'memberId')::uuid;
 perform 1 from public.mobile_members where id=m and tenant_id=t and branch_id=b and status='active' and deleted_at is null for share;
 if not found then raise exception 'RW_CREDIT_MEMBER_DENIED';end if;
 c:=public.rw_credit_account_read_candidate(t,b,a,m);
 if (c->>'revision')::integer<>p_revision then raise exception 'RW_CREDIT_CONFLICT';end if;
 if c->>'enabled'<>'true' then raise exception 'RW_CREDIT_DISABLED';end if;
 amount:=(so.snapshot->'quotation'->'fiscal'->>'grandTotalMinor')::numeric;
 if amount is null or amount<>trunc(amount) or amount not between 1 and 999999999999 then raise exception 'RW_AR_INTEGRITY';end if;
 if amount>(c->>'availableMinor')::numeric then raise exception 'RW_CREDIT_LIMIT_EXCEEDED';end if;
 terms:=(c->>'termDays')::integer;
 life:=public.rw_order_lifecycle_candidate(t,b,a,p_id,'fulfill',btrim(p_evidence));
 if life->>'status'<>'fulfilled' or life->>'duplicate'<>'false' then raise exception 'RW_CREDIT_ORDER_CONFLICT';end if;
 today:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
 insert into public.rw_receivable_candidate(tenant_id,branch_id,quotation_id,member_id,actor_id,document_no,principal_minor,issued_on,due_on,credit_revision,term_days,evidence)
 values(t,b,p_id,m,a,so.snapshot->>'salesOrderNo',amount::bigint,today,today+terms,p_revision,terms,btrim(p_evidence));
 return public.rw_receivable_read_candidate(t,b,a,p_id)||'{"duplicate":false}'::jsonb;
end $issue$;
create function public.rw_receivable_pay_candidate(t uuid,b uuid,a uuid,p_id uuid,p_request uuid,p_amount bigint,p_method text,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $pay$
declare prev public.rw_receivable_payment_candidate%rowtype;v jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if p_id is null or p_request is null or p_amount is null or p_amount not between 1 and 999999999999 or p_method is null or p_method not in ('cash','transfer') or p_evidence is null or length(btrim(p_evidence)) not between 3 and 300 then raise exception 'RW_AR_PAYMENT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_credit:'||t::text||':'||b::text,0));
 select * into prev from public.rw_receivable_payment_candidate where tenant_id=t and branch_id=b and request_id=p_request;
 if found then
  if prev.quotation_id<>p_id or prev.amount_minor<>p_amount or prev.method<>p_method or prev.evidence<>btrim(p_evidence) then raise exception 'RW_AR_PAYMENT_CONFLICT';end if;
  return public.rw_receivable_read_candidate(t,b,a,p_id)||'{"duplicate":true}'::jsonb;
 end if;
 v:=public.rw_receivable_read_candidate(t,b,a,p_id);
 if jsonb_typeof(v->'receivable')='null' then raise exception 'RW_AR_NOT_FOUND';end if;
 if p_amount>(v->'receivable'->>'outstandingMinor')::numeric then raise exception 'RW_AR_OVERPAYMENT';end if;
 if exists(select 1 from public.rw_receivable_payment_candidate where tenant_id=t and branch_id=b and method=p_method and evidence=btrim(p_evidence)) then raise exception 'RW_AR_EVIDENCE_DUPLICATE';end if;
 insert into public.rw_receivable_payment_candidate(tenant_id,branch_id,quotation_id,request_id,actor_id,amount_minor,method,evidence) values(t,b,p_id,p_request,a,p_amount,p_method,btrim(p_evidence));
 return public.rw_receivable_read_candidate(t,b,a,p_id)||'{"duplicate":false}'::jsonb;
end $pay$;
create function public.rw_ar_age_bucket_candidate(days integer)
returns text language sql immutable security invoker set search_path=pg_catalog as $bucket$
 select case when days<=0 then 'current' when days<=30 then '1_30' when days<=60 then '31_60' when days<=90 then '61_90' else '91_plus' end
$bucket$;
create function public.rw_ar_aging_candidate(t uuid,b uuid,a uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $aging$
declare today date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;result jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 with balances as (
 select r.quotation_id,r.member_id,r.document_no,r.issued_on,r.due_on,r.principal_minor,coalesce(sum(p.amount_minor),0) paid
 from public.rw_receivable_candidate r left join public.rw_receivable_payment_candidate p on p.tenant_id=r.tenant_id and p.branch_id=r.branch_id and p.quotation_id=r.quotation_id
 where r.tenant_id=t and r.branch_id=b group by r.tenant_id,r.branch_id,r.quotation_id
 ),open_items as (
 select *,principal_minor-paid outstanding,public.rw_ar_age_bucket_candidate(today-due_on) bucket from balances where principal_minor>paid
 ),buckets as (select bucket,sum(outstanding) amount,count(*) n from open_items group by bucket)
 select jsonb_build_object('asOf',today,'outstandingMinor',coalesce((select sum(outstanding) from open_items),0),'openCount',(select count(*) from open_items),
 'buckets',coalesce((select jsonb_object_agg(bucket,jsonb_build_object('amountMinor',amount,'count',n)) from buckets),'{}'),
 'items',coalesce((select jsonb_agg(jsonb_build_object('quotationId',x.quotation_id,'memberId',x.member_id,'documentNo',x.document_no,'dueOn',x.due_on,'outstandingMinor',x.outstanding,'bucket',x.bucket) order by x.due_on,x.quotation_id) from (select * from open_items order by due_on,quotation_id limit 100) x),'[]'),'checkoutEnabled',false) into result;
 return result;
end $aging$;
revoke all on function public.rw_credit_scope_candidate(uuid,uuid,uuid),public.rw_credit_account_read_candidate(uuid,uuid,uuid,uuid),public.rw_credit_account_save_candidate(uuid,uuid,uuid,uuid,integer,bigint,integer,boolean),public.rw_receivable_read_candidate(uuid,uuid,uuid,uuid),public.rw_credit_fulfill_candidate(uuid,uuid,uuid,uuid,integer,text),public.rw_receivable_pay_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text),public.rw_ar_age_bucket_candidate(integer),public.rw_ar_aging_candidate(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_credit_scope_candidate(uuid,uuid,uuid),public.rw_credit_account_read_candidate(uuid,uuid,uuid,uuid),public.rw_credit_account_save_candidate(uuid,uuid,uuid,uuid,integer,bigint,integer,boolean),public.rw_receivable_read_candidate(uuid,uuid,uuid,uuid),public.rw_credit_fulfill_candidate(uuid,uuid,uuid,uuid,integer,text),public.rw_receivable_pay_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text),public.rw_ar_age_bucket_candidate(integer),public.rw_ar_aging_candidate(uuid,uuid,uuid) to service_role;
