import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Supply path to the locally unpacked pinned PGlite module, not a DB URL.
// No database connection is accepted; all changes are in process memory.
const modulePath = process.argv[2];
if (!modulePath || !path.isAbsolute(modulePath)) {
  throw new Error('Supply absolute path to the locally unpacked PGlite dist/index.js');
}
const { PGlite } = await import(pathToFileURL(modulePath).href);
const db = new PGlite();
const fixture = await fs.readFile(new URL('./post-pro-display-rls-fixture.sql', import.meta.url), 'utf8');
const guard = await fs.readFile(new URL('../../docs/sql/post-pro-display-rls-preflight-readonly.sql', import.meta.url), 'utf8');
const forward = await fs.readFile(new URL('./post-pro-display-rls-forward.qa.sql', import.meta.url), 'utf8');
const reverse = await fs.readFile(new URL('./post-pro-display-rls-rollback.qa.sql', import.meta.url), 'utf8');
const tables = ['pos_customer_display_pairings','pos_customer_display_policies','pos_customer_display_states'];
const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const scopes = [
  { t:uuid(1), b:uuid(11) }, { t:uuid(1), b:uuid(12) },
  { t:uuid(2), b:uuid(21) }, { t:uuid(2), b:uuid(22) }
];
const users = [
  { name:'staff A1', role:'authenticated', uid:uuid(101), membership:[0], active:true },
  { name:'manager A2', role:'authenticated', uid:uuid(102), membership:[1], active:true },
  { name:'owner A1+A2', role:'authenticated', uid:uuid(103), membership:[0,1], active:true },
  { name:'staff B1+B2', role:'authenticated', uid:uuid(104), membership:[2,3], active:true },
  { name:'no membership', role:'authenticated', uid:uuid(105), membership:[], active:true },
  { name:'inactive staff', role:'authenticated', uid:uuid(106), membership:[0], active:false },
  { name:'IT admin', role:'authenticated', uid:uuid(107), membership:[], active:true, admin:true },
  { name:'inactive IT admin', role:'authenticated', uid:uuid(108), membership:[0], active:false, admin:true },
  { name:'authenticated no subject', role:'authenticated', uid:'', membership:[], active:false },
  { name:'anon', role:'anon', uid:'', membership:[], active:false },
  { name:'service role', role:'service_role', uid:'', membership:[], active:true },
];
const mismatched = {t:scopes[0].t,b:scopes[2].b};
const scopeList = [...scopes, mismatched];
const allowed = (u,s) => u.role==='service_role' ||
  (u.role==='authenticated' && u.active && (u.admin || u.membership.includes(
    scopes.findIndex(x=>x.t===s.t && x.b===s.b))));
