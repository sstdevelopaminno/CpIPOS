-- Review only. No live installation until manual-review, payment, cancellation,
-- stock, and native/physical print regression passes.
begin;
create or replace function public.pos118_quote_qr_portions(p_tenant_id uuid,p_branch_id uuid,p_items jsonb)
returns jsonb language plpgsql security definer set search_path to pg_catalog,public,app as $$
declare v_item jsonb; v_product uuid; v_price numeric; v_snap jsonb; v_label text; v_out jsonb:='[]'; v_count integer:=0;
begin
 if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'POS118_PORTION_INVALID'; end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
 for v_item in select value from jsonb_array_elements(p_items) loop
   v_product:=(v_item->>'product_id')::uuid;
   if jsonb_typeof(v_item->'quantity') is distinct from 'number' or coalesce(v_item->>'quantity','') !~ '^[1-9][0-9]?$'
      or jsonb_typeof(v_item->'quoted_unit_price') is distinct from 'number' then raise exception 'POS118_PORTION_INVALID'; end if;
   v_count:=v_count+(v_item->>'quantity')::integer;
   if v_count>99 then raise exception 'POS118_PORTION_INVALID'; end if;
   v_label:=null;
   if v_item ? 'ingredient_portions' then
      v_snap:=app.pos118_qr_portion_snapshot(p_tenant_id,p_branch_id,v_product,v_item->'ingredient_portions');
      v_price:=(v_snap->>'unit_price')::numeric; v_label:=v_snap->>'option_notes';
   else
      if exists(select 1 from public.product_modifier_groups g where g.tenant_id=p_tenant_id and g.branch_id=p_branch_id and g.product_id=v_product and g.is_active) then raise exception 'POS118_PORTION_INVALID'; end if;
      select price into strict v_price from public.products where tenant_id=p_tenant_id and branch_id=p_branch_id and id=v_product and is_active and deleted_at is null;
   end if;
   if v_price is distinct from (v_item->>'quoted_unit_price')::numeric then raise exception 'POS118_PORTION_PRICE_CHANGED'; end if;
   v_out:=v_out||jsonb_build_array(jsonb_build_object('unit_price',v_price,'label',v_label));
 end loop;
 return v_out;
end; $$;
revoke all on function public.pos118_quote_qr_portions(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.pos118_quote_qr_portions(uuid,uuid,jsonb) to service_role;

-- Only called from authenticated staff review after the existing claim.
create or replace function public.pos118_accept_qr_portions_tx(p_qr_session_id uuid,p_request_id text,p_items jsonb,p_note text,p_review_submission_id uuid,p_tenant_id uuid,p_branch_id uuid)
returns table(submission_id uuid, order_id uuid, order_no text, table_id uuid, table_session_id uuid, subtotal numeric,tax_total numeric,grand_total numeric,duplicate_request boolean)
language plpgsql security definer set search_path to pg_catalog,public,app set lock_timeout to '5s' as $$
#variable_conflict use_column
declare v_review record;
begin
 if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
 select * into strict v_review from public.table_qr_orders r where r.id=p_review_submission_id and r.qr_session_id=p_qr_session_id
   and r.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and r.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and r.review_status='kitchen_confirming' and r.order_id is null
   and r.payload->>'portion_contract'='pos118_v1';
 if p_request_id is distinct from left('pos-qr-review-'||p_review_submission_id::text||'-accept:kitchen-confirm:'||p_review_submission_id::text,120)
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<1
    or exists (select 1 from (select value,count(*) n from jsonb_array_elements(p_items) group by value) requested
      where requested.n > (select count(*) from jsonb_array_elements(v_review.payload->'items') existing(value) where existing.value-'note'=requested.value)) then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 return query select * from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note);
end; $$;
revoke all on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid) to service_role;
commit;
