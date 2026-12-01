set local lock_timeout='3s';
set local statement_timeout='30s';
lock table public.rw_live_branch_release in share row exclusive mode;
do $dormant$begin if exists(select 1 from public.rw_live_branch_release) then raise exception 'RW_DORMANT_INSTALL_REQUIRES_EMPTY_REGISTRY';end if;end$dormant$;
-- CANDIDATE ONLY. No live apply or enrolment. Review native/legacy writers first.
-- Install only in a reviewed transaction after branch stock candidate.
-- An existing registry row protects the branch even when its write flags are OFF.
-- No change for non-enrolled branches. Do not delete registry rows to disable RW.
create function app.rw_inventory_browser_write_allowed(p_tenant uuid,p_branch uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public
as $f$
 select not exists(select 1 from public.rw_live_branch_release r
 where r.tenant_id=p_tenant and r.branch_id=p_branch)
$f$;
revoke all on function app.rw_inventory_browser_write_allowed(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function app.rw_inventory_browser_write_allowed(uuid,uuid) to authenticated;
-- Existing permissive branch policies remain; restrictive write policies are ANDed.
-- SELECT is unchanged. Service role/privileged canonical sale RPCs are not blocked.
do $policies$
declare tbl text;
begin
 foreach tbl in array array['products','ingredients','recipes','stock_movements','manager_pin_approvals','product_categories'] loop
  execute format('create policy rw_enrolled_no_browser_insert on public.%I as restrictive for insert to authenticated with check (app.rw_inventory_browser_write_allowed(tenant_id,branch_id))',tbl);
  execute format('create policy rw_enrolled_no_browser_update on public.%I as restrictive for update to authenticated using (app.rw_inventory_browser_write_allowed(tenant_id,branch_id)) with check (app.rw_inventory_browser_write_allowed(tenant_id,branch_id))',tbl);
  execute format('create policy rw_enrolled_no_browser_delete on public.%I as restrictive for delete to authenticated using (app.rw_inventory_browser_write_allowed(tenant_id,branch_id))',tbl);
 end loop;
end $policies$;
-- Do not grant schema USAGE here; production already grants app USAGE to authenticated.
-- No policy for anon: production has no permissive anon write policy on these tables.
