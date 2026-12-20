-- Isolated synthetic PostgreSQL fixture, not a migration.
-- Original table definitions copied from the three main source migrations.
CREATE ROLE authenticated NOLOGIN NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA app;
CREATE TABLE public.tenants (id uuid primary key);
CREATE TABLE public.branches (id uuid primary key, tenant_id uuid not null references public.tenants(id));
CREATE TABLE public.users_profiles (id uuid primary key, platform_role text not null, is_active boolean not null);
CREATE TABLE public.user_branch_roles (user_id uuid not null references public.users_profiles(id), tenant_id uuid not null references public.tenants(id), branch_id uuid not null references public.branches(id), role text not null);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION app.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;

create or replace function app.is_it_admin() returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from users_profiles up
    where up.id = auth.uid()
      and up.platform_role = 'it_admin'
      and up.is_active = true
  );
$$;

create or replace function app.has_branch_access(p_tenant_id uuid, p_branch_id uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    app.is_it_admin()
    or exists (
      select 1
      from user_branch_roles ubr
      join users_profiles up on up.id = ubr.user_id
      where ubr.user_id = auth.uid()
        and ubr.tenant_id = p_tenant_id
        and ubr.branch_id = p_branch_id
        and up.is_active = true
    );
$$;

REVOKE ALL ON FUNCTION app.is_it_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_branch_access(uuid,uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA auth, app TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION app.is_it_admin(), app.has_branch_access(uuid,uuid) TO authenticated;

-- 202605240002_pos_customer_display_realtime.sql
create table if not exists pos_customer_display_states (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  channel text not null default 'main',
  payload jsonb not null default '{}'::jsonb,
  updated_by uuid references users_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, branch_id, channel)
);

create index if not exists idx_pos_customer_display_states_scope
on pos_customer_display_states(tenant_id, branch_id, channel, updated_at desc);

create trigger trg_pos_customer_display_states_touch
before update on pos_customer_display_states
for each row execute function app.touch_updated_at();

alter table pos_customer_display_states enable row level security;

create policy pos_customer_display_states_select
on pos_customer_display_states
for select
using (app.has_branch_access(tenant_id, branch_id));

create policy pos_customer_display_states_write
on pos_customer_display_states
for all
using (app.has_branch_access(tenant_id, branch_id))
with check (app.has_branch_access(tenant_id, branch_id));

-- 202605240003_pos_customer_display_pairings.sql
create table if not exists pos_customer_display_pairings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  channel text not null default 'main',
  pair_code_hash text not null,
  pair_code_expires_at timestamptz not null,
  pair_code_used_at timestamptz,
  device_token_hash text unique,
  device_token_expires_at timestamptz,
  device_name text,
  created_by uuid references users_profiles(id),
  is_active boolean not null default true,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_pos_customer_display_pairings_scope
on pos_customer_display_pairings(tenant_id, branch_id, channel, created_at desc);

create index if not exists idx_pos_customer_display_pairings_code
on pos_customer_display_pairings(pair_code_hash, pair_code_expires_at desc);

create index if not exists idx_pos_customer_display_pairings_token
on pos_customer_display_pairings(device_token_hash, device_token_expires_at desc);

create trigger trg_pos_customer_display_pairings_touch
before update on pos_customer_display_pairings
for each row execute function app.touch_updated_at();

alter table pos_customer_display_pairings enable row level security;

create policy pos_customer_display_pairings_select
on pos_customer_display_pairings
for select
using (app.has_branch_access(tenant_id, branch_id));

create policy pos_customer_display_pairings_write
on pos_customer_display_pairings
for all
using (app.has_branch_access(tenant_id, branch_id))
with check (app.has_branch_access(tenant_id, branch_id));

-- 202605240004_pos_customer_display_policy.sql
create table if not exists pos_customer_display_policies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  channel text not null default 'main',
  max_active_devices integer not null default 4 check (max_active_devices between 1 and 64),
  inactive_expire_hours integer not null default 72 check (inactive_expire_hours between 1 and 2160),
  is_active boolean not null default true,
  created_by uuid references users_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, branch_id, channel)
);

create index if not exists idx_pos_customer_display_policies_scope
on pos_customer_display_policies(tenant_id, branch_id, channel);

create trigger trg_pos_customer_display_policies_touch
before update on pos_customer_display_policies
for each row execute function app.touch_updated_at();

alter table pos_customer_display_policies enable row level security;

create policy pos_customer_display_policies_select
on pos_customer_display_policies
for select
using (app.has_branch_access(tenant_id, branch_id));

create policy pos_customer_display_policies_write
on pos_customer_display_policies
for all
using (app.has_branch_access(tenant_id, branch_id))
with check (app.has_branch_access(tenant_id, branch_id));

-- Source migration 20260807164920_restrict_authenticated_helper_policies,
-- narrowed to the three tables; directly reflects verified live role scope.
ALTER POLICY pos_customer_display_states_select ON public.pos_customer_display_states TO authenticated;
ALTER POLICY pos_customer_display_states_write ON public.pos_customer_display_states TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.pos_customer_display_states TO authenticated, anon, service_role;
ALTER POLICY pos_customer_display_pairings_select ON public.pos_customer_display_pairings TO authenticated;
ALTER POLICY pos_customer_display_pairings_write ON public.pos_customer_display_pairings TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.pos_customer_display_pairings TO authenticated, anon, service_role;
ALTER POLICY pos_customer_display_policies_select ON public.pos_customer_display_policies TO authenticated;
ALTER POLICY pos_customer_display_policies_write ON public.pos_customer_display_policies TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.pos_customer_display_policies TO authenticated, anon, service_role;
