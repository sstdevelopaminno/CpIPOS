-- EXPERIMENT ONLY: disposable PostgreSQL 17, no production connection.
-- Input is fixed; no application row queries, no dynamic SQL, no dump/upload.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF current_database() NOT IN ('cpi_metadata_fixture','cpi_metadata_fixture_restore')
     OR current_user <> 'cpi_metadata_probe'
     OR session_user <> current_user
     OR current_setting('transaction_read_only') <> 'on'
     OR current_setting('server_version_num')::integer NOT BETWEEN 170000 AND 179999
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles r WHERE r.rolname = current_user AND r.rolcanlogin
         AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
     )
     OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user)
     OR has_database_privilege(current_user,current_database(),'CREATE,TEMP')
     OR EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
                  AND has_schema_privilege(current_user,n.oid,'CREATE'))
  THEN RAISE EXCEPTION 'METADATA_PROBE_IDENTITY_REJECTED'; END IF;
  -- Disallow effective row/sequence access, including column grants. The role
  -- must not inherit any managed or application role. Reject reachable definer
  -- routines outside system namespaces; never issue SELECT against app tables.
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
      AND has_schema_privilege(current_user,n.oid,'USAGE')
      AND ((c.relkind IN ('r','p','v','m','f') AND (
        has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        OR (c.relkind='S' AND has_sequence_privilege(current_user,c.oid,'SELECT,UPDATE,USAGE')))
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND p.prosecdef
      AND has_schema_privilege(current_user,n.oid,'USAGE')
      AND has_function_privilege(current_user,p.oid,'EXECUTE')
  ) THEN RAISE EXCEPTION 'METADATA_PROBE_DATA_OR_DEFINER_ACCESS_REJECTED'; END IF;
END;
$guard$;

-- The projection is deliberately explicit and versioned. It fingerprints
-- selected public/app definitions, not a complete pg_dump/restore replacement.
-- No role passwords, table rows, table statistics, foreign credentials,
-- subscription definitions, or physical/storage state are collected.
WITH namespaces AS (
  SELECT oid,nspname,nspowner,nspacl FROM pg_namespace WHERE nspname IN ('public','app')
), relations AS (
  SELECT c.*, n.nspname FROM pg_class c JOIN namespaces n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','f','S')
), functions AS (
  SELECT p.*,n.nspname FROM pg_proc p JOIN namespaces n ON n.oid=p.pronamespace
  WHERE p.prokind IN ('f','p','w')
), types AS (
  SELECT t.*,n.nspname FROM pg_type t JOIN namespaces n ON n.oid=t.typnamespace
  WHERE t.typtype IN ('e','d')
), entries AS (
  SELECT 'schema' AS kind,nspname AS identity,jsonb_build_object('owner',pg_get_userbyid(nspowner),'acl',nspacl::text) AS definition FROM namespaces
  UNION ALL
  SELECT 'relation',format('%I.%I',nspname,relname),jsonb_build_object(
    'kind',relkind,'owner',pg_get_userbyid(relowner),
    -- pg_dump may restore implicit ACLs as NULL rather than an explicit owner-only
    -- ACL. Compare the actual grantor/grantee/privilege/grant-option tuple set.
    'acl',(SELECT coalesce(jsonb_agg(jsonb_build_array(pg_get_userbyid(x.grantor),
       CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable)
       ORDER BY pg_get_userbyid(x.grantor),CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable),'[]'::jsonb)
       FROM aclexplode(coalesce(relacl,acldefault(CASE WHEN relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,relowner))) x),
    'persistence',relpersistence,
    'rls',relrowsecurity,'force_rls',relforcerowsecurity,'options',reloptions,
    'partition_bound',pg_get_expr(relpartbound,oid),'partition_key',pg_get_partkeydef(oid),
    'view',CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(oid,false) END)
  FROM relations
  UNION ALL
  SELECT 'column',format('%I.%I.%I',r.nspname,r.relname,a.attname),jsonb_build_object(
    'position',a.attnum,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,'identity',a.attidentity,
    'generated',a.attgenerated,'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl::text,
    'collation',CASE WHEN a.attcollation<>0 THEN a.attcollation::regcollation::text END)
  FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
  LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
  WHERE a.attnum>0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'constraint',format('%I.%I.%I',r.nspname,r.relname,c.conname),
    jsonb_build_object('definition',pg_get_constraintdef(c.oid,false),'validated',c.convalidated,'deferrable',c.condeferrable,'deferred',c.condeferred)
  FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid
  UNION ALL
  SELECT 'index',format('%I.%I',r.nspname,ic.relname),
    jsonb_build_object('definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive)
  FROM relations r JOIN pg_index i ON i.indrelid=r.oid JOIN pg_class ic ON ic.oid=i.indexrelid
  UNION ALL
  SELECT 'policy',format('%I.%I.%I',r.nspname,r.relname,p.polname),
    jsonb_build_object('command',p.polcmd,'permissive',p.polpermissive,
      'roles',(SELECT jsonb_agg(CASE WHEN role_oid=0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_oid) END ORDER BY CASE WHEN role_oid=0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_oid) END) FROM unnest(p.polroles) role_oid),
      'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid))
  FROM relations r JOIN pg_policy p ON p.polrelid=r.oid
  UNION ALL
  SELECT 'trigger',format('%I.%I.%I',r.nspname,r.relname,t.tgname),
    jsonb_build_object('definition',pg_get_triggerdef(t.oid,false),'enabled',t.tgenabled)
  FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'function',format('%I.%I(%s)',nspname,proname,pg_get_function_identity_arguments(oid)),
    jsonb_build_object('definition',pg_get_functiondef(oid),'owner',pg_get_userbyid(proowner),'acl',proacl::text,'definer',prosecdef,'config',proconfig)
  FROM functions
  UNION ALL
  SELECT 'type',format('%I.%I',nspname,typname),jsonb_build_object(
    'kind',typtype,'owner',pg_get_userbyid(typowner),'acl',typacl::text,
    'base',CASE WHEN typbasetype<>0 THEN format_type(typbasetype,typtypmod) END,'default',typdefault,'not_null',typnotnull,
    'enum',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid),
    'domain_constraints',(SELECT jsonb_agg(pg_get_constraintdef(c.oid,false) ORDER BY c.conname) FROM pg_constraint c WHERE c.contypid=t.oid))
  FROM types t
  UNION ALL
  SELECT 'sequence',format('%I.%I',r.nspname,r.relname),
    jsonb_build_object('type',format_type(s.seqtypid,NULL),'start',s.seqstart,'min',s.seqmin,'max',s.seqmax,
      'increment',s.seqincrement,'cycle',s.seqcycle,'cache',s.seqcache)
  FROM relations r JOIN pg_sequence s ON s.seqrelid=r.oid
  UNION ALL
  -- Ownership is distinct from sequence parameters and defaults. Preserve
  -- SERIAL (auto dependency) and identity (internal dependency) topology.
  SELECT 'sequence_owner',format('%I.%I',r.nspname,r.relname),
    jsonb_build_object('table',format('%I.%I',n.nspname,c.relname),
      'column',a.attname,'dependency',d.deptype)
  FROM relations r JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=r.oid
    AND d.objsubid=0 AND d.refclassid='pg_class'::regclass AND d.refobjsubid>0 AND d.deptype IN ('a','i')
  JOIN pg_class c ON c.oid=d.refobjid JOIN pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=d.refobjsubid
  WHERE r.relkind='S'
  UNION ALL
  -- Include parent identity and order, not only the child's columns/bounds.
  SELECT 'inheritance',format('%I.%I:%s',r.nspname,r.relname,i.inhseqno),
    jsonb_build_object('parent',format('%I.%I',n.nspname,c.relname),
      'parent_kind',c.relkind,'detach_pending',i.inhdetachpending)
  FROM relations r JOIN pg_inherits i ON i.inhrelid=r.oid
  JOIN pg_class c ON c.oid=i.inhparent JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE r.relkind IN ('r','p','f')
  UNION ALL
  -- Global and scoped default ACLs affect newly created objects. They are
  -- catalog metadata only, distinct from current effective relation grants.
  SELECT 'default_acl',format('%I:%s:%s',pg_get_userbyid(d.defaclrole),
      CASE WHEN d.defaclnamespace=0 THEN '<global>' ELSE format('%I',n.nspname) END,d.defaclobjtype),
    jsonb_build_object('acl',(SELECT coalesce(jsonb_agg(jsonb_build_array(pg_get_userbyid(x.grantor),
      CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable)
      ORDER BY pg_get_userbyid(x.grantor),CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable),'[]'::jsonb)
      FROM aclexplode(d.defaclacl) x))
  FROM pg_default_acl d LEFT JOIN namespaces n ON n.oid=d.defaclnamespace
  WHERE d.defaclnamespace=0 OR n.oid IS NOT NULL
)
SELECT jsonb_build_object('format','cpi-metadata-prototype-v2','objects',
  coalesce(jsonb_agg(jsonb_build_array(kind,identity,definition) ORDER BY kind COLLATE "C",identity COLLATE "C"),'[]'::jsonb))
FROM entries;
COMMIT;
