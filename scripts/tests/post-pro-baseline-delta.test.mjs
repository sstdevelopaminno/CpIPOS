import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSnapshots } from '../post-pro-baseline-delta.mjs';

const sample = {
  project_ref: 'abcdefghijklmnopqrst',
  database_name: 'postgres',
  sampled_at: '2026-12-20T00:00:00Z',
  stats_reset: '2026-12-01T00:00:00Z',
  connections: 10,
  max_connections: 60,
  blks_read: '100',
  blks_hit: '900',
  temp_files: '20',
  temp_bytes: '9007199254740993',
  deadlocks: '0',
  xact_commit: '100',
  xact_rollback: '0',
};
const later = (changes = {}) => ({
  ...sample, sampled_at: '2026-12-20T00:01:00Z', ...changes,
});

test('computes exact counter deltas and interval rates with bigint values', () => {
  const result = compareSnapshots(sample, later({
    blks_read: '102', blks_hit: '918', temp_bytes: '9007199254746993',
    xact_commit: '109', xact_rollback: '1', deadlocks: '1', connections: 12,
  }));
  assert.equal(result.status, 'comparable');
  assert.equal(result.deltas.temp_bytes, '6000');
  assert.equal(result.temp_bytes_per_second, 100);
  assert.equal(result.buffer_cache_hit_pct, 90);
  assert.equal(result.transaction_rollback_pct, 10);
  assert.equal(result.database_connections_share_of_server_max_pct, 20);
  assert.equal(result.new_deadlocks, true);
});

test('does not fabricate a percentage when no activity occurred', () => {
  const result = compareSnapshots(sample, later());
  assert.equal(result.buffer_cache_hit_pct, null);
  assert.equal(result.transaction_rollback_pct, null);
  assert.equal(result.temp_bytes_per_second, 0);
  assert.equal(result.new_deadlocks, false);
});

test('refuses different project/database identities', () => {
  assert.throws(() => compareSnapshots(sample, later({ project_ref: 'bcdefghijklmnopqrstu' })), /different project/);
  assert.throws(() => compareSnapshots(sample, later({ database_name: 'other' })), /different project/);
});

test('resets require a fresh baseline instead of negative deltas', () => {
  const result = compareSnapshots(sample, later({ stats_reset: '2026-12-20T00:00:30Z', temp_bytes: '0' }));
  assert.equal(result.status, 'not_comparable');
  assert.equal(result.reason, 'statistics_reset_changed');
  assert.equal(result.deltas, undefined);
});

test('detects decreasing counters even if reset timestamp did not change', () => {
  assert.equal(compareSnapshots(sample, later({ blks_hit: '899' })).reason, 'counter_decreased');
});

test('rejects missing reset, unordered samples, and timestamps without timezone', () => {
  assert.throws(() => compareSnapshots(sample, later({ stats_reset: null })), /stats_reset/);
  assert.throws(() => compareSnapshots(sample, sample), /chronological/);
  assert.throws(() => compareSnapshots(sample, later({ sampled_at: '2026-12-20T00:01:00' })), /timezone/);
});

test('rejects malformed counters and unsafe JSON numbers', () => {
  for (const value of ['-1', '1.5', '', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => compareSnapshots(sample, later({ temp_bytes: value })), /temp_bytes/);
  }
});

test('requires real integer connection counts and explicit identity', () => {
  assert.throws(() => compareSnapshots(sample, later({ max_connections: 0 })), /connection/);
  assert.throws(() => compareSnapshots(sample, later({ connections: '12' })), /connection/);
  assert.throws(() => compareSnapshots(sample, later({ project_ref: undefined })), /project_ref/);
});
