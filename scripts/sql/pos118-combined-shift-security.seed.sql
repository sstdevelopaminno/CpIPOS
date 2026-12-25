\set ON_ERROR_STOP on
-- All records are synthetic, except the scope selector constants used by the candidate.
INSERT INTO public.users_profiles VALUES ('00000000-0000-0000-0000-000000000001',true),('00000000-0000-0000-0000-000000000002',true);
INSERT INTO public.user_branch_roles SELECT id,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',CASE WHEN id='00000000-0000-0000-0000-000000000001' THEN 'staff' ELSE 'owner' END FROM public.users_profiles;
INSERT INTO public.tenant_data_lifecycle VALUES ('81c69db0-930a-4312-9319-80fcf61b4449','primary','primary','idle',false);
INSERT INTO public.branch_devices VALUES ('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118',true);
