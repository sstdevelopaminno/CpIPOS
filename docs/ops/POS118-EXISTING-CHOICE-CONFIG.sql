-- Configuration of existing catalog records only. NO schema migration, new database or transaction engine.
-- Run ONLY after reviewed scoped code deploy and explicit owner approval; no historical order/stock writes.
-- Owner: first portion included; flat noodles +10 baht per additional portion. Other extras unset.
begin;
do $$
declare
 t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
 b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
 flat constant uuid := 'f17d5446-abdf-4ad2-a64e-c02c4df7acc2';
 v_product_ids constant uuid[] := array['3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8','f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f','4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84','dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
 v_ingredient_ids constant uuid[] := array['e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2','59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
 p uuid; i uuid; j uuid; n integer; g_first uuid; g_extra uuid; opt uuid;
begin
 if (select count(*) from public.branch_devices where tenant_id=t and branch_id=b and is_active)<>1
   or not exists(select 1 from public.branch_devices where id='03af6b52-18e3-4a55-a480-8d10ba51d354' and tenant_id=t and branch_id=b and device_code='POS-118' and is_active)
 then raise exception 'POS118_DEVICE_SCOPE_CHANGED'; end if;
 if (select count(*) from public.ingredients where tenant_id=t and branch_id=b and id=any(v_ingredient_ids) and base_unit='gram')<>7
   or not exists(select 1 from public.ingredients where tenant_id=t and branch_id=b and id=flat and name='บะหมี่แบน')
 then raise exception 'POS118_INGREDIENT_SCOPE_CHANGED'; end if;
 if (select count(*) from public.products where tenant_id=t and branch_id=b and id=any(v_product_ids) and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction')<>8
 then raise exception 'POS118_PRODUCT_SCOPE_CHANGED'; end if;
 if exists(select 1 from public.product_modifier_groups where tenant_id=t and branch_id=b and product_id=any(v_product_ids))
 then raise exception 'POS118_EXISTING_CHOICE_ALREADY_CONFIGURED'; end if;
 foreach p in array v_product_ids loop
  if (select count(*) from public.recipes where tenant_id=t and branch_id=b and product_id=p)<>7
     or (select count(distinct ingredient_id) from public.recipes where tenant_id=t and branch_id=b and product_id=p and ingredient_id=any(v_ingredient_ids) and quantity_per_item=1 and not applies_when_takeaway_only)<>7
  then raise exception 'POS118_RECIPE_CHANGED:%',p; end if;
  insert into public.product_modifier_groups(tenant_id,branch_id,product_id,name,selection_type,is_required,min_select,max_select,sort_order)
   values(t,b,p,'POS118_NOODLE_FIRST','single',true,1,1,0) returning id into g_first;
  insert into public.product_modifier_groups(tenant_id,branch_id,product_id,name,selection_type,is_required,min_select,max_select,sort_order)
   values(t,b,p,'POS118_NOODLE_EXTRA','multiple',false,0,7,1) returning id into g_extra;
  foreach i in array v_ingredient_ids loop
   insert into public.product_modifier_options(tenant_id,branch_id,group_id,name,price_delta)
    values(t,b,g_first,'POS118_FIRST:'||i::text,0) returning id into opt;
   foreach j in array v_ingredient_ids loop
    if j<>i then
     insert into public.product_modifier_option_ingredients(tenant_id,branch_id,option_id,ingredient_id,quantity_delta_per_item)
      values(t,b,opt,j,-1);
    end if;
   end loop;
  end loop;
  for n in 1..23 loop
   insert into public.product_modifier_options(tenant_id,branch_id,group_id,name,price_delta)
    values(t,b,g_extra,'POS118_EXTRA:'||flat::text||':'||n::text,10*n) returning id into opt;
   insert into public.product_modifier_option_ingredients(tenant_id,branch_id,option_id,ingredient_id,quantity_delta_per_item)
    values(t,b,opt,flat,n);
  end loop;
 end loop;
end $$;
commit;
