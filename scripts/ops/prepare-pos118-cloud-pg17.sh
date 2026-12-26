#!/usr/bin/env bash
# GitHub-hosted Ubuntu runner only. No database URL, role issuer or archive.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]
for n in CPI_SCHEMA_DATABASE_URL CPI_POS118_ONE_SHOT_ROLE_ISSUER SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD PGPASSWORD DATABASE_URL; do
  [[ -z "${!n:-}" ]] || { echo 'PG17_PREP_CREDENTIAL_REJECTED'; exit 1; }
done
if env | cut -d= -f1 | grep -q '^CPI_POS118_SCHEMA_EXPORT_'; then
  echo 'PG17_PREP_ARCHIVE_REJECTED'; exit 1
fi
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_CODENAME" == noble ]]
pg=/usr/lib/postgresql/17/bin
image='supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
work="$(mktemp -d)"
name="cpi-pos118-runner-smoke-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-1}"
created=false
cleanup() {
  if [[ "$created" == true ]]; then docker rm -f "$name" >/dev/null 2>&1 || return 1; fi
  rm -rf "$work"
}
trap cleanup EXIT
if ! [[ -x "$pg/psql" && -x "$pg/pg_dump" && -x "$pg/pg_restore" ]]; then
  # Official PostgreSQL PGDG signing key, fingerprint from postgresql.org.
  # Separate source list avoids conflicts with preconfigured runner sources.
  # Both PGDG and Ubuntu use signed packages; no insecure apt flags.
  chmod 0755 "$work"
  curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
    --max-time 60 -o "$work/pgdg.asc" https://www.postgresql.org/media/keys/ACCC4CF8.asc
  fingerprint="$(gpg --batch --show-keys --with-colons "$work/pgdg.asc" |
     awk -F: '$1=="fpr" && !found {print $10;found=1}')"
  [[ "$fingerprint" == B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 ]] ||
    { echo 'PGDG_SIGNING_KEY_REJECTED'; exit 1; }
  [[ -f /usr/share/keyrings/ubuntu-archive-keyring.gpg ]]
  sudo install -m 0644 "$work/pgdg.asc" /usr/share/keyrings/cpi-pos118-pgdg.asc
  cat >"$work/cpi-pg17.list" <<'APT'
