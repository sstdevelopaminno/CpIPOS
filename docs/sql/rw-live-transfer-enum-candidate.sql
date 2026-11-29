-- CANDIDATE ONLY: no live execution before consumer audit and CI.
begin;
set local lock_timeout='3s';
alter type public.stock_movement_type add value if not exists 'rw_transfer_receipt';
commit;
