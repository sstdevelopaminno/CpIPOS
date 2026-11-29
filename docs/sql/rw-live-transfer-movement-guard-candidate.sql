-- Candidate only. Production requires separate committed ALTER TYPE migration
-- ADD VALUE 'rw_transfer_receipt' and consumer/report compatibility review.
-- Existing manual adjustment trigger is NOT modified.
create unique index rw_transfer_receipt_request_unique on public.stock_movements(tenant_id,branch_id,request_id)
 where ref_table='rw_warehouse_transfers' and request_id is not null;
create function public.rw_validate_transfer_stock_movement_v1()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $guard$
begin
 -- Existing browser roles retain legacy table grants under RLS. RW receipts
 -- are append-only, including against UPDATE-to-RW and DELETE of RW rows.
 if tg_op='DELETE' then
  if old.movement_type::text='rw_transfer_receipt' then raise exception 'RW_TRANSFER_MOVEMENT_IMMUTABLE';end if;
  return old;
 end if;
 if tg_op='UPDATE' then
  if old.movement_type::text='rw_transfer_receipt' or new.movement_type::text='rw_transfer_receipt' then raise exception 'RW_TRANSFER_MOVEMENT_IMMUTABLE';end if;
  return new;
 end if;
 if new.movement_type::text<>'rw_transfer_receipt' then return new;end if;
 if current_user<>'service_role' then raise exception 'RW_TRANSFER_MOVEMENT_FORBIDDEN';end if;
 if new.ref_table is distinct from 'rw_warehouse_transfers' or new.ref_id is null or new.request_id is null
 or new.approval_id is not null or new.quantity_delta is null or new.quantity_delta<=0
 or new.quantity_delta<>trunc(new.quantity_delta)
 then raise exception 'RW_TRANSFER_MOVEMENT_INVALID';end if;
 if not exists(
 select 1 from public.rw_warehouse_commands c
 join public.rw_warehouse_ledger g on g.tenant_id=c.tenant_id and g.request_id=c.request_id
 join public.rw_warehouse_transfers h on h.tenant_id=g.tenant_id and h.id=g.transfer_id and h.warehouse_id=g.warehouse_id
 join public.rw_warehouse_transfer_lines l on l.tenant_id=h.tenant_id and l.transfer_id=h.id and l.sku=g.sku
 where c.tenant_id=new.tenant_id and c.actor_id=new.created_by
 and new.request_id='rw-receive:'||c.request_id::text
 and c.payload->>'operation'='rw_live_branch_receive'
 and c.payload->>'branch_id'=new.branch_id::text
 and c.payload->>'transfer_id'=new.ref_id::text
 and c.payload->>'sku'=l.sku and c.payload->>'quantity'=new.quantity_delta::bigint::text
 and h.destination_branch_id=new.branch_id and h.id=new.ref_id
 and h.status in ('in_transit','partially_received')
 and h.approved_by is not null and h.approved_by<>h.created_by
 and g.event='branch_receipt' and g.branch_delta=new.quantity_delta
 and l.destination_ingredient_id=new.ingredient_id
 ) then raise exception 'RW_TRANSFER_MOVEMENT_UNVERIFIED';end if;
 return new;
end $guard$;
revoke all on function public.rw_validate_transfer_stock_movement_v1() from public,anon,authenticated;
grant execute on function public.rw_validate_transfer_stock_movement_v1() to service_role;
create trigger trg_rw_transfer_stock_movement before insert or update or delete on public.stock_movements
 for each row execute function public.rw_validate_transfer_stock_movement_v1();