const baseId = i => uuid(1000+i);
const rowIds = rows => rows.map(x=>x.id).sort();
let passed=0;
async function check(label, actual, expected) {
  assert.deepEqual(actual,expected,label);
  passed++;
}
function insertSpec(table, id, scope, channel) {
  const params=[id,scope.t,scope.b,channel];
  const extra=table.endsWith('_pairings')
    ? ",pair_code_hash,pair_code_expires_at" : '';
  const values=table.endsWith('_pairings') ? ", 'fixture-only-hash', '2099-01-01T00:00:00Z'::timestamptz" : '';
  return {sql:'INSERT INTO public.'+table+' (id,tenant_id,branch_id,channel'+extra+
    ') VALUES ($1,$2,$3,$4'+values+') RETURNING id',params};
}
async function runAs(u,sql,params=[]) {
  await db.exec('BEGIN');
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[u.uid]);
    await db.exec('SET LOCAL ROLE '+u.role);
    const res=await db.query(sql,params);
    return {ids:rowIds(res.rows)};
  } catch(e) {
    return {code:e.code??null};
  } finally {
    await db.exec('ROLLBACK');
  }
}
async function phase(label) {
  const results = [];
  async function record(key,actual,expected) {
    await check(label+' '+key,actual,expected);
    results.push([key,actual]);
  }
  for(const table of tables) for(const u of users) {
    const name=table+' '+u.name;
    const expectedRows=scopes.flatMap((s,i)=>allowed(u,s)?[baseId(i)]:[]).sort();
    for(const suffix of ['', ' FOR UPDATE']) {
      await record(name+' SELECT'+suffix,await runAs(u,'SELECT id FROM public.'+table+suffix),{ids:expectedRows});
    }
    for(let i=0;i<scopeList.length;i++){
      const newId=uuid(2000+i);
      const spec=insertSpec(table,newId,scopeList[i],'insert-'+i);
      await record(name+' INSERT '+i,await runAs(u,spec.sql,spec.params),
        allowed(u, scopeList[i])?{ids:[newId]}:{code:'42501'});
    }
    for(let i=0;i<scopes.length;i++) {
      const id=baseId(i);
      const visible=allowed(u,scopes[i]);
      const ids=visible?[id]:[];
      await record(name+' UPDATE '+i,await runAs(u,'UPDATE public.'+table+" SET channel='changed' WHERE id=$1 RETURNING id",[id]),{ids});
      await record(name+' DELETE '+i,await runAs(u,'DELETE FROM public.'+table+' WHERE id=$1 RETURNING id',[id]),{ids});
      for(let j=0;j<scopeList.length;j++){
        const dest=scopeList[j];
        const exp = !visible?{ids:[]}:(allowed(u,dest)?{ids:[id]}:{code:'42501'});
        await record(name+' MOVE '+i+'→'+j,await runAs(u,'UPDATE public.'+table+" SET tenant_id=$2,branch_id=$3,channel='moved' WHERE id=$1 RETURNING id",[id,dest.t,dest.b]),exp);
      }
    }
  }
  return results;
}
async function assertGate(expected, blockedTable=null){
  const rows=(await db.query(guard)).rows;
  await check('schema guard',rows.map(x=>[x.table_name,x.gate]),tables.map(t=>[t,blockedTable && t!==blockedTable?'CANDIDATE_ONLY':expected]));
}
async function assertPolicyCounts(n){
  const rows=(await db.query("SELECT tablename, count(*)::int AS n FROM pg_policies WHERE schemaname='public' AND tablename=ANY($1::text[]) GROUP BY tablename ORDER BY tablename",[tables])).rows;
  await check('expected policy counts',rows,tables.map(tablename=>({tablename,n})));
}
try {
  const v=(await db.query("SELECT current_setting('server_version_num')::int AS n,version() AS version")).rows[0];
  assert.equal(Math.floor(v.n/10000),17,'requires PostgreSQL 17');
  console.log(v.version);
  await db.exec(fixture);
  for(const t of [uuid(1),uuid(2)]) await db.query('INSERT INTO tenants VALUES ($1)',[t]);
  for(const s of scopes) await db.query('INSERT INTO branches VALUES ($1,$2)',[s.b,s.t]);
  for(const u of users.filter(x=>x.uid)) {
    await db.query('INSERT INTO users_profiles VALUES ($1,$2,$3)',[u.uid,u.admin?'it_admin':'normal',u.active]);
    for(const i of u.membership) {
      const s=scopes[i];
      await db.query('INSERT INTO user_branch_roles VALUES ($1,$2,$3,$4)',[u.uid,s.t,s.b,u.name.split(' ')[0]]);
    }
  }
  for(const table of tables) for(let i=0;i<scopes.length;i++){
    const spec=insertSpec(table,baseId(i),scopes[i],'fixture-'+i);
    await db.query(spec.sql,spec.params);
  }
  await assertPolicyCounts(2);
  await assertGate('CANDIDATE_ONLY');
  const t=tables[0];
  for(const drift of [
    'ALTER POLICY '+t+'_select ON public.'+t+' TO anon;',
    'ALTER POLICY '+t+'_select ON public.'+t+' USING (true);',
    'CREATE POLICY extra ON public.'+t+' FOR SELECT TO authenticated USING (true);',
    'ALTER TABLE public.'+t+' DISABLE ROW LEVEL SECURITY;',
    'ALTER TABLE public.'+t+' FORCE ROW LEVEL SECURITY;',
    'REVOKE SELECT ON public.'+t+' FROM authenticated;',
    'ALTER TABLE public.'+t+' RENAME TO fixture_missing_table;'
  ]) {
    await db.exec('BEGIN; '+drift);
    try { await assertGate('BLOCKED_SCHEMA_DRIFT',t); } finally { await db.exec('ROLLBACK'); }
  }
  for (const drift of [
    "ALTER FUNCTION app.has_branch_access(uuid,uuid) VOLATILE;",
    "ALTER FUNCTION app.is_it_admin() SET search_path TO pg_catalog;",
    "ALTER FUNCTION app.is_it_admin() SECURITY INVOKER;",
    "CREATE OR REPLACE FUNCTION app.is_it_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT true $$;",
    "GRANT EXECUTE ON FUNCTION app.has_branch_access(uuid,uuid) TO anon;",
    "ALTER ROLE authenticated BYPASSRLS;",
    "ALTER ROLE service_role NOBYPASSRLS;"
  ]) {
    await db.exec('BEGIN; '+drift);
    try { await assertGate('BLOCKED_SCHEMA_DRIFT'); } finally { await db.exec('ROLLBACK'); }
  }
  await assertGate('CANDIDATE_ONLY');
  await db.exec('ALTER FUNCTION app.has_branch_access(uuid,uuid) VOLATILE;');
  await assert.rejects(db.exec(forward), /display RLS preflight drift/);
  passed++;
  await db.exec('ROLLBACK;');
  await assertPolicyCounts(2);
  await db.exec('ALTER FUNCTION app.has_branch_access(uuid,uuid) STABLE;');
  await assertGate('CANDIDATE_ONLY');
  // Ensure the actual forward script refuses a committed policy drift atomically.
  await db.exec('ALTER POLICY '+t+'_select ON public.'+t+' USING (true);');
  await assert.rejects(db.exec(forward), /display RLS preflight drift/);
  passed++;
  await db.exec('ROLLBACK;');
  await assertPolicyCounts(2);
  await db.exec('ALTER POLICY '+t+'_select ON public.'+t+' USING (app.has_branch_access(tenant_id, branch_id));');
  await assertGate('CANDIDATE_ONLY');
  const before=await phase('before');
  // This is the proposed operation, carried out ONLY in this ephemeral DB.
  await db.exec(forward);
  await assertPolicyCounts(1);
  await assertGate('BLOCKED_SCHEMA_DRIFT');
  const after=await phase('after');
  await check('complete pre/post result equality',after,before);
  // A changed role/helper contract also blocks the reverse script.
  await db.exec('REVOKE EXECUTE ON FUNCTION app.is_it_admin() FROM authenticated;');
  await assert.rejects(db.exec(reverse), /display RLS reverse preflight drift/);
  passed++;
  await db.exec('ROLLBACK;');
  await assertPolicyCounts(1);
  await db.exec('GRANT EXECUTE ON FUNCTION app.is_it_admin() TO authenticated;');
  // The reverse script must not overwrite or restore over unexpected live policy state.
  await db.exec('ALTER POLICY '+t+'_write ON public.'+t+' USING (true);');
  await assert.rejects(db.exec(reverse), /display RLS reverse preflight drift/);
  passed++;
  await db.exec('ROLLBACK;');
  await assertPolicyCounts(1);
  await db.exec('ALTER POLICY '+t+'_write ON public.'+t+' USING (app.has_branch_access(tenant_id, branch_id));');
  // Restore exactly the prior SELECT policy, and compare again.
  await db.exec(reverse);
  await assertPolicyCounts(2);
  await assertGate('CANDIDATE_ONLY');
  const restored=await phase('restored');
  await check('rollback restores result equality',restored,before);
  console.log(JSON.stringify({tables:tables.length,personas:users.length,casesPerPhase:before.length,phases:3,assertionsPassed:passed,productionConnection:false}));
} finally {
  await db.close();
}
