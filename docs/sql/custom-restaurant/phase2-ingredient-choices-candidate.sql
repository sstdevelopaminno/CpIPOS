-- Source candidate only. NOT an applied migration. Validate in synthetic PostgreSQL
-- and review the release plan before registering as an authorized migration.
begin;

create table if not exists public.custom_restaurant_ingredient_choices (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  is_choice boolean not null default false,
  extra_price_satang integer null check (extra_price_satang between 0 and 99999999),
  sort_order integer not null default 100 check (sort_order between 0 and 99999),
  image_object_path text null,
  image_bytes integer not null default 0 check (image_bytes between 0 and 131072),
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  primary key (tenant_id, branch_id, ingredient_id),
  check ((image_object_path is null and image_bytes = 0) or
    (image_object_path is not null and image_bytes > 0 and
     image_object_path like tenant_id::text || '/' || branch_id::text || '/' || ingredient_id::text || '/%'))
);
alter table public.custom_restaurant_ingredient_choices enable row level security;
revoke all on public.custom_restaurant_ingredient_choices from public, anon, authenticated;
grant select, insert, update, delete on public.custom_restaurant_ingredient_choices to service_role;

-- Private ingredient thumbnails in the existing CpiPOS-001 storage project.
-- No anonymous access policy. Files are bounded and scope-checked by the server.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('custom-restaurant-ingredient-media', 'custom-restaurant-ingredient-media', false, 131072,
  array['image/webp','image/jpeg','image/png'])
on conflict (id) do nothing;

-- Existing catalog; no package inclusion, no entitlement grant, no billing change.
insert into public.package_feature_catalog (code, name, description, default_monthly_price,
  default_yearly_price, default_perpetual_price, included_by_default, priced_per_branch, is_active)
values ('custom_restaurant_franchise', 'CUSTOM Restaurant & Franchise',
  'Explicit restaurant franchise capability; enable by IT per branch or tenant.',
  0, 0, 0, false, false, true)
on conflict (code) do nothing;

-- Service-only write transaction. Session role and feature eligibility are checked
-- by the API. The DB additionally checks ingredient scope, revision, image scope,
-- and serializes per-tenant usage. This is not a stock movement or order write.
create or replace function public.custom_restaurant_save_ingredient_choice(
  p_tenant_id uuid, p_branch_id uuid, p_ingredient_id uuid, p_actor_user_id uuid,
  p_expected_revision integer, p_is_choice boolean, p_extra_price_satang integer,
  p_sort_order integer, p_image_action text, p_image_path text, p_image_bytes integer
) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  previous public.custom_restaurant_ingredient_choices%rowtype;
  saved public.custom_restaurant_ingredient_choices%rowtype;
  next_path text;
  next_bytes integer;
  tenant_bytes bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('custom-restaurant-media:' || p_tenant_id::text, 0));
  if not exists (
    select 1 from public.ingredients i
    join public.branches b on b.id=i.branch_id and b.tenant_id=i.tenant_id
    where i.id=p_ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and b.is_active and i.name not like 'STOCK:%' and left(i.name,13) <> '__archived__:'
  ) then raise exception 'RESTAURANT_INGREDIENT_OUT_OF_SCOPE'; end if;

  select * into previous from public.custom_restaurant_ingredient_choices
  where tenant_id=p_tenant_id and branch_id=p_branch_id and ingredient_id=p_ingredient_id
  for update;
  if (previous.revision is null and p_expected_revision <> 0)
     or (previous.revision is not null and previous.revision <> p_expected_revision)
     or p_expected_revision is null then raise exception 'RESTAURANT_INGREDIENT_REVISION_CONFLICT'; end if;

  if p_image_action = 'keep' then
    next_path := previous.image_object_path; next_bytes := coalesce(previous.image_bytes, 0);
  elsif p_image_action = 'remove' then
    next_path := null; next_bytes := 0;
  elsif p_image_action = 'replace' and p_image_path like
      p_tenant_id::text || '/' || p_branch_id::text || '/' || p_ingredient_id::text || '/%'
      and p_image_bytes between 1 and 131072 then
    next_path := p_image_path; next_bytes := p_image_bytes;
  else raise exception 'RESTAURANT_INGREDIENT_IMAGE_INVALID'; end if;

  select coalesce(sum(image_bytes),0) into tenant_bytes
  from public.custom_restaurant_ingredient_choices where tenant_id=p_tenant_id;
  -- A bounded thumbnail allowance for the pilot; do not increase automatically.
  if tenant_bytes - coalesce(previous.image_bytes,0) + next_bytes > 16777216
    then raise exception 'RESTAURANT_INGREDIENT_MEDIA_LIMIT'; end if;

  insert into public.custom_restaurant_ingredient_choices (
    tenant_id, branch_id, ingredient_id, is_choice, extra_price_satang, sort_order,
    image_object_path, image_bytes, revision, updated_by, updated_at
  ) values (
    p_tenant_id, p_branch_id, p_ingredient_id, p_is_choice, p_extra_price_satang, p_sort_order,
    next_path, next_bytes, coalesce(previous.revision,0)+1, p_actor_user_id, now()
  ) on conflict (tenant_id,branch_id,ingredient_id) do update set
    is_choice=excluded.is_choice, extra_price_satang=excluded.extra_price_satang,
    sort_order=excluded.sort_order, image_object_path=excluded.image_object_path,
    image_bytes=excluded.image_bytes, revision=excluded.revision,
    updated_by=excluded.updated_by, updated_at=excluded.updated_at
  returning * into saved;
  return jsonb_build_object('revision',saved.revision,'old_image_path',
    case when previous.image_object_path is distinct from saved.image_object_path then previous.image_object_path else null end);
end;
$$;
revoke all on function public.custom_restaurant_save_ingredient_choice(uuid,uuid,uuid,uuid,integer,boolean,integer,integer,text,text,integer) from public, anon, authenticated;
grant execute on function public.custom_restaurant_save_ingredient_choice(uuid,uuid,uuid,uuid,integer,boolean,integer,integer,text,text,integer) to service_role;
commit;
