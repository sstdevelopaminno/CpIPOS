import { expect, it, vi } from "vitest";
import { handleStockKey } from "@/lib/retail-wholesale/stock-keys";

it("uses physical keys and respects input, modal, modifier and permission guards", () => {
  const click = vi.fn();
  const action = {click, getClientRects:()=>[1], closest:vi.fn().mockReturnValue(null)};
  const querySelector = vi.fn((selector:string)=>selector.startsWith("[data-rw-key") ? action : null);
  const querySelectorAll = vi.fn().mockReturnValue([]);
  class Target { closest(){return true;} }
  vi.stubGlobal("HTMLElement", Target);
  vi.stubGlobal("document", {querySelector,querySelectorAll});
  vi.stubGlobal("getComputedStyle",()=>({visibility:"visible"}));
  const press = (extra:Partial<KeyboardEvent>) => handleStockKey({code:"KeyW",preventDefault:vi.fn(),...extra} as KeyboardEvent);
  try {
    for(const letter of ["W","E","R","T"]){
      press({code:"Key"+letter,key:"ไ"});
      expect(querySelector).toHaveBeenLastCalledWith('[data-rw-key="'+letter+'"]');
    }
    expect(click).toHaveBeenCalledTimes(4);
    for(const guard of [{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true},{repeat:true},{isComposing:true},{defaultPrevented:true},{code:"KeyQ"}]) press(guard);
    press({target:new Target() as unknown as EventTarget});
    action.closest.mockReturnValueOnce(true);
    press({});
    querySelector.mockReturnValueOnce(action);
    press({});
    querySelectorAll.mockReturnValue([{...action,hasAttribute:()=>true}]);
    press({});
    expect(click).toHaveBeenCalledTimes(4);
    press({key:"Escape",code:"Escape"});
    expect(click).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllGlobals();
  }
});
