import {describe,it,expect} from "vitest";
import {rwCheckoutReadinessProbeAllowed,parseRwCheckoutReadiness} from "../../src/lib/retail-wholesale/checkout-release-policy";
const env={VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_CHECKOUT_READINESS_ENABLED:"true"};
const result={version:1,eligible:true,session_verified:true,device_verified:true,shift_verified:true,readiness_enrolled:true,checkout_write_enabled:false,payment_write_enabled:false,document_write_enabled:false,print_enqueue_enabled:false,production_release_authorized:false};
describe("RW production readiness only",()=>{
 it("defaults off and denies wrong environment and project",()=>{
  expect(rwCheckoutReadinessProbeAllowed(env)).toBe(true);
  for(const e of [{},{...env,RW_CHECKOUT_READINESS_ENABLED:"false"},{...env,VERCEL_ENV:"preview"},{...env,NEXT_PUBLIC_SUPABASE_URL:"https://wznixoeezgyhtwurcswb.supabase.co"},{...env,NEXT_PUBLIC_SUPABASE_URL:env.NEXT_PUBLIC_SUPABASE_URL+"/rest/v1"}])expect(rwCheckoutReadinessProbeAllowed(e)).toBe(false);
 });
 it("enrolment never grants writes and unknown/missing response fields fail closed",()=>{
  expect(parseRwCheckoutReadiness(result)).toEqual(result);
  expect(parseRwCheckoutReadiness({...result,readiness_enrolled:false})?.checkout_write_enabled).toBe(false);
  for(const k of ["checkout_write_enabled","payment_write_enabled","document_write_enabled","print_enqueue_enabled","production_release_authorized"])expect(parseRwCheckoutReadiness({...result,[k]:true})).toBeNull();
  for(const v of [null,[],{...result,session_verified:false},{...result,version:2},{...result,unknown:true},{...result,device_verified:undefined}])expect(parseRwCheckoutReadiness(v)).toBeNull();
 });
});
