-- Disposable AR subledger and GL projection. No live finance document or journal writes.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_ar_period_candidate(tenant_id uuid not null,branch_id uuid not null,period_month date not null,locked_at timestamptz,primary key(tenant_id,branch_id,period_month),check(extract(day from period_month)=1));
create table public.rw_ar_number_candidate(tenant_id uuid not null,branch_id uuid not null,kind text not null check(kind in ('CI','RC')),month_key text not null,last_no bigint not null check(last_no between 1 and 999999999),primary key(tenant_id,branch_id,kind,month_key));
create table public.rw_ar_posting_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,event_id uuid not null,kind text not null check(kind in ('CI','RC')),
 document_no text not null,accounting_date date not null,actor_id uuid not null,amount_minor bigint not null check(amount_minor>0),
 document_snapshot jsonb not null,journal_lines jsonb not null check(jsonb_typeof(journal_lines)='array'),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,kind,event_id),unique(tenant_id,branch_id,document_no),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_receivable_candidate on delete restrict,
 check(kind<>'CI' or event_id=quotation_id));
create table public.rw_ar_collection_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,request_id uuid not null,actor_id uuid not null,
 note text not null check(length(note) between 3 and 300),follow_up_on date,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),foreign key(tenant_id,branch_id,quotation_id) references public.rw_receivable_candidate on delete restrict);
