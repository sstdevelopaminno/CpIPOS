-- Disposable-only trusted-provider evidence bridge. No network, credential,
-- callback handler or actual provider authentication. Fixture owner is the
-- simulated independent inquiry adapter; service_role cannot manufacture proof.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create table public.rw_provider_test_intents(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 merchant_id text not null check(length(btrim(merchant_id)) between 1 and 100),
 provider_order_id text not null unique check(length(btrim(provider_order_id)) between 1 and 30),
 amount_minor bigint not null check(amount_minor between 1 and 999999999999),
 currency text not null check(currency='THB'),created_at timestamptz not null,expires_at timestamptz not null,
 unique(tenant_id,branch_id,request_id),check(expires_at>created_at)
);
create table public.rw_provider_test_confirmations(
 intent_id uuid primary key references public.rw_provider_test_intents(id),
 merchant_id text not null,provider_order_id text not null,provider_reference text not null,
 amount_minor bigint not null,currency text not null,status text not null,
 source text not null check(source in ('independent_inquiry_fixture','callback_only','ocr','manual','qr_display')),
 paid_at timestamptz not null,observed_at timestamptz not null
);
alter table public.rw_provider_test_intents enable row level security;
alter table public.rw_provider_test_confirmations enable row level security;
revoke all on public.rw_provider_test_intents,public.rw_provider_test_confirmations from public,anon,authenticated,service_role;
create function public.rw_provider_evidence_candidate(p_intent uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $provider$
declare i public.rw_provider_test_intents%rowtype;c public.rw_provider_test_confirmations%rowtype;e public.rw_canonical_test_transfer_evidence%rowtype;k text;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 select * into i from public.rw_provider_test_intents where id=p_intent for update;
 if not found then raise exception 'RW_PROVIDER_INTENT_UNKNOWN';end if;
 select * into c from public.rw_provider_test_confirmations where intent_id=i.id;
 if not found or c.source<>'independent_inquiry_fixture' or c.status<>'paid' then raise exception 'RW_PROVIDER_CONFIRMATION_REQUIRED';end if;
 if c.merchant_id<>i.merchant_id or c.provider_order_id<>i.provider_order_id or c.amount_minor<>i.amount_minor or c.currency<>i.currency
 or length(btrim(c.provider_reference)) not between 1 and 150 or c.provider_reference<>btrim(c.provider_reference)
 or c.paid_at<i.created_at or c.paid_at>=i.expires_at or c.observed_at<c.paid_at or c.observed_at>clock_timestamp()
 then raise exception 'RW_PROVIDER_CONFIRMATION_MISMATCH';end if;
 -- Provider+merchant+reference namespace; no raw account number in key.
 k:='inet_nops:'||encode(sha256(convert_to(jsonb_build_array(i.merchant_id,c.provider_reference)::text,'UTF8')),'hex');
 select * into e from public.rw_canonical_test_transfer_evidence where id=i.id;
 if found then
  if e.tenant_id<>i.tenant_id or e.branch_id<>i.branch_id or e.request_id<>i.request_id or e.amount_minor<>i.amount_minor or e.provider_reference<>k or e.verification_status<>'verified' or e.expires_at<>i.expires_at then raise exception 'RW_PROVIDER_EVIDENCE_CONFLICT';end if;
  return jsonb_build_object('evidence_id',e.id,'duplicate',true,'synthetic',true,'expired',e.expires_at<=clock_timestamp());
 end if;
 -- Late funds require reconciliation, not an automatic new checkout.
 if i.expires_at<=clock_timestamp() then raise exception 'RW_PROVIDER_RECOVERY_REQUIRED';end if;
 insert into public.rw_canonical_test_transfer_evidence values(i.id,i.tenant_id,i.branch_id,i.request_id,i.amount_minor,k,'verified',i.expires_at);
 return jsonb_build_object('evidence_id',i.id,'duplicate',false,'synthetic',true,'expired',false);
end $provider$;
revoke all on function public.rw_provider_evidence_candidate(uuid) from public,anon,authenticated,service_role;
