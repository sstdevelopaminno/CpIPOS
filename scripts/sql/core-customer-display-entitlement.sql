-- Owner-approved catalog DATA change only; do not use migration repair.
-- Run on the authorized CpiPOS primary project AFTER the checkout snapshot fix is live.
-- Do not modify contract metadata, mode ceilings, CUSTOM, overrides or printing.
begin;
do $$
begin
  if (select count(*) from public.subscription_packages where code in ('starter','growth','business') and is_active=true and status='active') <> 3 then
    raise exception 'core_package_catalog_changed';
  end if;
  if not exists (select 1 from public.package_feature_catalog where code='customer_facing_display' and is_active=true) then
    raise exception 'customer_display_feature_missing';
  end if;
end $$;
insert into public.subscription_package_features (package_id, feature_code, included)
select p.id, 'customer_facing_display', true
from public.subscription_packages p
where p.code in ('starter','growth','business') and p.is_active=true and p.status='active'
on conflict (package_id,feature_code) do update set included=excluded.included
where subscription_package_features.included is distinct from excluded.included;
do $$
begin
  if (select count(*) from public.subscription_package_features f join public.subscription_packages p on p.id=f.package_id where p.code in ('starter','growth','business') and p.is_active=true and p.status='active' and f.feature_code='customer_facing_display' and f.included=true) <> 3 then
    raise exception 'core_customer_display_grant_incomplete';
  end if;
end $$;
commit;