alter table public.rw_ar_period_candidate enable row level security;
alter table public.rw_ar_number_candidate enable row level security;
alter table public.rw_ar_posting_candidate enable row level security;
alter table public.rw_ar_collection_candidate enable row level security;
revoke all on public.rw_ar_period_candidate,public.rw_ar_number_candidate,public.rw_ar_posting_candidate,public.rw_ar_collection_candidate from public,anon,authenticated,service_role;
grant select,update(locked_at) on public.rw_ar_period_candidate to service_role;
grant select,insert,update on public.rw_ar_number_candidate to service_role;
grant select,insert on public.rw_ar_posting_candidate,public.rw_ar_collection_candidate to service_role;
create function public.rw_ar_post_candidate()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $post$
declare v_kind text;evt uuid;day date;n bigint;v_month text;no text;amt bigint;net bigint;vat bigint;lines jsonb;doc jsonb;so jsonb;inv public.rw_ar_posting_candidate%rowtype;prior numeric;debits numeric;credits numeric;method text;cost numeric:=0;cost_net numeric;cost_count bigint;
begin
 if current_database()<>'rw_warehouse_test' or current_user<>'service_role' or inet_server_addr() is null then raise exception 'RW_AR_POST_DENIED';end if;
 perform public.rw_credit_scope_candidate(new.tenant_id,new.branch_id,new.actor_id);
 if tg_table_name='rw_receivable_candidate' then
  v_kind:='CI';evt:=new.quotation_id;day:=new.issued_on;amt:=new.principal_minor;
  select snapshot into strict so from public.rw_sales_order_candidate where tenant_id=new.tenant_id and branch_id=new.branch_id and quotation_id=new.quotation_id;
  net:=(so->'quotation'->'fiscal'->>'netBeforeTaxMinor')::bigint;vat:=(so->'quotation'->'fiscal'->>'vatMinor')::bigint;
  if net<=0 or vat<0 or net+vat<>amt then raise exception 'RW_AR_GL_TOTAL_CONFLICT';end if;
  lines:=jsonb_build_array(jsonb_build_object('accountRole','receivable','debitMinor',amt,'creditMinor',0),jsonb_build_object('accountRole','sales_revenue','debitMinor',0,'creditMinor',net));
  if vat>0 then lines:=lines||jsonb_build_array(jsonb_build_object('accountRole','output_vat','debitMinor',0,'creditMinor',vat));end if;
  select coalesce(sum(cogs_minor),0),coalesce(sum(net_minor),0),count(*) into cost,cost_net,cost_count from public.rw_fulfillment_cost_candidate where tenant_id=new.tenant_id and branch_id=new.branch_id and quotation_id=new.quotation_id;
  if cost_count<>jsonb_array_length(so->'quotation'->'lines') or cost_net<>net then raise exception 'RW_AR_COGS_SNAPSHOT_REQUIRED';end if;
  if cost>0 then lines:=lines||jsonb_build_array(jsonb_build_object('accountRole','cogs','debitMinor',cost,'creditMinor',0),jsonb_build_object('accountRole','inventory','debitMinor',0,'creditMinor',cost));end if;
  doc:=jsonb_build_object('cogsMinor',cost,'seller',so->'quotation'->'seller','customerName',so->'quotation'->'customerName','memberId',new.member_id,'salesOrderNo',new.document_no,'dueOn',new.due_on,'fiscal',so->'quotation'->'fiscal','items',so->'quotation'->'lines','evidence',new.evidence);
 else
  v_kind:='RC';evt:=new.request_id;day:=(new.received_at at time zone 'Asia/Bangkok')::date;amt:=new.amount_minor;method:=new.method;
  select * into strict inv from public.rw_ar_posting_candidate where tenant_id=new.tenant_id and branch_id=new.branch_id and quotation_id=new.quotation_id and rw_ar_posting_candidate.kind='CI';
  select coalesce(sum(amount_minor),0) into prior from public.rw_receivable_payment_candidate where tenant_id=new.tenant_id and branch_id=new.branch_id and quotation_id=new.quotation_id and request_id<>new.request_id;
  if prior+amt>inv.amount_minor then raise exception 'RW_AR_OVERPAYMENT';end if;
  lines:=jsonb_build_array(jsonb_build_object('accountRole',case when method='cash' then 'cash' else 'bank' end,'debitMinor',amt,'creditMinor',0),jsonb_build_object('accountRole','receivable','debitMinor',0,'creditMinor',amt));
  doc:=jsonb_build_object('seller',inv.document_snapshot->'seller','customerName',inv.document_snapshot->'customerName','memberId',inv.document_snapshot->'memberId','invoiceNo',inv.document_no,'method',method,'evidence',new.evidence,'paidBeforeMinor',prior,'outstandingAfterMinor',inv.amount_minor-prior-amt);
 end if;
 perform 1 from public.rw_ar_period_candidate where tenant_id=new.tenant_id and branch_id=new.branch_id and period_month=date_trunc('month',day)::date and locked_at is null for share;
 if not found then raise exception 'RW_AR_PERIOD_CLOSED';end if;
 select sum((x->>'debitMinor')::numeric),sum((x->>'creditMinor')::numeric) into debits,credits from jsonb_array_elements(lines) x;
 if debits<>amt+cost or credits<>amt+cost then raise exception 'RW_AR_GL_UNBALANCED';end if;
 v_month:=to_char(day,'YYYYMM');
 insert into public.rw_ar_number_candidate values(new.tenant_id,new.branch_id,v_kind,v_month,1)
 on conflict(tenant_id,branch_id,kind,month_key) do update set last_no=rw_ar_number_candidate.last_no+1 returning last_no into n;
 no:=v_kind||'-'||v_month||'-'||lpad(n::text,greatest(6,length(n::text)),'0');
 insert into public.rw_ar_posting_candidate(tenant_id,branch_id,quotation_id,event_id,kind,document_no,accounting_date,actor_id,amount_minor,document_snapshot,journal_lines)
 values(new.tenant_id,new.branch_id,new.quotation_id,evt,v_kind,no,day,new.actor_id,amt,doc,lines);
 return new;
end $post$;
-- The caller's receivable/payment insert and posting are one atomic transaction.
create trigger rw_ar_invoice_post_candidate after insert on public.rw_receivable_candidate for each row execute function public.rw_ar_post_candidate();
create trigger rw_ar_receipt_post_candidate after insert on public.rw_receivable_payment_candidate for each row execute function public.rw_ar_post_candidate();
create function public.rw_ar_documents_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $read$
declare docs jsonb;notes jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if not exists(select 1 from public.rw_receivable_candidate where tenant_id=t and branch_id=b and quotation_id=p_id) then raise exception 'RW_AR_NOT_FOUND';end if;
 select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'documentNo',document_no,'date',accounting_date,'eventId',event_id,'amountMinor',amount_minor,'snapshot',document_snapshot,'journalLines',journal_lines) order by created_at,kind,event_id),'[]') into docs from public.rw_ar_posting_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 select coalesce(jsonb_agg(jsonb_build_object('requestId',request_id,'note',note,'followUpOn',follow_up_on,'createdAt',created_at) order by created_at,request_id),'[]') into notes from public.rw_ar_collection_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 return jsonb_build_object('quotationId',p_id,'documents',docs,'collection',notes,'checkoutEnabled',false,'canonicalGlPosted',false);
