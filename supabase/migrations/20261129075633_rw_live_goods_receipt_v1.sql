-- Install reviewed GR RPC, branch activation default off.
begin;
set local lock_timeout='3s';
-- Candidate only; install in disposable rollback test. No direct cost input,
-- no arbitrary inbound endpoint, no branch stock, VAT, AP settlement or GL.
alter table public.rw_live_branch_release add column goods_receipt_enabled boolean not null default false;
grant update(quantity,carrying_minor) on public.rw_warehouse_balances to service_role;
grant update(received_quantity,received_cost_minor) on public.rw_verified_purchase_lines to service_role;
grant insert on public.rw_warehouse_commands,public.rw_warehouse_ledger,public.rw_purchase_receipt_events to service_role;
create unique index rw_live_gr_evidence_unique on public.rw_warehouse_commands
 (tenant_id,(payload->>'purchase_line_id'),(payload->>'evidence_ref'))
 where payload->>'operation'='rw_live_goods_receipt';
create function public.rw_live_receive_po_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid,p_line uuid,p_request uuid,p_quantity bigint,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $gr$
declare h public.rw_purchase_orders%rowtype; l public.rw_purchase_order_lines%rowtype; v public.rw_verified_purchase_lines%rowtype;
 prior public.rw_warehouse_commands%rowtype; payload jsonb; response jsonb;
 next_qty bigint; next_cost bigint; cost bigint; stock_qty bigint; stock_cost bigint;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and purchasing_enabled and goods_receipt_enabled)
 then raise exception 'RW_GR_NOT_ENABLED';end if;
 if p_order is null or p_line is null or p_request is null or p_quantity is null or p_quantity not between 1 and 99999999999999
 or p_evidence is null or p_evidence<>btrim(p_evidence) or length(p_evidence) not between 8 and 120 then raise exception 'INVALID_PURCHASE_RECEIPT';end if;
 payload:=jsonb_build_object('operation','rw_live_goods_receipt','branch_id',p_branch,'order_id',p_order,'purchase_line_id',p_line,'quantity',p_quantity,'evidence_ref',p_evidence);
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if prior.actor_id<>p_actor or prior.payload<>payload then raise exception 'REQUEST_CONFLICT';end if;
  if not exists(select 1 from public.rw_purchase_receipt_events e where e.tenant_id=p_tenant and e.request_id=p_request and e.purchase_line_id=p_line and e.actor_id=p_actor and e.quantity=p_quantity and e.response=prior.result) then raise exception 'RW_GR_REPLAY_MISMATCH';end if;
  return prior.result;
 end if;
 select * into h from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='approved' for share;
 if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND';end if;
 select * into l from public.rw_purchase_order_lines where tenant_id=p_tenant and order_id=p_order and id=p_line;
 if not found then raise exception 'PURCHASE_LINE_NOT_FOUND';end if;
 select * into v from public.rw_verified_purchase_lines where tenant_id=p_tenant and id=p_line for update;
 if not found or v.source_document<>'rw-po:'||h.id::text or v.source_line<>l.line_no or v.warehouse_id<>l.warehouse_id or v.sku<>l.sku or v.currency<>h.currency or v.ordered_quantity<>l.quantity or v.net_cost_minor<>l.net_minor or v.verified_by<>h.approved_by
 then raise exception 'RW_GR_SOURCE_MISMATCH';end if;
 if exists(select 1 from public.rw_warehouse_commands c where c.tenant_id=p_tenant and c.payload->>'operation'='rw_live_goods_receipt' and c.payload->>'purchase_line_id'=p_line::text and c.payload->>'evidence_ref'=p_evidence) then raise exception 'RW_GR_EVIDENCE_REUSED';end if;
 if p_quantity>v.ordered_quantity-v.received_quantity then raise exception 'PURCHASE_OVER_RECEIPT';end if;
 perform 1 from public.rw_warehouses where tenant_id=p_tenant and id=v.warehouse_id and active;
 if not found then raise exception 'WAREHOUSE_NOT_FOUND';end if;
 next_qty:=v.received_quantity+p_quantity;
 next_cost:=round(v.net_cost_minor::numeric*next_qty/v.ordered_quantity)::bigint;
 cost:=next_cost-v.received_cost_minor;
 if cost<0 then raise exception 'PURCHASE_COST_INCONSISTENT';end if;
 update public.rw_warehouse_balances set quantity=quantity+p_quantity,carrying_minor=carrying_minor+cost
 where tenant_id=p_tenant and warehouse_id=v.warehouse_id and sku=v.sku returning quantity,carrying_minor into stock_qty,stock_cost;
 if not found then raise exception 'SKU_NOT_REGISTERED';end if;
 update public.rw_verified_purchase_lines set received_quantity=next_qty,received_cost_minor=next_cost where tenant_id=p_tenant and id=p_line;
 response:=jsonb_build_object('purchase_line_id',p_line,'received_quantity',next_qty,'remaining_quantity',v.ordered_quantity-next_qty,
 'receipt_cost_minor',cost,'received_cost_minor',next_cost,'remaining_cost_minor',v.net_cost_minor-next_cost,
 'warehouse_quantity',stock_qty::text,'warehouse_carrying_minor',stock_cost::text,'gl_posted',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,payload,response);
 insert into public.rw_warehouse_ledger(tenant_id,request_id,warehouse_id,sku,event,warehouse_delta,transit_delta,branch_delta,warehouse_value_delta,transit_value_delta,branch_value_delta)
 values(p_tenant,p_request,v.warehouse_id,v.sku,'warehouse_receipt',p_quantity,0,0,cost,0,0);
 insert into public.rw_purchase_receipt_events(tenant_id,request_id,purchase_line_id,actor_id,quantity,cost_minor,response)
 values(p_tenant,p_request,p_line,p_actor,p_quantity,cost,response);
 return response;
end $gr$;
revoke all on function public.rw_live_receive_po_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.rw_live_receive_po_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,text) to service_role;

commit;
