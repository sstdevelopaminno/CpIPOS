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

-- Only called by the authenticated staff route. Review row, order/stock and
-- terminal review state commit together; no externally visible claim.
create or replace function public.pos118_accept_qr_portions_tx(p_qr_session_id uuid,p_request_id text,p_items jsonb,p_note text,p_review_submission_id uuid,p_tenant_id uuid,p_branch_id uuid,p_actor_user_id uuid)
returns table(submission_id uuid, order_id uuid, order_no text, table_id uuid, table_session_id uuid, subtotal numeric,tax_total numeric,grand_total numeric,duplicate_request boolean,review_status text)
language plpgsql security definer set search_path to pg_catalog,public,app set lock_timeout to '5s' as $$
#variable_conflict use_column
declare v_review record; v_result record; v_status text;
begin
 if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid or p_actor_user_id is null then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
 select * into strict v_review from public.table_qr_orders r where r.id=p_review_submission_id and r.qr_session_id=p_qr_session_id
   and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
   and r.payload->>'portion_contract'='pos118_v1' for update;
 if p_request_id is distinct from left('pos-qr-review-'||p_review_submission_id::text||'-accept:kitchen-confirm:'||p_review_submission_id::text,120)
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<1
    or jsonb_typeof(v_review.payload->'items') is distinct from 'array'
    or nullif(trim(coalesce(p_note,'')),'') is distinct from nullif(trim(coalesce(v_review.payload->>'note','')),'')
    or exists (select 1 from (select value,count(*) n from jsonb_array_elements(p_items) group by value) requested
      where requested.n > (select count(*) from jsonb_array_elements(v_review.payload->'items') existing(value) where existing.value-'note'=requested.value)) then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 if v_review.review_status in ('accepted','partially_accepted') then
    if v_review.order_id is null or v_review.kitchen_submission_id is null or v_review.payload->'accepted_portion_items' is distinct from p_items then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
    select * into strict v_result from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note);
    if not v_result.duplicate_request or v_result.order_id is distinct from v_review.order_id or v_result.submission_id is distinct from v_review.kitchen_submission_id then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
    return query select v_result.submission_id,v_result.order_id,v_result.order_no,v_result.table_id,v_result.table_session_id,v_result.subtotal,v_result.tax_total,v_result.grand_total,true,v_review.review_status::text;
    return;
 end if;
 if v_review.review_status is distinct from 'pending_pos_review' or v_review.order_id is not null then raise exception 'POS118_PORTION_REVIEW_NOT_PENDING'; end if;
 select * into strict v_result from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note);
 if v_result.order_id is null or v_result.submission_id is null or v_result.table_id is distinct from v_review.table_id or v_result.table_session_id is distinct from v_review.table_session_id then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 v_status:=case when jsonb_array_length(p_items)=jsonb_array_length(v_review.payload->'items') then 'accepted' else 'partially_accepted' end;
 update public.table_qr_orders r set order_id=v_result.order_id,review_status=v_status,kitchen_submission_id=v_result.submission_id,
    reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),
    payload=r.payload||jsonb_build_object('accepted_portion_items',p_items,'review_status',v_status,'kitchen_status','sent_after_staff_confirmation')
   where r.id=p_review_submission_id and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.review_status='pending_pos_review';
 if not found then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 return query select v_result.submission_id,v_result.order_id,v_result.order_no,v_result.table_id,v_result.table_session_id,v_result.subtotal,v_result.tax_total,v_result.grand_total,v_result.duplicate_request,v_status;
end; $$;
revoke all on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid,uuid) to service_role;
-- Direct QR checkout is the currently configured POS118 path (cashier review off).
-- Server-only; the database checks the actual persisted policy and QR scope.
create or replace function public.pos118_submit_qr_portions_tx(p_qr_session_id uuid,p_request_id text,p_items jsonb,p_note text)
returns table(submission_id uuid,order_id uuid,order_no text,table_id uuid,table_session_id uuid,subtotal numeric,tax_total numeric,grand_total numeric,duplicate_request boolean)
language plpgsql security definer set search_path to pg_catalog,public,app set lock_timeout to '5s' as $$
declare v_policy boolean;
begin
  if not exists(select 1 from public.table_qr_sessions q where q.id=p_qr_session_id and q.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and q.branch_id='98845064-c288-42ad-bf7c-80185e40c90b') then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
  if p_request_id like 'pos-qr-review-%' then raise exception 'POS118_PORTION_REQUEST_CONFLICT'; end if;
  select table_qr_cashier_review_required into v_policy from public.tenant_pos_notification_settings
    where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and branch_id='98845064-c288-42ad-bf7c-80185e40c90b' for share;
  if v_policy is distinct from false then raise exception 'POS118_PORTION_REVIEW_REQUIRED'; end if;
  return query select * from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note,false);
end; $$;
revoke all on function public.pos118_submit_qr_portions_tx(uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.pos118_submit_qr_portions_tx(uuid,text,jsonb,text) to service_role;
commit;
