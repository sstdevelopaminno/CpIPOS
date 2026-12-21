import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAttribution } from '../post-pro-query-attribution-check.mjs';

const valid = () => ({
 database_name:'postgres',gate:'CONSISTENT_SNAPSHOT_ONLY',sampled_at:'2026-12-21T00:25:08Z',
 stats_reset:'2026-05-17T12:59:28Z',dealloc:'63',block_size:'8192',
 retained_entries:4901,writer_entries:21,written_blocks:'165434',catalog_blocks:'165434',
 top_count:5,top_blocks:'150638',remaining_blocks:'14796',top_min:'2868',remainder_max:'2156',
 top_writers:[89902,50896,3530,3442,2868].map(n=>({written_blocks:String(n),calls:'1'}))
});
test('valid cumulative snapshot computes exact bytes',()=>{
 const row=valid(), out=validateAttribution(row);
 assert.equal(out.written_bytes,String(165434n*8192n));
 assert.equal(out.catalog_pattern_written_bytes,out.written_bytes);
});
test('no temp writers is valid, not evidence of no physical IO',()=>{
 const row={...valid(),writer_entries:0,written_blocks:'0',catalog_blocks:'0',top_count:0,top_blocks:'0',remaining_blocks:'0',top_min:'0',remainder_max:'0',top_writers:[]};
 assert.equal(validateAttribution(row).written_bytes,'0');
});
test('precise above JS safe integer when given as text',()=>{
 const row={...valid(),writer_entries:1,written_blocks:'9007199254740993',catalog_blocks:'0',top_count:1,top_blocks:'9007199254740993',remaining_blocks:'0',top_min:'9007199254740993',remainder_max:'0',top_writers:[{written_blocks:'9007199254740993',calls:'1'}]};
 assert.equal(validateAttribution(row).written_bytes,String(9007199254740993n*8192n));
});
for (const [name,modify] of [
 ['SQL gate failed',r=>r.gate='BLOCKED_INCONSISTENT'],
 ['total mismatch',r=>r.written_blocks='165435'],
 ['top list mismatch',r=>r.top_writers[0].written_blocks='89901'],
 ['remaining bound impossible',r=>{r.written_blocks='250638';r.catalog_blocks='250638';r.remaining_blocks='100000'}],
 ['unsorted list',r=>r.top_writers.reverse()],
 ['negative counter',r=>r.dealloc='-1'],
 ['unsafe JSON counter',r=>r.written_blocks=9007199254740992],
 ['wrong database',r=>r.database_name='other'],
 ['future reset',r=>r.stats_reset='2027-01-01T00:00:00Z'],
 ['catalog exceeds total',r=>r.catalog_blocks='165435'],
 ['too many writers',r=>r.writer_entries=5000],
 ['missing writer row',r=>r.top_writers.pop()],
 ['remainder max exceeds top min',r=>r.remainder_max='2869'],
 ['invalid block size',r=>r.block_size='0'],
 ['wrong top count',r=>r.top_count=4]
]) test('reject '+name,()=>{const row=valid();modify(row);assert.throws(()=>validateAttribution(row));});
