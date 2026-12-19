#!/usr/bin/env bash
# Synthetic regression using the active Production index predicates observed on 2026-12-07.
# Does not connect to production or mutate existing optical fixtures.
set -euo pipefail
test "${PGDATABASE:-}" = optical_terminal_occupancy_test
test "${PGHOST:-}" = 127.0.0.1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE public.pos_sessions (
  id text primary key, tenant_id text not null, branch_id text not null,
  device_code text, device_id text, user_id text not null, role text not null,
  status text not null, shift_id text
);
CREATE UNIQUE INDEX uq_pos_sessions_device_code_active_scope ON public.pos_sessions
  (tenant_id, branch_id, upper(device_code))
  WHERE status = 'active' AND device_code IS NOT NULL AND role NOT IN ('owner','manager');
CREATE UNIQUE INDEX uq_pos_sessions_device_id_active_scope ON public.pos_sessions
  (tenant_id, branch_id, device_id)
  WHERE status = 'active' AND device_id IS NOT NULL AND role NOT IN ('owner','manager');
CREATE TABLE public.shifts (
  id text primary key, tenant_id text not null, branch_id text not null,
  device_code text, status text not null
);
CREATE UNIQUE INDEX uq_shifts_open_device_code_scope ON public.shifts
  (tenant_id, branch_id, upper(device_code))
  WHERE status = 'open' AND device_code IS NOT NULL;
CREATE UNIQUE INDEX uq_shifts_open_branch_without_device_scope ON public.shifts
  (tenant_id, branch_id)
  WHERE status = 'open' AND device_code IS NULL;
INSERT INTO public.pos_sessions VALUES ('owner','t1','b1','POS-001','device1','owner1','owner','active',NULL);
INSERT INTO public.shifts VALUES ('history','t1','b1','POS-001','closed');
SQL
# An idle privileged session must not consume the frontline unique slot.
# A simultaneous second frontline login must lose the same-device race.
psql -X -v ON_ERROR_STOP=1 >"$tmp/first-session.log" 2>&1 <<SQL &
BEGIN;
INSERT INTO public.pos_sessions VALUES ('staff1','t1','b1','POS-001','device1','u1','staff','active',NULL);
\! touch "$tmp/session-ready"
SELECT pg_sleep(2);
COMMIT;
SQL
first=$!
for i in {1..100}; do test -e "$tmp/session-ready" && break; sleep .05; done
test -e "$tmp/session-ready"
if psql -X -v ON_ERROR_STOP=1 -c "INSERT INTO public.pos_sessions VALUES ('staff2','t1','b1','pos-001','device1','u2','staff','active',NULL)" >"$tmp/second-session.log" 2>&1; then
  wait "$first"; cat "$tmp/second-session.log"; exit 1
fi
wait "$first"
grep -Eq 'uq_pos_sessions_device_(code|id)_active_scope' "$tmp/second-session.log"
test "$(psql -XAt -c "SELECT count(*) FROM public.pos_sessions WHERE status='active'")" = 2
echo 'PASS privileged session coexists with only one frontline session'
# A concurrent shift open must not create a second financial shift.
psql -X -v ON_ERROR_STOP=1 >"$tmp/first-shift.log" 2>&1 <<SQL &
BEGIN;
INSERT INTO public.shifts VALUES ('shift1','t1','b1','POS-001','open');
\! touch "$tmp/shift-ready"
SELECT pg_sleep(2);
COMMIT;
SQL
first=$!
for i in {1..100}; do test -e "$tmp/shift-ready" && break; sleep .05; done
test -e "$tmp/shift-ready"
if psql -X -v ON_ERROR_STOP=1 -c "INSERT INTO public.shifts VALUES ('shift2','t1','b1','pos-001','open')" >"$tmp/second-shift.log" 2>&1; then
  wait "$first"; cat "$tmp/second-shift.log"; exit 1
fi
wait "$first"
grep -q 'uq_shifts_open_device_code_scope' "$tmp/second-shift.log"
test "$(psql -XAt -c "SELECT count(*) FROM public.shifts WHERE tenant_id='t1' AND branch_id='b1' AND status='open'")" = 1
echo 'PASS concurrent open: exactly one open shift'
# Close history is not a lock; a different tenant or register has its own slot.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
UPDATE public.shifts SET status='closed' WHERE id='shift1';
INSERT INTO public.shifts VALUES ('next','t1','b1','POS-001','open');
INSERT INTO public.shifts VALUES ('other','t2','b1','POS-001','open');
INSERT INTO public.shifts VALUES ('other-device','t1','b1','POS-002','open');
UPDATE public.pos_sessions SET status='revoked'
WHERE id='staff1' AND tenant_id='t1' AND branch_id='b1' AND user_id='u1' AND status='active';
INSERT INTO public.pos_sessions VALUES ('reentry','t1','b1','POS-001','device1','u1','staff','active',NULL);
DO $$ BEGIN
  IF (SELECT count(*) FROM public.pos_sessions WHERE id='owner' AND status='active') <> 1 THEN
    RAISE EXCEPTION 'owner session lost';
  END IF;
  IF (SELECT count(*) FROM public.shifts WHERE tenant_id='t1' AND branch_id='b1' AND upper(device_code)='POS-001' AND status='open') <> 1 THEN
    RAISE EXCEPTION 'invalid shift count';
  END IF;
END $$;
SQL
echo 'PASS exact re-entry preserves owner and scoped shift uniqueness'
