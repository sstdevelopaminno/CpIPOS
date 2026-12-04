\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create schema if not exists app;
-- Minimal synthetic columns needed by the actual captured claim/purge bodies.
alter table public.tenants add column package_id uuid,add column code text;
alter table public.users_profiles add column platform_role text;
alter table public.stock_movements add column created_at timestamptz not null default now();
create table public.orders(id uuid primary key,tenant_id uuid,status text,created_at timestamptz,shift_id uuid);
create table public.shifts(id uuid primary key,tenant_id uuid,status text,closed_at timestamptz,created_at timestamptz);
create table public.payments(id uuid primary key,shift_id uuid,order_id uuid);
create table public.pos_tax_invoices(order_id uuid);
create table public.tenant_data_lifecycle(tenant_id uuid,lifecycle_status text,access_locked boolean,lock_reason text,first_package_started_at timestamptz,trial_expires_at timestamptz,subscription_expires_at timestamptz);
create table public.tenant_access_codes(tenant_id uuid,access_code text,is_active boolean,issued_at timestamptz);
create table public.tenant_lifecycle_deletion_reviews(tenant_id uuid,review_status text,confirmed_at timestamptz,confirmed_by uuid,deletion_review_at timestamptz,access_grace_until timestamptz,mdm_release_required boolean,mdm_release_completed_at timestamptz,service_ended_at timestamptz);
create table public.sales_retention_batches(id uuid primary key default gen_random_uuid(),tenant_id uuid,package_code text,retention_months integer,cutoff_at timestamptz,status text,metadata jsonb,order_count integer,shift_count integer,stock_movement_count integer,range_start_at timestamptz,range_end_at timestamptz,updated_at timestamptz,exported_at timestamptz,email_sent_at timestamptz,purge_after timestamptz,orders_object_path text,items_object_path text,payments_object_path text,shifts_object_path text,stock_movements_object_path text,manifest_object_path text,purged_at timestamptz,purged_order_count integer,purged_shift_count integer,purged_stock_movement_count integer,last_error text);
create table public.sales_retention_batch_orders(order_id uuid primary key,batch_id uuid,tenant_id uuid,order_created_at timestamptz);
create table public.sales_retention_batch_shifts(shift_id uuid primary key,batch_id uuid,tenant_id uuid,shift_closed_at timestamptz);
create table public.sales_retention_batch_stock_movements(stock_movement_id uuid primary key,batch_id uuid,tenant_id uuid,movement_created_at timestamptz);
create function app.sales_retention_months_for_tenant(uuid) returns integer language sql as $$ select 12 $$;
\ir rw-retention-baseline-fixture.sql
-- Mimic current service-only ACLs; replacement must preserve them.
revoke all on function app.claim_due_sales_retention_batch(integer),app.purge_sales_retention_batch(uuid),app.purge_tenant_business_data(uuid),public.it_delete_tenant_cascade(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function app.claim_due_sales_retention_batch(integer),app.purge_sales_retention_batch(uuid),app.purge_tenant_business_data(uuid),public.it_delete_tenant_cascade(uuid,text,text,uuid) to service_role;
\ir ../rw-live-retention-lifecycle-candidate.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; other_t uuid:='00000000-0000-0000-0000-000000000002'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; i uuid:='00000000-0000-0000-0000-000000000051'; o uuid:=gen_random_uuid(); legacy uuid:=gen_random_uuid(); rw uuid:=gen_random_uuid(); batch uuid; ts timestamptz:=now()-interval '2 years'; blocked boolean;
begin
 -- No RW evidence is not an authorization; it only clears this additional gate.
 perform app.rw_assert_tenant_lifecycle_clear_v1(t);
 perform app.rw_assert_tenant_lifecycle_clear_v1(other_t);
 if has_function_privilege('service_role','app.rw_assert_tenant_lifecycle_clear_v1(uuid)','EXECUTE') or has_function_privilege('authenticated','app.claim_due_sales_retention_batch(integer)','EXECUTE') or not has_function_privilege('service_role','app.claim_due_sales_retention_batch(integer)','EXECUTE') then raise exception 'RW_LIFECYCLE_ACL';end if;
 insert into public.orders values(o,t,'completed',ts,null);
 -- Synthetic ledger rows ONLY in rollback fixture. No live insert or transfer claim.
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by,created_at) values(legacy,t,b,i,'sale_deduction',-1,'synthetic legacy',a,ts),(rw,t,b,i,'rw_transfer_receipt',1,'synthetic RW',a,ts);
 batch:=app.claim_due_sales_retention_batch(10);
 if batch is null or (select count(*) from public.sales_retention_batch_stock_movements where batch_id=batch)<>1 or not exists(select 1 from public.sales_retention_batch_stock_movements where batch_id=batch and stock_movement_id=legacy) then raise exception 'RW_RETENTION_CLAIM_MISMATCH';end if;
 if app.claim_due_sales_retention_batch(10) is not null then raise exception 'RW_RETENTION_DUPLICATE_CLAIM';end if;
 update public.sales_retention_batches set status='purge_ready',exported_at=now(),email_sent_at=now(),purge_after=now(),orders_object_path='synthetic',items_object_path='synthetic',payments_object_path='synthetic',shifts_object_path='synthetic',stock_movements_object_path='synthetic',manifest_object_path='synthetic' where id=batch;
 -- Old or contaminated membership must reject before any deletion.
 insert into public.sales_retention_batch_stock_movements values(rw,batch,t,ts);
 begin perform app.purge_sales_retention_batch(batch);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_RETENTION_BATCH_REVIEW_REQUIRED' then raise;end if;end;
 if not exists(select 1 from public.orders where id=o) or (select count(*) from public.stock_movements where id in (legacy,rw))<>2 then raise exception 'RW_CONTAMINATED_BATCH_MUTATED';end if;
 -- Remove only the synthetic fixture membership to exercise a clean reviewed batch.
 delete from public.sales_retention_batch_stock_movements where stock_movement_id=rw;
 -- Separate volatile mutation from read assertions to avoid stale statement snapshots.
 if app.purge_sales_retention_batch(batch)<>1 then raise exception 'RW_LEGACY_PURGE_RETURN';end if;
 if exists(select 1 from public.orders where id=o) then raise exception 'RW_LEGACY_ORDER_NOT_PURGED';end if;
 if exists(select 1 from public.stock_movements where id=legacy) then raise exception 'RW_LEGACY_MOVEMENT_NOT_PURGED';end if;
 if not exists(select 1 from public.stock_movements where id=rw) then raise exception 'RW_PROTECTED_MOVEMENT_PURGED';end if;
 if not exists(select 1 from public.sales_retention_batches where id=batch and status='purged' and purged_stock_movement_count=1) then raise exception 'RW_PURGE_COUNTS';end if;
 begin perform app.purge_tenant_business_data(t);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TENANT_LIFECYCLE_REVIEW_REQUIRED' then raise;end if;end;
 perform app.rw_assert_tenant_lifecycle_clear_v1(other_t);
 -- Existing IT auth/review remains required before the additional RW hold.
 update public.users_profiles set platform_role='it_support' where id=a;
 update public.tenants set is_active=false,code='SYNTHETIC' where id=t;
 insert into public.tenant_data_lifecycle(tenant_id,lifecycle_status,access_locked,lock_reason,trial_expires_at) values(t,'inactive',true,'tenant_deletion_confirmed',ts);
 insert into public.tenant_lifecycle_deletion_reviews(tenant_id,review_status,confirmed_at,confirmed_by,deletion_review_at,access_grace_until,mdm_release_required,service_ended_at) values(t,'ready_to_delete',now(),a,ts,ts,false,ts);
 begin perform public.it_delete_tenant_cascade(t,'WRONG','synthetic test',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'tenant_delete_confirmation_failed' then raise;end if;end;
 begin perform public.it_delete_tenant_cascade(t,'SYNTHETIC','synthetic test',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TENANT_LIFECYCLE_REVIEW_REQUIRED' then raise;end if;end;
 if not exists(select 1 from public.tenants where id=t) or not exists(select 1 from public.stock_movements where id=rw) then raise exception 'RW_LIFECYCLE_DATA_LOST';end if;
 -- Even a dormant enrollment without posted history requires review.
 delete from public.stock_movements where id=rw;
 insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values(t,b,'disabled',a,'synthetic enrollment');
 begin perform app.rw_assert_tenant_lifecycle_clear_v1(t);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TENANT_LIFECYCLE_REVIEW_REQUIRED' then raise;end if;end;
 perform app.rw_assert_tenant_lifecycle_clear_v1(other_t);
end $test$;
\ir ../rw-checkout-foundation-candidate.sql
\ir ../rw-checkout-retention-candidate.sql
do $rw_checkout_test$
declare t uuid:='00000000-0000-0000-0000-000000000001';u uuid:='00000000-0000-0000-0000-000000000002';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';i uuid:='00000000-0000-0000-0000-000000000051';
 req uuid:=gen_random_uuid();oid uuid:=gen_random_uuid();legacy uuid:=gen_random_uuid();movement uuid:=gen_random_uuid();sid uuid:=gen_random_uuid();batch uuid;old_batch uuid;ts timestamptz:=now()-interval '2 years';
begin
 update public.tenants set is_active=true where id in(t,u);
 insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by) values(t,b,'synthetic retention review',a);
 if app.rw_checkout_retention_hold_candidate(t) then raise exception 'RW_EMPTY_ENROLLMENT_HELD';end if;
 begin perform app.rw_assert_tenant_lifecycle_clear_v1(t);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CHECKOUT_OFFBOARD_REVIEW_REQUIRED' then raise;end if;end;
 insert into public.shifts(id,tenant_id,status,closed_at,created_at) values(sid,t,'closed',ts,ts);
 insert into public.orders values(oid,t,'completed',ts,sid);
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,created_at) values(movement,t,b,i,'sale_deduction',-6,'synthetic RW', 'orders',oid,a,ts);
 -- Simulate an archive batch claimed before new RW history appears.
 old_batch:=app.claim_due_sales_retention_batch(10);
 if old_batch is null or not exists(select 1 from public.sales_retention_batch_orders where batch_id=old_batch and order_id=oid) then raise exception 'RW_PREEXISTING_BATCH_MISSING';end if;
 update public.sales_retention_batches set status='purge_ready',exported_at=now(),email_sent_at=now(),purge_after=now(),orders_object_path='synthetic',items_object_path='synthetic',payments_object_path='synthetic',shifts_object_path='synthetic',stock_movements_object_path='synthetic',manifest_object_path='synthetic' where id=old_batch;
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot)
 values(t,b,req,oid,a,req,req,sid,1,'wholesale',repeat('a',64),'[{}]','inclusive',700,req,'fixture-1',2400,240,2019,141,2160,'{}');
 insert into public.rw_checkout_quote_lines values(t,b,req,req,req,now(),'carton',1,6,6,400,2400,0,240,2019,141,2160,1200);
 insert into public.rw_checkout_tenders values(t,b,req,'synthetic retention',repeat('b',64),1160,1000,2000,840,'{}');
 insert into public.rw_checkout_transfer_uses values(t,b,req,req,repeat('c',64),1000,now(),now()+interval '1 hour');
 insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,buyer_snapshot,item_snapshot,identity_hash) values(t,b,req,'{"name":"fixture"}',null,'[{}]',repeat('d',64));
 if not app.rw_checkout_retention_hold_candidate(t) or app.rw_checkout_retention_hold_candidate(u) then raise exception 'RW_HOLD_SCOPE';end if;
 begin perform app.purge_sales_retention_batch(old_batch);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CHECKOUT_RETENTION_REVIEW_REQUIRED' then raise;end if;end;
 if not exists(select 1 from public.orders where id=oid) or not exists(select 1 from public.stock_movements where id=movement) or not exists(select 1 from public.shifts where id=sid) or not exists(select 1 from public.sales_retention_batches where id=old_batch and status='purge_ready') then raise exception 'RW_HOLD_DATA_LOST';end if;
 insert into public.orders values(gen_random_uuid(),t,'completed',ts,null),(legacy,u,'completed',ts,null);
 batch:=app.claim_due_sales_retention_batch(10);
 if batch is null or not exists(select 1 from public.sales_retention_batch_orders where batch_id=batch and order_id=legacy) or exists(select 1 from public.sales_retention_batch_orders where batch_id=batch and tenant_id=t) then raise exception 'RW_OTHER_TENANT_CLAIM';end if;
 if app.claim_due_sales_retention_batch(10) is not null then raise exception 'RW_HELD_TENANT_RECLAIM';end if;
 update public.sales_retention_batches set status='purge_ready',exported_at=now(),email_sent_at=now(),purge_after=now(),orders_object_path='synthetic',items_object_path='synthetic',payments_object_path='synthetic',shifts_object_path='synthetic',stock_movements_object_path='synthetic',manifest_object_path='synthetic' where id=batch;
 -- Even a foreign-tenant batch with contaminated membership must reject.
 insert into public.sales_retention_batch_orders values(gen_random_uuid(),batch,t,ts);
 -- The simulated real order/movement is already assigned to the old batch;
 -- reassign movement membership within a savepoint, then require denial.
 begin
 update public.sales_retention_batch_stock_movements set batch_id=batch where stock_movement_id=movement;
 perform app.purge_sales_retention_batch(batch);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_CHECKOUT_RETENTION_REVIEW_REQUIRED' then raise;end if;end;
 delete from public.sales_retention_batch_orders where batch_id=batch and tenant_id=t;
 if app.purge_sales_retention_batch(batch)<>1 then raise exception 'RW_OTHER_TENANT_PURGE';end if;
 if exists(select 1 from public.orders where id=legacy) then raise exception 'RW_OTHER_TENANT_ORDER_REMAINS';end if;
 begin perform app.purge_tenant_business_data(t);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CHECKOUT_OFFBOARD_REVIEW_REQUIRED' then raise;end if;end;
 update public.tenants set is_active=false where id=t;
 begin perform public.it_delete_tenant_cascade(t,'SYNTHETIC','synthetic test',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CHECKOUT_OFFBOARD_REVIEW_REQUIRED' then raise;end if;end;
 if (select count(*) from public.rw_checkout_quotes where request_id=req)<>1 or (select count(*) from public.rw_checkout_document_identity where request_id=req)<>1 or (select count(*) from public.rw_checkout_transfer_uses where request_id=req)<>1 then raise exception 'RW_OFFBOARD_DATA_LOST';end if;
 if has_function_privilege('service_role','app.rw_checkout_retention_hold_candidate(uuid)','execute') or has_function_privilege('authenticated','app.purge_sales_retention_batch(uuid)','execute') then raise exception 'RW_RETENTION_ACL';end if;
end $rw_checkout_test$;
select 'RW CHECKOUT RETENTION / OFFBOARD REVIEW HOLD PASSED';

rollback;
select 'RW RETENTION CLAIM PURGE AND TENANT REVIEW HOLD PASSED';
