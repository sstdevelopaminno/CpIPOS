import test from "node:test";
import assert from "node:assert/strict";
import { validateLocalStatus } from "../qa/pos118-local-qa.mjs";
const token=(role,iss="supabase-demo")=>"header."+Buffer.from(JSON.stringify({role,iss})).toString("base64url")+".signature";
const status=(overrides={})=>Object.entries({
  DB_URL:"postgresql://postgres:qa%21password@127.0.0.1:54322/postgres",
  API_URL:"http://127.0.0.1:54321",
  ANON_KEY:token("anon"),SERVICE_ROLE_KEY:token("service_role"),...overrides
}).map(([k,v])=>k+'="'+v+'"').join("\n");
test("local QA status accepts only local scoped role keys, fixed ports and DB",()=>{
 assert.equal(validateLocalStatus(status()).password,"qa!password");
 for(const DB_URL of [
  "postgresql://postgres:secret@database.example.test:54322/postgres",
  "postgresql://postgres:secret@127.0.0.1:5432/postgres",
  "postgresql://postgres:secret@127.0.0.1:54322/merchant",
  "postgresql://postgres:secret@127.0.0.1:54322/postgres?host=remote.example.test",
  "postgresql://root:secret@127.0.0.1:54322/postgres",
 ]) assert.throws(()=>validateLocalStatus(status({DB_URL})));
 for(const API_URL of ["https://database.example.test","http://127.0.0.1:54320","http://127.0.0.1:54321/x","http://user@127.0.0.1:54321"])
  assert.throws(()=>validateLocalStatus(status({API_URL})));
 assert.throws(()=>validateLocalStatus(status({SERVICE_ROLE_KEY:token("service_role","supabase")})));
 assert.throws(()=>validateLocalStatus(status({SERVICE_ROLE_KEY:token("anon")})));
 assert.throws(()=>validateLocalStatus(status()+"\nAPI_URL=\"http://127.0.0.1:54321\""));
});