deb [signed-by=/usr/share/keyrings/cpi-pos118-pgdg.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble main universe
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble-updates main universe
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu noble-security main universe
APT
  opts=(-o "Dir::Etc::sourcelist=$work/cpi-pg17.list" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=false -o Acquire::Retries=2)
  sudo apt-get "${opts[@]}" update
  sudo env DEBIAN_FRONTEND=noninteractive apt-get "${opts[@]}" install -y --no-install-recommends postgresql-client-17
fi
for c in psql pg_dump pg_restore; do
  [[ -x "$pg/$c" ]] && "$pg/$c" --version | grep -Eq 'PostgreSQL\) 17\.'
done
echo 'POS118_RUNNER_PG17_CLIENT_PASS'
docker pull "$image"
docker image inspect "$image" >/dev/null
docker run --rm --network none --entrypoint pg_dump "$image" --version | grep -Eq 'PostgreSQL\) 17\.'
echo 'POS118_PINNED_PG17_IMAGE_PASS'
# Actual host PG17 client round trip to the pinned image on runner loopback.
# Only synthetic rows in an ephemeral container. Port never binds publicly.
docker run --rm -d --name "$name" -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD=synthetic-pg17-preflight-only "$image" >/dev/null
created=true
port="$(docker port "$name" 5432/tcp | sed -n 's/^127\.0\.0\.1:\([0-9]*\)$/\1/p')"
[[ "$port" =~ ^[0-9]+$ ]]
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=postgres PGDATABASE=postgres
export PGPASSWORD=synthetic-pg17-preflight-only PGCONNECT_TIMEOUT=5 PGSSLMODE=disable
ready=false
for _ in {1..60}; do
  if "$pg/psql" -XAtw -v ON_ERROR_STOP=1 -c 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 2
done
[[ "$ready" == true ]] || { echo 'PG17_PINNED_IMAGE_NOT_READY'; exit 1; }
# This pinned image intentionally does not make the normal postgres login
# a superuser. Statement logging and creating a BYPASSRLS synthetic role
# require the image's local-only bootstrap administrator. Do not use this
# administrator through the mapped port or in the production capture.
container_admin=(docker exec -i -u postgres "$name" psql -Xw -v ON_ERROR_STOP=1 -U supabase_admin -d postgres)
# The only fallback changes authentication inside this disposable container
# for the local Unix socket, never a TCP connection or any live database.
if ! [[ "$("${container_admin[@]}" -qAt -c "SELECT rolsuper FROM pg_roles WHERE rolname=current_user" 2>/dev/null)" == t ]]; then
  hba="$("$pg/psql" -XAtw -v ON_ERROR_STOP=1 -c 'SHOW hba_file')"
  data="$("$pg/psql" -XAtw -v ON_ERROR_STOP=1 -c 'SHOW data_directory')"
  [[ "$hba" =~ ^/[A-Za-z0-9_./-]+$ && "$hba" != *..* && "$data" =~ ^/[A-Za-z0-9_./-]+$ && "$data" != *..* ]]
  docker exec -u postgres "$name" sh -eu -c '
    test -f "$1"
    tmp="$(mktemp "${1}.cpi-smoke.XXXXXX")"
    { printf "%s\n" "local all supabase_admin trust"; cat "$1"; } >"$tmp"
    chmod 0600 "$tmp"
    mv "$tmp" "$1"
    pg_ctl -D "$2" reload
  ' sh "$hba" "$data" >/dev/null
  sleep 1
fi
[[ "$("${container_admin[@]}" -qAt -c "SELECT current_user || ':' || rolsuper::text FROM pg_roles WHERE rolname=current_user")" == 'supabase_admin:true' ]]
echo 'POS118_SYNTHETIC_LOCAL_ADMIN_PASS'
"$pg/psql" -Xw -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA cpi_runner_smoke; CREATE TABLE cpi_runner_smoke.fixture(id integer PRIMARY KEY); INSERT INTO cpi_runner_smoke.fixture VALUES (1);'
# Mirror the native NOINHERIT login and effective read-only parent on
# this disposable, loopback-only instance. Only synthetic credentials/data.
"${container_admin[@]}" -q <<'ROLE_SQL'
CREATE ROLE cpi_runner_schema_parent INHERIT BYPASSRLS;
GRANT pg_read_all_data, pg_monitor TO cpi_runner_schema_parent;
ALTER ROLE cpi_runner_schema_parent SET default_transaction_read_only=on;
DO $fixture$
BEGIN
  EXECUTE format('CREATE ROLE cpi_runner_schema_login LOGIN NOINHERIT PASSWORD %L VALID UNTIL %L',
                 'synthetic-native-login-only',clock_timestamp()+interval '5 minutes');
END
$fixture$;
GRANT cpi_runner_schema_parent TO cpi_runner_schema_login WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
ALTER ROLE cpi_runner_schema_login SET log_statement='all';
ROLE_SQL
# Resolve the synthetic server log before the native client runs.
log_path=""
if [[ "$("${container_admin[@]}" -qAt -c 'SHOW logging_collector')" == on ]]; then
  # Only files in this synthetic Docker container; never a live server.
  log_path="$("${container_admin[@]}" -qAt -c "SELECT pg_current_logfile('stderr')")"
  [[ "$log_path" =~ ^[A-Za-z0-9_./-]+$ && "$log_path" != *..* ]]
  if [[ "$log_path" != /* ]]; then
    pgdata="$("${container_admin[@]}" -qAt -c 'SHOW data_directory')"
    [[ "$pgdata" =~ ^/[A-Za-z0-9_./-]+$ && "$pgdata" != *..* ]]
    log_path="$pgdata/$log_path"
  fi
fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CPI_SYNTHETIC_WORK="$work" CPI_CAPTURE_PATH="$ROOT/scripts/ops/pos118-cloud-readonly-schema.py" CPI_SYNTHETIC_CONTAINER="$name" CPI_SYNTHETIC_LOG_PATH="$log_path" python3 -B - <<'PY'
import os, pathlib, re, runpy, subprocess, time
assert os.environ["PGHOST"]=="127.0.0.1"
m=runpy.run_path(os.environ["CPI_CAPTURE_PATH"])
login="cpi_runner_schema_login"
parent="cpi_runner_schema_parent"
def fixture(x):
    return str(x).replace("cli_login_supabase_read_only_user",login).replace("supabase_read_only_user",parent)
env=os.environ.copy()
env.update(PGUSER=login,PGPASSWORD="synthetic-native-login-only",PGAPPNAME="cpi-pos118-role-smoke",LC_ALL="C")
env.pop("PGOPTIONS",None)
def psql(sql):
    return subprocess.run([fixture(x) for x in m["readonly_query_args"](sql)],env=env,
        stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False,timeout=30)
proof=psql(m["PROOF_SQL"])
if proof.returncode or proof.stdout.strip()!=b"PASS":
    code=proof.stdout.strip()
    print(code.decode() if code in m["PROOF_CODES"] else "SYNTHETIC_NATIVE_ROLE_PROOF_FAILED")
    raise SystemExit(1)
# Add an intentional synthetic write grant, then prove both catalog refusal
# and READ ONLY denial of INSERT even with that grant, before revoking it.
cmd=[str(m["PG"]/"psql"),"-Xqw","-v","ON_ERROR_STOP=1","-c"]
subprocess.run(cmd+["GRANT INSERT ON cpi_runner_smoke.fixture TO "+parent],check=True)
try:
    result=psql(m["PROOF_SQL"])
    assert result.returncode==0 and result.stdout.strip()==b"CLOUD_UNEXPECTED_WRITE_GRANTS_REJECTED"
    combined=psql(m["CAPTURE_METADATA_SQL"])
    if combined.returncode:
        print(m["diagnostic"](combined.stderr))
        raise SystemExit("SYNTHETIC_COMBINED_METADATA_QUERY_FAILED")
    try:
        m["parse_capture_metadata"](combined.stdout.strip())
    except m["GateError"] as exc:
        assert str(exc)=="CLOUD_UNEXPECTED_WRITE_GRANTS_REJECTED"
    else:
        raise SystemExit("SYNTHETIC_COMBINED_METADATA_GRANT_REFUSAL_FAILED")
    negative=psql("INSERT INTO cpi_runner_smoke.fixture VALUES (2)")
    assert negative.returncode!=0 and b"read-only transaction" in negative.stderr.lower()
finally:
    subprocess.run(cmd+["REVOKE INSERT ON cpi_runner_smoke.fixture FROM "+parent],check=True)
assert psql(m["PROOF_SQL"]).stdout.strip()==b"PASS"
print("POS118_SYNTHETIC_NATIVE_READONLY_ROLE_AND_DENIAL_PASS",flush=True)
# Execute the exact bundled metadata query against the pinned PG17 image
# via the same native read-only connection and parse the server-provided TTL.
raw, proof_started=m["run"]([fixture(x) for x in m["readonly_query_args"](m["CAPTURE_METADATA_SQL"])],
    "CLOUD_NATIVE_READONLY_SESSION_FAILED",env=env,timed=True)
version, roles, ttl=m["parse_capture_metadata"](raw.strip())
assert 170000<=version<=179999 and login in roles and parent in roles and 0<ttl<=300
budget=m["schema_capture_budget"](ttl,proof_started,time.monotonic())
assert 210<=budget<=255 and budget<=ttl-15
print("POS118_SYNTHETIC_COMBINED_METADATA_AND_ROLE_BUDGET_PASS",flush=True)
def read_log():
    name=os.environ["CPI_SYNTHETIC_CONTAINER"]
    assert re.fullmatch(r"cpi-pos118-runner-smoke-[0-9]+-[0-9]+",name)
    path=os.environ["CPI_SYNTHETIC_LOG_PATH"]
    args=["docker","exec",name,"cat",path] if path else ["docker","logs",name]
    return subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,check=True,timeout=15).stdout
before=read_log()
archive=pathlib.Path(os.environ["CPI_SYNTHETIC_WORK"])/"synthetic.dump"
env["PGAPPNAME"]="cpi-pos118-schema-smoke"
args=[fixture(x) for x in m["schema_dump_args"](archive)]+["--schema=cpi_runner_smoke"]
res=subprocess.run(args,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=60)
if res.returncode:
    print(m["diagnostic"](res.stderr))
    raise SystemExit("SYNTHETIC_NATIVE_SCHEMA_DUMP_FAILED")
assert m["schema_dump_phase"](res.stderr)!="UNKNOWN", "SYNTHETIC_SCHEMA_DUMP_PHASE_NOT_RECOGNIZED"
# The log boundary was taken after psql proof, before native pg_dump.
role_pattern=rb'(?im)statement:[ \t]*SET ROLE "?cpi_runner_schema_parent"?[ \t]*;?[ \t]*$'
tx_pattern=rb'(?im)statement:[ \t]*SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY[ \t]*;?[ \t]*$'
for _ in range(4):
    after=read_log()
    if not after.startswith(before):
        raise SystemExit("SYNTHETIC_SERVER_LOG_BOUNDARY_CHANGED")
    added=after[len(before):]
    if re.search(role_pattern,added) and re.search(tx_pattern,added):
        break
    time.sleep(0.5)
else:
    raise SystemExit("SYNTHETIC_NATIVE_PG_DUMP_READONLY_LOG_PROOF_FAILED")
print("POS118_SYNTHETIC_PG_DUMP_READONLY_TRANSACTION_PASS")
PY
"$pg/pg_restore" --list "$work/synthetic.dump" > "$work/synthetic.toc"
! grep -Eq '^[0-9]+;.* (TABLE DATA|SEQUENCE SET) ' "$work/synthetic.toc"
"$pg/psql" -Xw -v ON_ERROR_STOP=1 -c 'CREATE DATABASE cpi_runner_restore'
PGDATABASE=cpi_runner_restore "$pg/pg_restore" -w --exit-on-error --schema-only -d cpi_runner_restore "$work/synthetic.dump"
[[ "$(PGDATABASE=cpi_runner_restore "$pg/psql" -XAtw -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM cpi_runner_smoke.fixture')" == 0 ]]
unset PGPASSWORD PGHOST PGPORT PGUSER PGDATABASE PGCONNECT_TIMEOUT PGSSLMODE
docker rm -f "$name" >/dev/null
created=false
echo 'POS118_RUNNER_PG17_SCHEMA_ONLY_SMOKE_PASS'
