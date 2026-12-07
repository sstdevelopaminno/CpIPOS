-- Candidate only. Shared RLS helpers: preserve existing branches for all other
-- roles, but never treat an inventory-only membership as general Auth access.
-- Existing explicit role checks must also reject warehouse_staff.
create or replace function app.has_branch_access(p_tenant_id uuid,p_branch_id uuid)
returns boolean language sql stable security definer set search_path=public as $f$
 select app.is_it_admin() or exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.branch_id=p_branch_id
   and up.is_active=true and ubr.role::text<>'warehouse_staff'
 );
$f$;
create or replace function app.has_tenant_access(p_tenant_id uuid)
returns boolean language sql stable security definer set search_path=public as $f$
 select app.is_it_admin() or exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id and up.is_active=true
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.role::text<>'warehouse_staff'
 );
$f$;
create or replace function app.has_role(p_tenant_id uuid,p_branch_id uuid,allowed_roles public.branch_role[])
returns boolean language sql stable security definer set search_path=public as $f$
 select exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id and up.is_active=true
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.branch_id=p_branch_id
   and ubr.role=any(allowed_roles) and ubr.role::text<>'warehouse_staff'
 );
$f$;
