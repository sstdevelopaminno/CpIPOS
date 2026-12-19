-- Disposable synthetic fixture; never run against a deployed database.
do $$ begin
  if current_database() <> 'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create table public.tenants (id uuid primary key);
create table public.branches (id uuid primary key, tenant_id uuid not null references tenants(id), is_active boolean not null);
create table public.ingredients (id uuid primary key, tenant_id uuid not null references tenants(id), branch_id uuid not null references branches(id), name text not null, quantity_on_hand numeric not null);
create table public.package_feature_catalog (code text primary key, name text not null, description text, default_monthly_price numeric, default_yearly_price numeric, default_perpetual_price numeric, included_by_default boolean, priced_per_branch boolean, is_active boolean);
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
grant usage on schema public to service_role;
grant select on public.ingredients, public.branches, public.tenants to service_role;
insert into tenants values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into branches values
 ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001',true),
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001',true),
 ('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000002',true);
insert into ingredients values
 ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','noodle',100),
 ('00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012','rice',200),
 ('00000000-0000-0000-0000-000000000023','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000013','meat',300);
