import {describe,it,expect} from "vitest";
import {labelRehearsalAllowed} from "../../src/lib/retail-wholesale/label-rehearsal-gate";
describe("label rehearsal environment fence",()=>{
 const local={RW_LABEL_REHEARSAL_ENABLED:"true",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:54321"};
 it("allows explicit local runtime",()=>expect(labelRehearsalAllowed(local)).toBe(true));
 it("blocks absent flag, remote endpoints, production/preview and URL credential tricks",()=>{
  for(const env of [{...local,RW_LABEL_REHEARSAL_ENABLED:"false"},{...local,NEXT_PUBLIC_SUPABASE_URL:"https://example.supabase.co"},{...local,VERCEL:"1"},{...local,VERCEL_ENV:"production"},{...local,VERCEL_ENV:"preview"},{...local,NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1@remote.test"},{...local,NEXT_PUBLIC_SUPABASE_URL:"http://user@localhost"}])expect(labelRehearsalAllowed(env)).toBe(false);
 });
});
