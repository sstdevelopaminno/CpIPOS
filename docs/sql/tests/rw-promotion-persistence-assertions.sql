-- Called inside the existing disposable catalog transaction.
create table public.mobile_members(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status text not null,deleted_at timestamptz,name text not null default 'Synthetic customer',phone text);
grant select,update on public.mobile_members to service_role;
insert into public.mobile_members(id,tenant_id,branch_id,status,deleted_at) values
 ('00000000-0000-0000-0000-000000000c01','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','active',null),
 ('00000000-0000-0000-0000-000000000c02','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','active',null),
 ('00000000-0000-0000-0000-000000000c03','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','inactive',null);
\ir ../rw-promotion-persistence-candidate.sql
do $$begin
 if has_table_privilege('authenticated','public.rw_promotion_config_candidate','select') or has_table_privilege('anon','public.rw_promotion_config_candidate','insert') or has_function_privilege('authenticated','public.rw_promotion_config_save_candidate(uuid,uuid,uuid,integer,jsonb,jsonb,jsonb)','execute') or has_function_privilege('anon','public.rw_promotion_quote_context_candidate(uuid,uuid,uuid,uuid,integer)','execute') then raise exception 'RW_PROMOTION_ACL';end if;
end$$;
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; m uuid:='00000000-0000-0000-0000-000000000c01'; g jsonb:='[{"id":"vip","name":"VIP"}]'; members jsonb:='[{"memberId":"00000000-0000-0000-0000-000000000c01","groupId":"vip"}]'; rules jsonb:='[{"id":"bulk","productId":"00000000-0000-0000-0000-000000000041","groupId":null,"mode":"wholesale","minimumBaseUnits":24,"priority":100,"startsAt":"2026-12-01T00:00:00Z","endsAt":"2027-01-01T00:00:00Z","benefit":{"kind":"percent","bps":500}},{"id":"vip","productId":"00000000-0000-0000-0000-000000000041","groupId":"vip","mode":"both","minimumBaseUnits":1,"priority":200,"startsAt":"2026-12-01T00:00:00Z","endsAt":"2027-01-01T00:00:00Z","benefit":{"kind":"unit_price","unitMinor":1950}}]'; x jsonb;
begin
 if public.rw_promotion_config_read_candidate(t,b,a)<> '{"revision":0,"groups":[],"members":[],"promotions":[]}'::jsonb then raise exception 'RW_PROMOTION_INITIAL';end if;
 x:=public.rw_promotion_config_save_candidate(t,b,a,0,g,members,rules);
 if x<>jsonb_build_object('revision',1,'groups',g,'members',members,'promotions',rules) or public.rw_promotion_config_read_candidate(t,b,a)<>x then raise exception 'RW_PROMOTION_PERSISTENCE';end if;
 if not(public.rw_promotion_quote_context_candidate(t,b,a,m,1) @> jsonb_build_object('memberId',m,'groupId','vip','revision',1,'promotions',rules)) then raise exception 'RW_PROMOTION_MEMBERSHIP';end if;
 if not(public.rw_promotion_quote_context_candidate(t,b,a,null,1) @> jsonb_build_object('memberId',null,'groupId',null,'revision',1,'promotions',jsonb_build_array(rules->0))) or jsonb_array_length(public.rw_promotion_quote_context_candidate(t,b,a,null,1)->'promotions')<>1 then raise exception 'RW_PROMOTION_GROUP_LEAK';end if;
 begin perform public.rw_promotion_config_save_candidate(t,b,a,0,g,members,rules);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_CONFLICT' then raise;end if;end;
 begin perform public.rw_promotion_quote_context_candidate(t,b,a,m,0);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_CONFLICT' then raise;end if;end;
 begin perform public.rw_promotion_quote_context_candidate(t,b,a,'00000000-0000-0000-0000-000000000c02',1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 begin perform public.rw_promotion_config_save_candidate(t,b,a,1,g,'[{"memberId":"00000000-0000-0000-0000-000000000c03","groupId":"vip"}]',rules);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 begin perform public.rw_promotion_config_save_candidate(t,b,a,1,g,members,jsonb_set(rules,'{0,productId}','"00000000-0000-0000-0000-000000000fff"'));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_PRODUCT_DENIED' then raise;end if;end;
 begin perform public.rw_promotion_config_save_candidate(t,b,'00000000-0000-0000-0000-000000000032',1,g,members,rules);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 update public.mobile_members set status='inactive' where id=m;
 begin perform public.rw_promotion_quote_context_candidate(t,b,a,m,1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 update public.mobile_members set status='active' where id=m;
 if public.rw_promotion_config_read_candidate(t,b,a)<>x then raise exception 'RW_PROMOTION_PARTIAL_UPDATE';end if;
 perform public.rw_promotion_config_save_candidate(t,b,a,1,g,'[]',rules);
 if not(public.rw_promotion_quote_context_candidate(t,b,a,m,2) @> '{"groupId":null,"revision":2}') then raise exception 'RW_PROMOTION_REVOKED_MEMBERSHIP';end if;
end $test$;
reset role;
select 'RW PROMOTION PERSISTENCE / CUSTOMER MEMBERSHIP / SCOPED REVISION / REVOKED MEMBERSHIP PASSED (DISPOSABLE)';
