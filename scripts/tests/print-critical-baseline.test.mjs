import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
const root=fileURLToPath(new URL("../../",import.meta.url));
const manifestPath="docs/ops/stable-baseline-print-critical.json";
test("print-critical release gate rejects changed, missing or unlisted shared print sources",()=>{
 const m=JSON.parse(readFileSync(resolve(root,manifestPath),"utf8"));
 assert.equal(m.version,1);
 assert.equal(m.group,"print-critical");
 assert.match(m.baseline,/^[0-9a-f]{40}$/);
 assert.ok(m.files.length>=138,"Protected print paths were removed");
 const seen=new Set();
 const drift=[];
 for(const e of m.files){
  assert.ok(typeof e.path==="string"&&!e.path.startsWith("/")&&!e.path.split("/").includes(".."));
  assert.match(e.blob,/^[0-9a-f]{40}$/);
  assert.ok(!seen.has(e.path),"Duplicate protected print path: "+e.path);
  seen.add(e.path);
  let actual;
  try{actual=execFileSync("git",["hash-object","--",e.path],{cwd:root,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim()}catch{actual="missing/unreadable"}
  if(actual!==e.blob)drift.push({path:e.path,expected:e.blob,actual});
 }
 for(const directory of ["apps/backoffice-web/src/lib/printing","apps/backoffice-web/src/components/printing"]){
  for(const file of readdirSync(resolve(root,directory),{withFileTypes:true})){
   if(file.isFile()&&/\.tsx?$/.test(file.name))assert.ok(seen.has(directory+"/"+file.name),"New print source requires explicit baseline coverage: "+file.name);
  }
 }
 assert.deepEqual(drift,[],"Print-critical drift: follow docs/ops/PRINT-STANDARD-CHANGE-CONTROL.md; do not blindly refresh fingerprints.");
});