end $read$;
create function public.rw_ar_collection_save_candidate(t uuid,b uuid,a uuid,p_id uuid,p_request uuid,p_note text,p_follow date)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $note$
declare old public.rw_ar_collection_candidate%rowtype;today date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if p_id is null or p_request is null or p_note is null or length(btrim(p_note)) not between 3 and 300 then raise exception 'RW_AR_NOTE_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_credit:'||t::text||':'||b::text,0));
 select * into old from public.rw_ar_collection_candidate where tenant_id=t and branch_id=b and request_id=p_request;
 if found then
  if old.quotation_id<>p_id or old.note<>btrim(p_note) or old.follow_up_on is distinct from p_follow then raise exception 'RW_AR_NOTE_CONFLICT';end if;
  return public.rw_ar_documents_candidate(t,b,a,p_id)||'{"duplicate":true}'::jsonb;
 end if;
 if p_follow is not null and p_follow<today then raise exception 'RW_AR_NOTE_INVALID';end if;
 if coalesce((public.rw_receivable_read_candidate(t,b,a,p_id)->'receivable'->>'outstandingMinor')::numeric,0)<=0 then raise exception 'RW_AR_COLLECTION_CLOSED';end if;
 insert into public.rw_ar_collection_candidate(tenant_id,branch_id,quotation_id,request_id,actor_id,note,follow_up_on) values(t,b,p_id,p_request,a,btrim(p_note),p_follow);
 return public.rw_ar_documents_candidate(t,b,a,p_id)||'{"duplicate":false}'::jsonb;
end $note$;
create function public.rw_ar_statement_candidate(t uuid,b uuid,a uuid,m uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $statement$
declare result jsonb;today date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if not exists(select 1 from public.mobile_members where tenant_id=t and branch_id=b and id=m) then raise exception 'RW_CREDIT_MEMBER_DENIED';end if;
 with entries as (
 select j.document_no,j.accounting_date,j.quotation_id,j.kind,j.amount_minor,j.created_at,j.event_id
 from public.rw_ar_posting_candidate j join public.rw_receivable_candidate r using(tenant_id,branch_id,quotation_id)
 where j.tenant_id=t and j.branch_id=b and r.member_id=m
 ), running as (select *,sum(case when kind='CI' then amount_minor else -amount_minor end) over(order by created_at,kind,event_id rows unbounded preceding) balance from entries)
 select jsonb_build_object('memberId',m,'asOf',today,'totalInvoicedMinor',coalesce(sum(amount_minor) filter(where kind='CI'),0),'totalPaidMinor',coalesce(sum(amount_minor) filter(where kind='RC'),0),'outstandingMinor',coalesce(sum(case when kind='CI' then amount_minor else -amount_minor end),0),'entryCount',count(*),'entries',coalesce((select jsonb_agg(jsonb_build_object('documentNo',x.document_no,'date',x.accounting_date,'quotationId',x.quotation_id,'kind',x.kind,'amountMinor',x.amount_minor,'balanceMinor',x.balance) order by x.created_at,x.kind,x.event_id) from (select * from running order by created_at desc,kind desc,event_id desc limit 100) x),'[]'),'checkoutEnabled',false) into result from entries;
 return result;
end $statement$;
revoke all on function public.rw_ar_post_candidate(),public.rw_ar_documents_candidate(uuid,uuid,uuid,uuid),public.rw_ar_collection_save_candidate(uuid,uuid,uuid,uuid,uuid,text,date),public.rw_ar_statement_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_ar_documents_candidate(uuid,uuid,uuid,uuid),public.rw_ar_collection_save_candidate(uuid,uuid,uuid,uuid,uuid,text,date),public.rw_ar_statement_candidate(uuid,uuid,uuid,uuid) to service_role;
