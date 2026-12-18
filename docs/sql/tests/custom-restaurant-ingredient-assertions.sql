do $$ begin
  if current_database() <> 'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
  if has_table_privilege('authenticated','public.custom_restaurant_ingredient_choices','SELECT') then raise exception 'PUBLIC_AUTHENTICATED_TABLE_ACCESS'; end if;
  if has_function_privilege('anon','public.custom_restaurant_save_ingredient_choice(uuid,uuid,uuid,uuid,integer,boolean,integer,integer,text,text,integer)','EXECUTE') then raise exception 'ANON_RPC_ACCESS'; end if;
  if not exists(select 1 from storage.buckets where id='custom-restaurant-ingredient-media' and not public and file_size_limit=131072) then raise exception 'PRIVATE_THUMBNAIL_BUCKET_REQUIRED'; end if;
  if not exists(select 1 from package_feature_catalog where code='custom_restaurant_franchise' and not included_by_default and default_monthly_price=0) then raise exception 'UNEXPECTED_PACKAGE_CHANGE'; end if;
end $$;

set role service_role;
do $$
declare t uuid:='00000000-0000-0000-0000-000000000001';
  b uuid:='00000000-0000-0000-0000-000000000011';
  i uuid:='00000000-0000-0000-0000-000000000021';
  u uuid:='00000000-0000-0000-0000-000000000099';
  result jsonb;
  path text:=t::text||'/'||b::text||'/'||i::text||'/synthetic.webp';
begin
  result:=public.custom_restaurant_save_ingredient_choice(t,b,i,u,0,true,500,5,'keep',null,0);
  if (result->>'revision')::integer <> 1 then raise exception 'FIRST_REVISION_FAILED'; end if;
  if not exists(select 1 from public.custom_restaurant_ingredient_choices where tenant_id=t and branch_id=b and ingredient_id=i and extra_price_satang=500 and is_choice) then raise exception 'PRICE_SNAPSHOT_FAILED'; end if;
  begin
    perform public.custom_restaurant_save_ingredient_choice(t,b,i,u,0,true,0,5,'keep',null,0);
    raise exception 'STALE_REVISION_ACCEPTED';
  exception when raise_exception then
    if SQLERRM <> 'RESTAURANT_INGREDIENT_REVISION_CONFLICT' then raise; end if;
  end;
  begin
    perform public.custom_restaurant_save_ingredient_choice(t,'00000000-0000-0000-0000-000000000012',i,u,0,true,500,5,'keep',null,0);
    raise exception 'WRONG_BRANCH_ACCEPTED';
  exception when raise_exception then
    if SQLERRM <> 'RESTAURANT_INGREDIENT_OUT_OF_SCOPE' then raise; end if;
  end;
  begin
    perform public.custom_restaurant_save_ingredient_choice('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000013',i,u,0,true,500,5,'keep',null,0);
    raise exception 'WRONG_TENANT_ACCEPTED';
  exception when raise_exception then
    if SQLERRM <> 'RESTAURANT_INGREDIENT_OUT_OF_SCOPE' then raise; end if;
  end;
  begin
    perform public.custom_restaurant_save_ingredient_choice(t,b,i,u,1,true,0,5,'replace','other/path.webp',100);
    raise exception 'WRONG_IMAGE_SCOPE_ACCEPTED';
  exception when raise_exception then
    if SQLERRM <> 'RESTAURANT_INGREDIENT_IMAGE_INVALID' then raise; end if;
  end;
  result:=public.custom_restaurant_save_ingredient_choice(t,b,i,u,1,true,0,5,'replace',path,100);
  if (result->>'revision')::integer <> 2 then raise exception 'IMAGE_REVISION_FAILED'; end if;
  result:=public.custom_restaurant_save_ingredient_choice(t,b,i,u,2,true,null,7,'remove',null,0);
  if result->>'old_image_path' <> path or not exists(select 1 from public.custom_restaurant_ingredient_choices where tenant_id=t and branch_id=b and ingredient_id=i and revision=3 and extra_price_satang is null and image_bytes=0) then raise exception 'IMAGE_REMOVE_OR_UNCONFIGURED_PRICE_FAILED'; end if;
  if (select quantity_on_hand from ingredients where id=i) <> 100 then raise exception 'STOCK_CHANGED'; end if;
end $$;
reset role;
select 'CUSTOM RESTAURANT INGREDIENT SQL ASSERTIONS PASSED';
