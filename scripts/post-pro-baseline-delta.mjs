import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const counters = [
  'blks_read', 'blks_hit', 'temp_files', 'temp_bytes',
  'deadlocks', 'xact_commit', 'xact_rollback',
];

function requireTimestamp(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error(`${name} must be an ISO timestamp with timezone`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`${name} is invalid`);
  return ms;
}

function counter(value, name) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new Error(`${name}: use a decimal string for large counters`);
  }
  if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(String(value))) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return BigInt(value);
}

function parseSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('snapshot must be an object');
  }
  if (typeof snapshot.project_ref !== 'string' || !/^[a-z0-9]{20}$/.test(snapshot.project_ref)) {
    throw new Error('explicit Supabase project_ref required');
  }
  if (typeof snapshot.database_name !== 'string' || !snapshot.database_name) {
    throw new Error('database_name required');
  }
  const time = requireTimestamp(snapshot.sampled_at, 'sampled_at');
  const reset = requireTimestamp(snapshot.stats_reset, 'stats_reset');
  if (reset > time) throw new Error('stats_reset is after sampled_at');
  const connections = Number(snapshot.connections);
  const maxConnections = Number(snapshot.max_connections);
  if (!Number.isSafeInteger(snapshot.connections) || connections < 0 ||
      !Number.isSafeInteger(snapshot.max_connections) || maxConnections <= 0) {
    throw new Error('invalid connection snapshot');
  }
  const values = Object.fromEntries(counters.map((key) => [key, counter(snapshot[key], key)]));
  return { snapshot, time, reset, connections, maxConnections, values };
}

function rate(numerator, denominator, scale = 1n) {
  if (denominator === 0n) return null;
  // Compute to 2 decimal places without rounding large bigint counters via Number.
  const hundredths = (numerator * scale * 100n + denominator / 2n) / denominator;
  return Number(hundredths) / 100;
}

export function compareSnapshots(before, after) {
  const a = parseSnapshot(before);
  const b = parseSnapshot(after);
  if (before.project_ref !== after.project_ref || before.database_name !== after.database_name) {
    throw new Error('different project or database: refusing to compare');
  }
  if (b.time <= a.time) throw new Error('samples must be chronological');
  const summary = {
    project_ref: after.project_ref,
    sampled_from: before.sampled_at,
    sampled_to: after.sampled_at,
    elapsed_seconds: (b.time - a.time) / 1000,
    current_database_connections: b.connections,
    configured_server_max_connections: b.maxConnections,
    // Numerator is per-database, denominator is server-wide; not full server utilization.
    database_connections_share_of_server_max_pct: rate(BigInt(b.connections), BigInt(b.maxConnections), 100n),
  };
  if (b.reset !== a.reset) {
    return { ...summary, status: 'not_comparable', reason: 'statistics_reset_changed' };
  }
  const delta = Object.fromEntries(counters.map((key) => [key, b.values[key] - a.values[key]]));
  if (Object.values(delta).some((value) => value < 0n)) {
    return { ...summary, status: 'not_comparable', reason: 'counter_decreased' };
  }
  return {
    ...summary,
    status: 'comparable',
    deltas: Object.fromEntries(counters.map((key) => [key, delta[key].toString()])),
    temp_bytes_per_second: rate(delta.temp_bytes, BigInt(b.time - a.time), 1000n),
    buffer_cache_hit_pct: rate(delta.blks_hit, delta.blks_hit + delta.blks_read, 100n),
    transaction_rollback_pct: rate(delta.xact_rollback, delta.xact_commit + delta.xact_rollback, 100n),
    new_deadlocks: delta.deadlocks > 0n,
    notes: [
      'Cumulative database counters, not hardware IOPS, CPU, RAM or current disk occupancy.',
      'Rollback rate includes application and expected transaction rollbacks; investigate context.',
      'No automatic configuration, resource scaling or alert delivery.',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/post-pro-baseline-delta.mjs before.json after.json');
    const [before, after] = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')));
    const result = compareSnapshots(before, after);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'comparable') process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid snapshot');
    process.exitCode = 1;
  }
}
