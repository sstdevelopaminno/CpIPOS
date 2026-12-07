-- P0.9.1: installable dormant foundation SQL payload, NOT authorized to apply.
-- Intentionally outside supabase/migrations until CLI generation/review.
-- Run only within a single transaction (migration runner or psql -1).
-- External exact-project, fingerprint and approval preflight is mandatory.
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$ declare n text;
begin
 if to_regclass('public.rw_live_branch_release') is null then raise exception 'RW_FOUNDATION_REGISTRY_MISSING';end if;
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
 if to_regclass('public.'||n) is not null then raise exception 'RW_FOUNDATION_NAME_COLLISION:%',n;end if;
 end loop;
end $preflight$;

-- Separate release registry. Existing readiness enrolment is not checkout approval.
create table public.rw_checkout_release (
 tenant_id uuid not null,branch_id uuid not null,
 checkout_enabled boolean not null default false,payment_enabled boolean not null default false,
 document_enabled boolean not null default false,print_enabled boolean not null default false,
 revision bigint not null default 1 check(revision>0),
 approval_ref text not null check(length(btrim(approval_ref)) between 12 and 150),
 approved_by uuid not null,created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id),
 -- No FK to an existing table in this dormant install: no shared trigger or
 -- offboarding dependency. Future activation must validate scope and lifecycle.
 constraint rw_checkout_install_empty_fence check(false),
 -- This foundation cannot enable any feature. A later independently reviewed
 -- migration must explicitly replace this constraint and add the writer.
 constraint rw_checkout_foundation_dormant check(not checkout_enabled and not payment_enabled and not document_enabled and not print_enabled)
);
-- These IDs are historical references, not live FKs. A future writer must
-- validate scope and bind exact canonical order/session/product records inside
-- one transaction. Avoid unreviewed restrictions on shared retention deletes.
create table public.rw_checkout_quotes (
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 order_id uuid not null unique,actor_id uuid not null,session_id uuid not null,device_id uuid not null,shift_id uuid not null,
 release_revision bigint not null check(release_revision>0),
 price_mode text not null check(price_mode in ('retail','wholesale')),
 request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 payload jsonb not null check(jsonb_typeof(payload)='array' and jsonb_array_length(payload) between 1 and 100),
 vat_mode text not null check(vat_mode in ('disabled','inclusive','exclusive')),
 rate_bps integer not null check(rate_bps between 0 and 10000),
 policy_id uuid not null,policy_revision text not null check(length(btrim(policy_revision)) between 1 and 150),
 gross_minor bigint not null check(gross_minor between 1 and 999999999999),
 discount_minor bigint not null check(discount_minor between 0 and 999999999999),
 net_minor bigint not null check(net_minor between 0 and 999999999999),
 vat_minor bigint not null check(vat_minor between 0 and 999999999999),
 payable_minor bigint not null check(payable_minor between 1 and 999999999999),
 fiscal_snapshot jsonb not null check(jsonb_typeof(fiscal_snapshot)='object'),
 created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id) references public.rw_checkout_release(tenant_id,branch_id) on delete restrict,
 check(discount_minor<=gross_minor),
 check((vat_mode='disabled')=(rate_bps=0)),
 check(vat_minor=case vat_mode when 'inclusive' then round((gross_minor-discount_minor)::numeric*rate_bps/(10000+rate_bps)) when 'exclusive' then round((gross_minor-discount_minor)::numeric*rate_bps/10000) else 0 end),
 check(net_minor=gross_minor-discount_minor-case when vat_mode='inclusive' then vat_minor else 0 end),
 check(payable_minor=net_minor+vat_minor)
);
create index rw_checkout_quotes_scope_created on public.rw_checkout_quotes(tenant_id,branch_id,created_at);
create table public.rw_checkout_quote_lines (
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,product_id uuid not null,ingredient_id uuid not null,
 product_revision timestamptz not null,unit text not null check(unit in ('piece','pack','carton')),
 quantity bigint not null check(quantity between 1 and 999999999),pieces_per_unit bigint not null check(pieces_per_unit between 1 and 999999999),
 base_quantity bigint not null check(base_quantity between 1 and 999999999),
 unit_minor bigint not null check(unit_minor between 1 and 999999999999),
 gross_minor bigint not null check(gross_minor between 1 and 999999999999),
 line_discount_minor bigint not null check(line_discount_minor between 0 and 999999999999),
 bill_discount_minor bigint not null check(bill_discount_minor between 0 and 999999999999),
 net_minor bigint not null check(net_minor between 0 and 999999999999),
 vat_minor bigint not null check(vat_minor between 0 and 999999999999),
 payable_minor bigint not null check(payable_minor between 0 and 999999999999),
 cogs_minor bigint not null check(cogs_minor between 0 and 999999999999),
 primary key(tenant_id,branch_id,request_id,product_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes on delete restrict,
 check(unit<>'piece' or pieces_per_unit=1),
 check(base_quantity=quantity::numeric*pieces_per_unit),
 check(gross_minor=base_quantity::numeric*unit_minor),
 check(line_discount_minor+bill_discount_minor<=gross_minor),
 check(payable_minor=net_minor+vat_minor)
);
create table public.rw_checkout_tenders (
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 payment_group_key text not null check(length(btrim(payment_group_key)) between 1 and 150),
 tender_hash text not null check(tender_hash ~ '^[0-9a-f]{64}$'),
 cash_minor bigint not null check(cash_minor between 0 and 999999999999),
 transfer_minor bigint not null check(transfer_minor between 0 and 999999999999),
 received_minor bigint not null check(received_minor between 0 and 999999999999),
 change_minor bigint not null check(change_minor between 0 and 999999999999),
 snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,payment_group_key),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes on delete restrict,
 check(cash_minor+transfer_minor between 1 and 999999999999),
 check(received_minor>=cash_minor and change_minor=received_minor-cash_minor),
 check(cash_minor<>0 or received_minor=0)
);
-- One transfer use per checkout, globally unique provider-account/reference digest.
-- No assertion of provider verification is made by this table. No evidence writer.
create table public.rw_checkout_transfer_uses (
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 evidence_id uuid not null unique,evidence_key_hash text not null unique check(evidence_key_hash ~ '^[0-9a-f]{64}$'),
 amount_minor bigint not null check(amount_minor between 1 and 999999999999),
 verified_at timestamptz not null,expires_at timestamptz not null,
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_tenders on delete restrict,
 check(expires_at>verified_at)
);
create table public.rw_checkout_document_identity (
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 seller_snapshot jsonb not null check(jsonb_typeof(seller_snapshot)='object'),
 buyer_snapshot jsonb check(buyer_snapshot is null or jsonb_typeof(buyer_snapshot)='object'),
 item_snapshot jsonb not null check(jsonb_typeof(item_snapshot)='array' and jsonb_array_length(item_snapshot) between 1 and 100),
 identity_hash text not null check(identity_hash ~ '^[0-9a-f]{64}$'),
 captured_at timestamptz not null default now(),
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes on delete restrict
);
-- Service may read only; no browser, anonymous, or service mutations, even at
-- column granularity. No triggers, shared-table grants or SECURITY DEFINER RPCs.
do $acl$ declare n text;
begin
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
 execute format('alter table public.%I enable row level security',n);
 execute format('revoke all on table public.%I from public,anon,authenticated,service_role',n);
 execute format('grant select on table public.%I to service_role',n);
 end loop;
