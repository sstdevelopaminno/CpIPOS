import { describe, expect, it } from "vitest";
import { mobileCounterShiftOwned } from "../../src/lib/mobile-counter-shift-identity";
const session={id:"session-A",user_id:"staff-A",device_code:"MOBILE-A"};
const row={device_code:"MOBILE-A",opened_by:"staff-A",metadata:{opened_via:"mobile_counter_pilot",session_id:"session-A"}};
describe("mobile counter shift identity",()=>{
 it("accepts only the matching mobile owner/session/device",()=>expect(mobileCounterShiftOwned(row,session)).toBe(true));
 it.each([
   {...row,device_code:"MAIN"}, {...row,opened_by:"staff-B"},
   {...row,metadata:{...row.metadata,opened_via:"pre_entry_flow"}},
   {...row,metadata:{...row.metadata,session_id:"session-B"}},
   {...row,metadata:null}, {...row,metadata:[]},
 ])("rejects a foreign or unverifiable shift",other=>expect(mobileCounterShiftOwned(other,session)).toBe(false));
 it("rejects an absent device",()=>expect(mobileCounterShiftOwned(row,{...session,device_code:null})).toBe(false));
});
