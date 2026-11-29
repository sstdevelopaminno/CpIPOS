import {describe,it,expect} from "vitest";
import {rwLiveReadinessAllowed,parseRwLiveReadiness} from "../../src/lib/retail-wholesale/live-readiness-policy";
describe("shared database read-only RW readiness",()=>{
 const e={VERCEL_ENV:"production",RW_LIVE_READINESS_ENABLED:"true",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co"};
 it("requires exact production URL and explicit switch",()=>{
  expect(rwLiveReadinessAllowed(e)).toBe(true);
  for(const env of [{...e,VERCEL_ENV:"preview"},{...e,RW_LIVE_READINESS_ENABLED:"false"},{...e,NEXT_PUBLIC_SUPABASE_URL:"https://wznixoeezgyhtwurcswb.supabase.co"},{...e,NEXT_PUBLIC_SUPABASE_URL:e.NEXT_PUBLIC_SUPABASE_URL+".evil.test"},{}])expect(rwLiveReadinessAllowed(env)).toBe(false);
 });
 it("rejects any write-enabled or malformed response",()=>{
  const r={eligible:true,readiness_enrolled:false,warehouse_write_enabled:false,checkout_write_enabled:false,finance_write_enabled:false,production_release_authorized:false};
  expect(parseRwLiveReadiness(r)).toEqual(r);
  for(const key of ["warehouse_write_enabled","checkout_write_enabled","finance_write_enabled","production_release_authorized"])expect(parseRwLiveReadiness({...r,[key]:true})).toBeNull();
  expect(parseRwLiveReadiness({...r,readiness_enrolled:"true"})).toBeNull();
  expect(parseRwLiveReadiness(null)).toBeNull();
 });
});
