// Explicit opt-in, on-site QA helper. Never connects to a cloud database.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(root,"apps/backoffice-web");
const mode = process.argv[2];
const stop = message => { throw Error(message); };
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|Path|PATHEXT|SYSTEMROOT|SystemRoot|WINDIR|HOME|USERPROFILE|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|COMSPEC|ComSpec|LANG|LC_ALL|TZ|XDG_CONFIG_HOME)$/i.test(key)));
function command(cmd,args,options={}){
  const r=spawnSync(cmd,args,{cwd:root,env:localEnv,encoding:"utf8",maxBuffer:16*1024*1024,...options});
  if(r.error||r.status!==0)stop(cmd+" failed; check local installation or QA schema. Do not retry against a remote database.");
  return r.stdout?.trim()??"";
}
export function validateLocalStatus(raw){
  const found={};
  for(const line of raw.split(/\r?\n/)){
    const m=/^([A-Z_]+)="([^"\r\n]*)"$/.exec(line.trim());
    if(m) { if(Object.hasOwn(found,m[1]))stop("Duplicate local status key"); found[m[1]]=m[2]; }
  }
  const db=new URL(found.DB_URL??"invalid");
  if(!["postgres:","postgresql:"].includes(db.protocol)||!["127.0.0.1","localhost"].includes(db.hostname)||
     db.port!=="54322"||db.pathname!=="/postgres"||db.username!=="postgres"||!db.password||db.search||db.hash)
    stop("Expected isolated local PostgreSQL on port 54322; refusing DB URL.");
  const api=new URL(found.API_URL??"invalid");
  if(api.protocol!=="http:"||!["127.0.0.1","localhost"].includes(api.hostname)||api.port!=="54321"||
      api.pathname!=="/"||api.search||api.hash||api.username||api.password)
    stop("Expected isolated local Supabase API on port 54321.");
  if(!found.ANON_KEY||!found.SERVICE_ROLE_KEY||found.ANON_KEY===found.SERVICE_ROLE_KEY)stop("Missing distinct local API keys.");
  // Local CpiPOS CLI uses the legacy JWT pair. Refuse unknown key types.
  for(const [key,role] of [["ANON_KEY","anon"],["SERVICE_ROLE_KEY","service_role"]]){
    let payload;
    try{payload=JSON.parse(Buffer.from(found[key].split(".")[1],"base64url").toString());}catch{stop("Unrecognized local JWT key format");}
    if(payload.role!==role||payload.iss!=="supabase-demo")stop("Not a local Supabase demo JWT.");
  }
  return {password:decodeURIComponent(db.password),anon:found.ANON_KEY,service:found.SERVICE_ROLE_KEY};
}
function refuseLocalEnvFiles(){
  for(const dir of [root,app]){
    if(readdirSync(dir).some(n=>/^\.env($|\.)/.test(n)&&n!==".env.example"))
      stop("Use a fresh QA checkout without .env files; do not edit the existing POS checkout.");
  }
  if(existsSync(resolve(root,"supabase/.temp/project-ref"))||
     existsSync(resolve(root,"supabase/.temp/linked-project.json")))stop("Supabase project is linked. Use a fresh, never-linked QA checkout.");
}
function readLocal(){
  refuseLocalEnvFiles();
  return validateLocalStatus(command("supabase",["status","-o","env"]));
}
function sql(local,args,{inherit=false}={}){
  // Explicit host, port, database, role, connection timeout; no inherited PG* or DATABASE_URL.
  return command("psql",["-X","--no-password","-h","127.0.0.1","-p","54322","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1",...args],
     {env:{...localEnv,PGPASSWORD:local.password,PGCONNECT_TIMEOUT:"5",PGSSLMODE:"disable",PGOPTIONS:"-c cpipos.pos118_qa_local=on"},...(inherit?{stdio:"inherit"}:{})});
}
const candidates=[
 "POS118-INGREDIENT-RATES-CANDIDATE.sql",
 "POS118-INGREDIENT-ORDER-ATOMIC-CANDIDATE.sql",
 "POS118-PORTION-VOID-CANDIDATE.sql",
 "POS118-PORTION-LIFECYCLE-CANDIDATE.sql",
 "POS118-PORTION-KITCHEN-TERMINAL-CANDIDATE.sql"
];
function localScope(local){
  // Fresh empty database or the one synthetic QA tenant only. No merchant DB.
  return sql(local,["-At","-c",`select case when count(*)=0 then 'empty'
      when count(*)=1 and bool_and(id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and code='POS118-QA-LOCAL') then 'qa'
      else 'refuse' end from public.tenants;`]);
}
function candidateReady(local){
  return sql(local,["-At","-c",`select (to_regclass('public.pos118_ingredient_portion_rates') is not null
   and to_regclass('app.pos118_portion_order_v1') is not null
   and to_regclass('app.pos118_portion_terminal_v1') is not null
   and to_regprocedure('app.pos118_portion_kitchen_terminal_mode_v1(uuid,uuid,uuid)') is not null)::text;`])==="true";
}
function runFixture(){
  refuseLocalEnvFiles();
  // Docker daemon must be local; no network or published ports in the container.
  // An existing (or first-time downloaded) official PostgreSQL 17 image is required.
  if(process.env.DOCKER_HOST||process.env.DOCKER_CONTEXT)stop("Custom Docker endpoint refused. Use local Docker Desktop context.");
  const endpoint=command("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"]);
  if(!/^(unix:\/\/|npipe:\/\/)/.test(endpoint))stop("Remote Docker endpoint refused.");
  const name="cpipos-pos118-fixture-"+randomUUID();
  const password=randomBytes(24).toString("hex");
  try{
    command("docker",["run","--rm","-d","--name",name,"--network","none","-e","POSTGRES_PASSWORD="+password,
      "--mount","type=bind,source="+resolve(root,"scripts/tests")+",target=/repo/scripts/tests,readonly",
      "--mount","type=bind,source="+resolve(root,"docs/ops")+",target=/repo/docs/ops,readonly","postgres:17"],{stdio:"inherit"});
    const ready = command("docker",["exec",name,"sh","-c","for i in $(seq 1 60); do pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1 && { sleep 2; exit 0; }; sleep 1; done; exit 1"],{timeout:75000});
    void ready;
    command("docker",["exec",name,"psql","-X","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-f","/repo/scripts/tests/pos118-ingredient-order-atomic-isolated.sql"],{stdio:"inherit"});
    console.log("QA_FIXTURE_PASS (synthetic PostgreSQL only; not hardware UAT)");
  } finally{
    spawnSync("docker",["rm","-f",name],{cwd:root,env:localEnv,stdio:"ignore"});
  }
}
function main(){
  if(mode==="fixture"){runFixture();return;}
  if(!["preflight","install-candidates","seed","serve","serve-lan"].includes(mode))stop("Use fixture | preflight | install-candidates --confirm-fresh-local | seed --confirm-synthetic | serve | serve-lan PRIVATE_IP --confirm-isolated-lan.");
  const local=readLocal();
  const scope=localScope(local);
  if(!["empty","qa"].includes(scope))stop("Non-QA tenant data found. No changes performed.");
  if(mode==="preflight"){console.log("QA_LOCAL_BOUNDARY_PASS; scope="+scope+"; candidates="+(candidateReady(local)?"present":"not installed"));return;}
  if(mode==="install-candidates"){
    if(process.argv[3]!=="--confirm-fresh-local"||scope!=="empty")stop("Install only in an explicitly confirmed fresh empty local DB.");
    // Fail closed if even a partial earlier install exists; no destructive reset.
    const present=sql(local,["-At","-c",`select (to_regclass('public.pos118_ingredient_portion_rates') is not null
       or to_regclass('app.pos118_portion_order_v1') is not null
       or to_regclass('app.pos118_portion_terminal_v1') is not null)::text;`]);
    if(present!=="false")stop("Candidate objects already present; rebuild a new disposable QA environment, never reset merchant data.");
    for(const filename of candidates)sql(local,["-f",resolve(root,"docs/ops",filename)],{inherit:true});
    if(!candidateReady(local))stop("Incomplete candidate schema.");
    console.log("QA_CANDIDATES_INSTALLED_LOCAL_ONLY; synthetic tenant setup is still required.");return;
  }
  if(mode==="seed"){
    if(scope!=="empty"||!candidateReady(local)||process.argv[3]!=="--confirm-synthetic")stop("Only seed an empty, candidate-ready QA DB after explicit confirmation.");
    sql(local,["-f",resolve(root,"scripts/qa/pos118-local-seed.sql")],{inherit:true});
    if(localScope(local)!=="qa")stop("Synthetic tenant not detected.");
    console.log("QA_SYNTHETIC_SEED_PASS; finish package, PIN and kitchen/printer setup in QA only.");return;
  }
  if(scope!=="qa"||!candidateReady(local))stop("Synthetic QA-only tenant and all candidates must be installed before serving.");
  // No .env files or inherited service/merchant keys. Loopback first.
  // LAN mode requires an assigned RFC1918 IPv4 address and explicit operator isolation.
  let host="127.0.0.1";
  if(mode==="serve-lan"){
    const ip=process.argv[3]??"";
    const assigned=Object.values(networkInterfaces()).flat().some(i=>i&&i.family==="IPv4"&&!i.internal&&i.address===ip);
    const octets=ip.split(".").map(Number);
    const privateIp=octets.length===4&&octets.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&
      (octets[0]===10||(octets[0]===172&&octets[1]>=16&&octets[1]<=31)||(octets[0]===192&&octets[1]===168));
    if(!assigned||!privateIp||process.argv[4]!=="--confirm-isolated-lan")stop("LAN requires a local private IPv4 and explicit isolated-LAN confirmation.");
    host=ip;
  }
  const env={...localEnv,NODE_ENV:"development",NEXT_TELEMETRY_DISABLED:"1",
    NEXT_PUBLIC_SUPABASE_URL:"http://"+host+":54321",NEXT_PUBLIC_SUPABASE_ANON_KEY:local.anon,SUPABASE_SERVICE_ROLE_KEY:local.service,
    TRIAL_DATA_ROUTING_ENABLED:"false",POS_FORCE_DIRECT_CREATE_NON_DELIVERY:"false",POS_FORCE_DIRECT_PAYMENT_COMPLETE:"false",
    POS_SOFT_BYPASS_INSUFFICIENT_STOCK:"false",POS_DEV_UNLOCK_ALL_FEATURES:"false",NEXT_PUBLIC_POS_DEV_UNLOCK_ALL_FEATURES:"false",
    POS118_INGREDIENT_RATE_ADMIN_ENABLED:"true",POS118_INGREDIENT_QUOTE_ENABLED:"true",POS118_INGREDIENT_ATOMIC_ORDER_ENABLED:"true",
    POS118_INGREDIENT_LIFECYCLE_ENABLED:"true",NEXT_PUBLIC_PROMPTPAY_PHONE:"",NEXT_PUBLIC_PROMPTPAY_PAYEE_NAME:"",
    POS_SESSION_HANDOFF_SECRET:randomBytes(32).toString("hex"),TABLE_QR_SIGNING_SECRET:randomBytes(32).toString("hex")};
  const next=resolve(app,"node_modules/next/dist/bin/next");
  if(!existsSync(next))stop("Install locked workspace dependencies first: corepack pnpm install --frozen-lockfile");
  console.log("Starting local QA only: http://"+host+":3000; do not use production credentials.");
  const child=spawn(process.execPath,[next,"dev","--hostname",host,"--port","3000"],{cwd:app,env,stdio:"inherit"});
  child.on("exit",code=>{process.exitCode=code??1;});
  child.on("error",()=>{process.exitCode=1;});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main();}catch(e){console.error("QA_STOP: "+(e instanceof Error?e.message:"unexpected error"));process.exitCode=1;}
}
