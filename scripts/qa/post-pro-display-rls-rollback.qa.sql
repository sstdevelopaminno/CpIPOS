-- QA-ONLY reverse candidate. Not an approved migration.
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE public.pos_customer_display_pairings, public.pos_customer_display_policies, public.pos_customer_display_states IN ACCESS EXCLUSIVE MODE;
DO $reverse$
DECLARE found_count integer;
BEGIN
 SELECT count(*) INTO found_count
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_policy p ON p.polrelid=c.oid
 WHERE n.nspname='public' AND c.relname IN ('pos_customer_display_pairings','pos_customer_display_policies','pos_customer_display_states')
  AND c.relrowsecurity AND c.relkind IN ('r','p')
  AND p.polname=c.relname||'_write' AND p.polcmd='*' AND p.polpermissive
  AND p.polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname='authenticated')]
  AND pg_get_expr(p.polqual,p.polrelid)='app.has_branch_access(tenant_id, branch_id)'
  AND pg_get_expr(p.polwithcheck,p.polrelid)='app.has_branch_access(tenant_id, branch_id)'
  AND (SELECT count(*) FROM pg_policy q WHERE q.polrelid=c.oid)=1;
 IF found_count <> 3 THEN RAISE EXCEPTION 'display RLS reverse preflight drift'; END IF;
END
$reverse$;
CREATE POLICY pos_customer_display_pairings_select ON public.pos_customer_display_pairings FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
CREATE POLICY pos_customer_display_policies_select ON public.pos_customer_display_policies FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
CREATE POLICY pos_customer_display_states_select ON public.pos_customer_display_states FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
COMMIT;
