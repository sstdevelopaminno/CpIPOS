-- REVIEW/REHEARSAL ONLY. Do not install on PRIMARY.
-- Exact source fingerprints captured from PRIMARY 2026-12-22, not approximated
-- from historical migration files. Preserve ordinary function definitions outside
-- the two narrowly scoped candidate guards, fail closed if the originals drift.
begin;
do $install$
declare original text; patched text; first_anchor text:=E'  insert into public.pos_item_ingredient_adjustment_requests(\n';
 locked_anchor text:=E'  if v_order.status::text = \'cancelled\' then\n';
begin
 original:=pg_get_functiondef('public.adjust_pos_item_recipe_stock_tx(uuid,uuid,uuid,uuid,numeric,text,uuid[],uuid,text,text)'::regprocedure);
 if md5(original)<>'2561fc85d464351674ca8b5869f80bd7'
 or length(original)-length(replace(original,first_anchor,''))<>length(first_anchor)
 or length(original)-length(replace(original,locked_anchor,''))<>length(locked_anchor)
 then raise exception 'POS118_RECIPE_ADJUSTMENT_BASELINE_DRIFT'; end if;
 -- Check target identity even on the existing idempotency replay path. Other
 -- tenants/branches do not acquire extra locks; exact stamped orders reject
 -- before any adjustment-request or stock write.
 patched:=replace(original,first_anchor,$guard$
  if p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    perform 1 from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id
      and o.branch_id=p_branch_id and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1' for update nowait;
    if found then raise exception 'POS118_RECIPE_ADJUSTMENT_PROTECTED'; end if;
  end if;
$guard$||first_anchor);
 -- Recheck inside the existing locked canonical order path, including a
 -- transaction that became visible after the first check.
 patched:=replace(patched,locked_anchor,$guard$
  if v_order.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and v_order.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and v_order.device_code='POS-118' and v_order.metadata ? 'pos118_order_v1'
  then raise exception 'POS118_RECIPE_ADJUSTMENT_PROTECTED'; end if;
$guard$||locked_anchor);
 execute patched;
end;
$install$;
do $install$
declare original text; patched text; anchor text:=E'    select coalesce(o.channel, \'\')\n';
begin
 original:=pg_get_functiondef('app.route_inserted_order_items_to_kitchen()'::regprocedure);
 if md5(original)<>'6c5b46fddc05fbd5d312f5f05ed0f511' or length(original)-length(replace(original,anchor,''))<>length(anchor)
 then raise exception 'POS118_KITCHEN_INSERT_BASELINE_DRIFT'; end if;
 -- Existing statement-level automatic routing must not dispatch a stamped
 -- candidate before its explicit transaction permit/line coverage. Do not
 -- disable the trigger or change customer QR / ordinary staff routes.
 patched:=replace(original,anchor,$guard$
    if v_batch.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and v_batch.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and exists(select 1 from public.orders o where o.id=v_batch.order_id and o.tenant_id=v_batch.tenant_id
       and o.branch_id=v_batch.branch_id and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1')
    then continue; end if;
$guard$||anchor);
 execute patched;
end;
$install$;
commit;
