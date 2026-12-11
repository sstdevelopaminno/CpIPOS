-- Read-only captured production functions; install only in an isolated fixture.
do $$begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end$$;
alter table public.ingredients add column if not exists updated_at timestamptz not null default now();
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create table public.pos_user_approval_permissions(tenant_id uuid,branch_id uuid,user_id uuid,action text,is_enabled boolean);
-- Synthetic supporting relations needed for the observed trigger definitions.
grant select on public.branch_inventory_settings,public.pos_user_approval_permissions to service_role;
CREATE OR REPLACE FUNCTION app.enforce_approval_approver_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if exists (
    select 1
    from user_branch_roles ubr
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role in ('manager', 'owner')
  ) then
    return new;
  end if;

  if new.action = 'cancel_bill' and exists (
    select 1
    from user_branch_roles ubr
    join pos_user_approval_permissions permission
      on permission.tenant_id = ubr.tenant_id
     and permission.branch_id = ubr.branch_id
     and permission.user_id = ubr.user_id
     and permission.action = 'cancel_bill'
     and permission.is_enabled = true
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role = 'staff'
  ) then
    return new;
  end if;

  raise exception 'Approver is not authorized for this action in the same branch.';
end;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_ingredient_negative_stock_policy()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_allow_negative_stock boolean := false;
begin
  if new.quantity_on_hand is null or new.quantity_on_hand >= 0 then
    return new;
  end if;

  select coalesce(s.allow_negative_stock, false)
    into v_allow_negative_stock
  from public.branch_inventory_settings s
  where s.tenant_id = new.tenant_id
    and s.branch_id = new.branch_id
  limit 1;

  if coalesce(v_allow_negative_stock, false) then
    return new;
  end if;

  raise exception using
    errcode = '23514',
    message = format('INSUFFICIENT_STOCK:%s', coalesce(new.id::text, 'unknown'));
end;
$function$;
CREATE OR REPLACE FUNCTION app.enforce_stock_adjustment_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.movement_type = 'manual_adjustment' then
    if new.approval_id is null then
      raise exception 'Manual stock adjustment requires approval.';
    end if;

    if not exists (
      select 1
      from manager_pin_approvals a
      where a.id = new.approval_id
        and a.action = 'stock_adjustment'
        and a.target_table = 'stock_movements'
        and a.target_id = new.id
        and a.expires_at > now()
    ) then
      raise exception 'Stock adjustment approval is invalid or expired.';
    end if;
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION app.touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;
CREATE TRIGGER trg_ingredients_negative_stock_policy BEFORE INSERT OR UPDATE ON public.ingredients FOR EACH ROW EXECUTE FUNCTION public.enforce_ingredient_negative_stock_policy();
CREATE TRIGGER trg_ingredients_touch BEFORE UPDATE ON public.ingredients FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_manager_pin_approval_guard BEFORE INSERT OR UPDATE ON public.manager_pin_approvals FOR EACH ROW EXECUTE FUNCTION app.enforce_approval_approver_role();
CREATE TRIGGER trg_products_touch BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_stock_adjustment_guard BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION app.enforce_stock_adjustment_approval();
