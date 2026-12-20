-- QA-ONLY reverse candidate. Not an approved migration. Never apply from this directory.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
LOCK TABLE public.pos_customer_display_pairings, public.pos_customer_display_policies, public.pos_customer_display_states IN ACCESS EXCLUSIVE MODE;
DO $reverse$
DECLARE gate_ok boolean;
BEGIN
 SELECT count(*)=3 AND coalesce(bool_and(gate='ROLLBACK_CANDIDATE_ONLY'),false) INTO gate_ok
 FROM (
WITH targets(table_name) AS (
 VALUES ('pos_customer_display_pairings'), ('pos_customer_display_policies'), ('pos_customer_display_states')
), expected_helpers(signature, body_fingerprint) AS (
 VALUES ('app.has_branch_access(uuid,uuid)', '283833ce2fe92e57642aa3fdcf40cc5d'),
        ('app.is_it_admin()', 'd674f592b76d23c5b4932460570271f4')
), expected_roles(role_name, bypass_rls) AS (
 VALUES ('anon',false), ('authenticated',false), ('service_role',true)
), context_checks AS (
 SELECT (
   (SELECT count(*)=2 FROM expected_helpers e
    JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
    JOIN pg_language l ON l.oid=p.prolang
    WHERE md5(replace(p.prosrc,chr(13),''))=e.body_fingerprint
      AND p.provolatile='s' AND p.prosecdef AND p.proconfig=ARRAY['search_path=public']
      AND p.prorettype='boolean'::regtype AND l.lanname='sql'
      AND pg_get_userbyid(p.proowner)='postgres'
      AND has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE'))
   AND
   (SELECT count(*)=3 FROM expected_roles e JOIN pg_roles r ON r.rolname=e.role_name
    WHERE NOT r.rolsuper AND r.rolinherit AND r.rolbypassrls=e.bypass_rls)
 ) AS context_ok
), policy_checks AS (
 SELECT t.table_name, c.oid AS relid, c.relrowsecurity, c.relforcerowsecurity,
        (SELECT count(*)=3 FROM expected_roles e JOIN pg_roles r ON r.rolname=e.role_name
         WHERE has_table_privilege(r.oid,c.oid,'SELECT')
           AND has_table_privilege(r.oid,c.oid,'INSERT')
           AND has_table_privilege(r.oid,c.oid,'UPDATE')
           AND has_table_privilege(r.oid,c.oid,'DELETE')) AS crud_grants_ok,
        count(p.oid)::int AS policy_count,
        count(p.oid) FILTER (
          WHERE p.polname=t.table_name||'_select' AND p.polcmd='r' AND p.polpermissive
          AND p.polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname='authenticated')]
          AND p.polwithcheck IS NULL
          AND pg_get_expr(p.polqual,p.polrelid)='app.has_branch_access(tenant_id, branch_id)'
        )::int AS expected_select,
        count(p.oid) FILTER (
          WHERE p.polname=t.table_name||'_write' AND p.polcmd='*' AND p.polpermissive
          AND p.polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname='authenticated')]
          AND pg_get_expr(p.polqual,p.polrelid)='app.has_branch_access(tenant_id, branch_id)'
          AND pg_get_expr(p.polwithcheck,p.polrelid)='app.has_branch_access(tenant_id, branch_id)'
        )::int AS expected_all
 FROM targets t
 LEFT JOIN pg_namespace n ON n.nspname='public'
 LEFT JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=t.table_name AND c.relkind IN ('r','p')
 LEFT JOIN pg_policy p ON p.polrelid=c.oid
 GROUP BY t.table_name,c.oid,c.relrowsecurity,c.relforcerowsecurity
)
SELECT table_name, coalesce(relrowsecurity,false) AS rls_enabled,
 policy_count, expected_select, expected_all, context_ok, crud_grants_ok,
 CASE WHEN relid IS NOT NULL AND relrowsecurity AND NOT relforcerowsecurity
          AND context_ok AND crud_grants_ok AND policy_count=1
          AND expected_select=0 AND expected_all=1
      THEN 'ROLLBACK_CANDIDATE_ONLY' ELSE 'BLOCKED_SCHEMA_DRIFT' END AS gate
FROM policy_checks CROSS JOIN context_checks ORDER BY table_name
 ) checks;
 IF NOT gate_ok THEN
   RAISE EXCEPTION 'display RLS reverse preflight drift';
 END IF;
END
$reverse$;
CREATE POLICY pos_customer_display_pairings_select ON public.pos_customer_display_pairings FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
CREATE POLICY pos_customer_display_policies_select ON public.pos_customer_display_policies FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
CREATE POLICY pos_customer_display_states_select ON public.pos_customer_display_states FOR SELECT TO authenticated USING (app.has_branch_access(tenant_id, branch_id));
COMMIT;
