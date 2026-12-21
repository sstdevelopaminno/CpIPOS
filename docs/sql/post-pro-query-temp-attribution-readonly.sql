-- Bounded metadata-only statement attribution. Run only on CpiPOS-001 after verifying extension schema and version.
-- Never return query text or join business tables. No reset, configuration changes, or EXPLAIN ANALYZE.
-- Cumulative retained entries, not 24-hour deltas; evictions, resets, nested/top-level overlap and
-- catalog-pattern false positives mean this is triage only, never proof of physical IO or POS latency.
WITH entries AS MATERIALIZED (
 SELECT s.queryid::text AS query_id, s.userid, s.toplevel,
 CASE WHEN s.userid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='postgres') THEN 'postgres'
 WHEN s.userid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='authenticated') THEN 'authenticated'
 WHEN s.userid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='service_role') THEN 'service_role'
 WHEN s.userid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='anon') THEN 'anon' ELSE 'other' END AS role_class,
 CASE WHEN s.query IS NULL THEN 'unavailable'
 WHEN s.query ~* '(pg_catalog|information_schema|pg_stat_|pg_attribute|pg_class|pg_namespace|pg_constraint|pg_proc|pg_policy)' THEN 'catalog_pattern'
 ELSE 'other_or_unknown' END AS query_pattern,
 s.calls, s.temp_blks_written
 FROM extensions.pg_stat_statements s
 WHERE s.dbid=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
), ranked AS (
 SELECT *, row_number() OVER (ORDER BY temp_blks_written DESC,query_id,userid,toplevel) AS rn
 FROM entries WHERE temp_blks_written>0
), totals AS (
 SELECT count(*) AS retained_entries, count(*) FILTER (WHERE temp_blks_written>0) AS writer_entries,
 coalesce(sum(temp_blks_written::numeric),0) AS written_blocks,
 coalesce(sum(temp_blks_written::numeric) FILTER (WHERE query_pattern='catalog_pattern'),0) AS catalog_blocks
 FROM entries
), ranked_totals AS (
 SELECT count(*) FILTER (WHERE rn<=5) AS top_count,
 coalesce(sum(temp_blks_written::numeric) FILTER (WHERE rn<=5),0) AS top_blocks,
 coalesce(sum(temp_blks_written::numeric) FILTER (WHERE rn>5),0) AS remaining_blocks,
 coalesce(min(temp_blks_written) FILTER (WHERE rn<=5),0) AS top_min,
 coalesce(max(temp_blks_written) FILTER (WHERE rn>5),0) AS remainder_max,
 coalesce(jsonb_agg(jsonb_build_object('query_id',query_id,'role_class',role_class,'toplevel',toplevel,
 'query_pattern',query_pattern,'calls',calls::text,'written_blocks',temp_blks_written::text) ORDER BY rn)
 FILTER (WHERE rn<=5),'[]'::jsonb) AS top_writers
 FROM ranked
)
SELECT statement_timestamp() AS sampled_at,current_database() AS database_name,
 i.stats_reset,i.dealloc::text,current_setting('block_size') AS block_size,
 t.retained_entries,t.writer_entries,t.written_blocks::text,t.catalog_blocks::text,
 r.top_count,r.top_blocks::text,r.remaining_blocks::text,r.top_min::text,r.remainder_max::text,r.top_writers,
 CASE WHEN t.written_blocks=r.top_blocks+r.remaining_blocks
 AND t.writer_entries>=r.top_count AND r.top_count=least(5,t.writer_entries)
 AND r.remainder_max<=r.top_min
 AND r.remaining_blocks<= (t.writer_entries-r.top_count)::numeric*r.remainder_max
 AND t.catalog_blocks BETWEEN 0 AND t.written_blocks
 THEN 'CONSISTENT_SNAPSHOT_ONLY' ELSE 'BLOCKED_INCONSISTENT' END AS gate
FROM totals t CROSS JOIN ranked_totals r CROSS JOIN extensions.pg_stat_statements_info i;
