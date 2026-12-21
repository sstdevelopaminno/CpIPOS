import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// No database access. Accept only exact unsigned decimal counters, preferably strings.
function integer(value, field) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) return BigInt(value);
  throw new Error('Invalid integer: ' + field);
}
export function validateAttribution(row) {
  assert.equal(row.database_name, 'postgres', 'Unexpected database');
  assert.equal(row.gate, 'CONSISTENT_SNAPSHOT_ONLY', 'SQL gate did not pass');
  assert.ok(Number.isFinite(Date.parse(row.sampled_at)), 'Missing sample timestamp');
  assert.ok(Number.isFinite(Date.parse(row.stats_reset)), 'Missing statement reset timestamp');
  assert.ok(Date.parse(row.stats_reset) <= Date.parse(row.sampled_at), 'Reset after sample');
  integer(row.dealloc, 'dealloc');
  const counts = Object.fromEntries(['block_size','retained_entries','writer_entries','written_blocks','catalog_blocks',
    'top_count','top_blocks','remaining_blocks','top_min','remainder_max'].map(k => [k,integer(row[k], k)]));
  const c = counts;
  assert.ok(c.block_size > 0n, 'Invalid block size');
  assert.ok(c.writer_entries <= c.retained_entries, 'Writer count exceeds retained count');
  assert.ok(c.catalog_blocks <= c.written_blocks, 'Catalog blocks exceed total');
  assert.ok(c.top_count === (c.writer_entries < 5n ? c.writer_entries : 5n), 'Top count mismatch');
  assert.ok(Array.isArray(row.top_writers) && BigInt(row.top_writers.length) === c.top_count, 'Top row count mismatch');
  let sum = 0n, previous = null;
  for (const writer of row.top_writers) {
    const n = integer(writer.written_blocks,'writer.written_blocks');
    integer(writer.calls,'writer.calls');
    assert.ok(n > 0n && (previous === null || n <= previous),'Unsorted or empty writer');
    sum += n;
    previous = n;
  }
  assert.equal(sum,c.top_blocks,'Top sum mismatch');
  assert.equal(previous ?? 0n,c.top_min,'Top minimum mismatch');
  assert.equal(c.top_blocks+c.remaining_blocks,c.written_blocks,'Total reconciliation mismatch');
  const remainingCount = c.writer_entries-c.top_count;
  assert.ok(c.remainder_max <= c.top_min,'Remaining writer exceeds top minimum');
  assert.ok(c.remaining_blocks <= remainingCount*c.remainder_max,'Remaining sum exceeds maximum possible');
  assert.ok(c.remaining_blocks >= remainingCount,'Positive writer count mismatch');
  assert.ok(c.remainder_max <= c.remaining_blocks,'Remaining maximum exceeds sum');
  assert.ok(remainingCount !== 0n || (c.remaining_blocks === 0n && c.remainder_max === 0n),'Unexpected remaining writers');
  return {
    gate:'CONSISTENT_SNAPSHOT_ONLY',
    written_bytes:String(c.written_blocks*c.block_size),
    catalog_pattern_written_bytes:String(c.catalog_blocks*c.block_size),
    top_written_bytes:String(c.top_blocks*c.block_size),
    limit:'Cumulative retained statement telemetry only; not a 24-hour delta, physical I/O or POS latency.'
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const row = Array.isArray(data) && data.length === 1 ? data[0] : data;
    console.log(JSON.stringify(validateAttribution(row),null,2));
  } catch (error) {
    console.error('BLOCKED_INCONSISTENT:',error.message);
    process.exitCode = 1;
  }
}
