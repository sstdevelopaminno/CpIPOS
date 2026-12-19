-- Read-only preflight: proposed duplicate SELECT removal candidates only.
-- A PASS is NOT migration approval; source provenance and isolated role tests are required.
WITH targets(table_name) AS (
 VALUES ('pos_customer_display_pairings'), ('pos_customer_display_policies'), ('pos_customer_display_states')
), policy_checks AS (
 SELECT t.table_name, c.oid AS relid, c.relrowsecurity,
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
 GROUP BY t.table_name,c.oid,c.relrowsecurity
)
SELECT table_name, coalesce(relrowsecurity,false) AS rls_enabled,
 policy_count, expected_select, expected_all,
 CASE WHEN relid IS NOT NULL AND relrowsecurity AND policy_count=2
          AND expected_select=1 AND expected_all=1
      THEN 'CANDIDATE_ONLY' ELSE 'BLOCKED_SCHEMA_DRIFT' END AS gate
FROM policy_checks ORDER BY table_name;
