-- Review-only API entry points. Install after verified AP admission.
-- No grants, no release enrolment, no live constraint changes in this payload.
-- Every operation retains actual JWT, AAL2 and tenant/branch release checks
-- inside the existing private functions. No actor argument or service-role path.
create function public.rw_ap_api_attest_input_v1(t uuid,b uuid,i uuid,po uuid,n text,d date,p_net bigint,p_tax bigint,p_ref text)
returns void language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_attest_input_verified_v1(t,b,i,po,n,d,p_net,p_tax,p_ref) $$;
create function public.rw_ap_api_match_input_v1(t uuid,b uuid,i uuid,po uuid,n text,d date,due date,terms text,evidence text,receipts uuid[],net bigint,tax bigint)
returns jsonb language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_match_input_verified_v1(t,b,i,po,n,d,due,terms,evidence,receipts,net,tax) $$;
create function public.rw_ap_api_review_v1(t uuid,b uuid,k text,src uuid,note text)
returns text language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_review_verified_v1(t,b,k,src,note) $$;
create function public.rw_ap_api_post_v1(t uuid,b uuid,k text,src uuid)
returns jsonb language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_post_verified_v1(t,b,k,src) $$;
create function public.rw_ap_api_attest_bank_v1(t uuid,b uuid,src uuid,actual_amount bigint,reference text,statement_hash text,settled date)
returns void language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_attest_bank_verified_v1(t,b,src,actual_amount,reference,statement_hash,settled) $$;
create function public.rw_ap_api_post_bank_v1(t uuid,b uuid,src uuid)
returns jsonb language sql security definer set search_path=pg_catalog
as $$ select app.rw_ap_post_bank_verified_v1(t,b,src) $$;
revoke all on function public.rw_ap_api_attest_input_v1(uuid,uuid,uuid,uuid,text,date,bigint,bigint,text),
 public.rw_ap_api_match_input_v1(uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint),
 public.rw_ap_api_review_v1(uuid,uuid,text,uuid,text),public.rw_ap_api_post_v1(uuid,uuid,text,uuid),
 public.rw_ap_api_attest_bank_v1(uuid,uuid,uuid,bigint,text,text,date),public.rw_ap_api_post_bank_v1(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
-- A future scoped activation may grant ONLY these six entry points to
-- authenticated; never grant EXECUTE on private cores or to service_role.
