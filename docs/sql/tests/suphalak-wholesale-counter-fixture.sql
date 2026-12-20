-- Disposable fixture only; use existing canonical functions and synthetic records.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create table public.pos_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,shift_id uuid not null,status text not null,revoked_at timestamptz,expires_at timestamptz not null);
insert into public.tenants(id) values('5abc8248-7218-43fa-8e93-a3c64b74b81e');
insert into public.branches(id,tenant_id) values('deb0edfd-28eb-4e4f-ac2b-b31521818f71','5abc8248-7218-43fa-8e93-a3c64b74b81e'),('00000000-0000-0000-0000-000000000099','5abc8248-7218-43fa-8e93-a3c64b74b81e');
insert into public.shifts values('00000000-0000-0000-0000-000000000801','5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71','open');
insert into public.pos_sessions values('00000000-0000-0000-0000-000000000802','5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000801','active',null,now()+interval '1 hour');
insert into public.branch_inventory_settings values('5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71',false);
insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode,price,metadata) values('00000000-0000-0000-0000-000000000803','5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71','TEST-ONLY','recipe_deduction',65,'{"rw_wholesale_price":58}');
insert into public.ingredients values('00000000-0000-0000-0000-000000000804','5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71','TEST STOCK','piece',12,50);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values('5abc8248-7218-43fa-8e93-a3c64b74b81e','deb0edfd-28eb-4e4f-ac2b-b31521818f71','00000000-0000-0000-0000-000000000803','00000000-0000-0000-0000-000000000804',1);
