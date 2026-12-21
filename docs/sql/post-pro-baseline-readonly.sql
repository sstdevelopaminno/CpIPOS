-- Run one time per sample in the intended Supabase project's SQL editor.
-- Metadata only: no user tables, raw query text, extensions, resets or writes.
SELECT
  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sampled_at,
  to_char(stats_reset AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stats_reset,
  current_database() AS database_name,
  numbackends AS connections,
  current_setting('max_connections')::integer AS max_connections,
  blks_read::text AS blks_read,
  blks_hit::text AS blks_hit,
  temp_files::text AS temp_files,
  temp_bytes::text AS temp_bytes,
  deadlocks::text AS deadlocks,
  xact_commit::text AS xact_commit,
  xact_rollback::text AS xact_rollback
FROM pg_stat_database
WHERE datname = current_database();
