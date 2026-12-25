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
"$pg/psql" -Xw -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA cpi_runner_smoke; CREATE TABLE cpi_runner_smoke.fixture(id integer PRIMARY KEY); INSERT INTO cpi_runner_smoke.fixture VALUES (1);'
"$pg/pg_dump" -w --schema-only --format=custom --schema=cpi_runner_smoke --no-publications --no-subscriptions --file="$work/synthetic.dump"
"$pg/pg_restore" --list "$work/synthetic.dump" > "$work/synthetic.toc"
! grep -Eq '^[0-9]+;.* (TABLE DATA|SEQUENCE SET) ' "$work/synthetic.toc"
"$pg/psql" -Xw -v ON_ERROR_STOP=1 -c 'CREATE DATABASE cpi_runner_restore'
PGDATABASE=cpi_runner_restore "$pg/pg_restore" -w --exit-on-error --schema-only -d cpi_runner_restore "$work/synthetic.dump"
[[ "$(PGDATABASE=cpi_runner_restore "$pg/psql" -XAtw -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM cpi_runner_smoke.fixture')" == 0 ]]
unset PGPASSWORD PGHOST PGPORT PGUSER PGDATABASE PGCONNECT_TIMEOUT PGSSLMODE
docker rm -f "$name" >/dev/null
created=false
echo 'POS118_RUNNER_PG17_SCHEMA_ONLY_SMOKE_PASS'