end $acl$;

-- Postflight before any synthetic rows exist.
do $test$ declare n text; c oid; role_name text; action text; rows_found bigint;
begin
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
 select oid into strict c from pg_class where oid=to_regclass('public.'||n) and relrowsecurity;
 execute format('select count(*) from public.%I',n) into rows_found;
 if rows_found<>0 or not has_table_privilege('service_role',c,'select') then raise exception 'RW_FOUNDATION_POSTFLIGHT_FAILED:%',n;end if;
 foreach role_name in array array['anon','authenticated','service_role'] loop
 foreach action in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
 if has_table_privilege(role_name,c,action) then raise exception 'RW_FOUNDATION_WRITE_GRANT:%:%:%',n,role_name,action;end if;
 end loop;
 if has_any_column_privilege(role_name,c,'insert') or has_any_column_privilege(role_name,c,'update') or has_any_column_privilege(role_name,c,'references') then raise exception 'RW_FOUNDATION_COLUMN_WRITE_GRANT';end if;
 if role_name<>'service_role' and (has_table_privilege(role_name,c,'select') or has_any_column_privilege(role_name,c,'select')) then raise exception 'RW_FOUNDATION_BROWSER_READ';end if;
 end loop;
 end loop;
end $test$;
-- No rows can be inserted even by the migration owner until a later reviewed DDL.
do $fence$ begin
 if not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false') then raise exception 'RW_FOUNDATION_EMPTY_FENCE_MISSING';end if;
 if exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and contype='f') then raise exception 'RW_FOUNDATION_SHARED_DEPENDENCY';end if;
end $fence$;
