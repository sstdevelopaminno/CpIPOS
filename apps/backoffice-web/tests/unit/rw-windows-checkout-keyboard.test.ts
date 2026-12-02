import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {rwKeyboardAction,rwWindowsKeyboardEnabled,type RwKeyboardStage} from "../../src/lib/retail-wholesale/windows-checkout-keyboard";
const key=(key:string,code:string,extra:Partial<Parameters<typeof rwKeyboardAction>[1]>={})=>({key,code,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,isComposing:false,repeat:false,...extra});
describe("CUSTOM RW Windows checkout shortcuts",()=>{
 const scope={authorized:true,active:true,optical:false,reactMode:"general_sale",visible:true,platform:"Win32",userAgent:"Windows NT"};
 it("fails closed outside explicitly authorized active Windows RW",()=>{
  expect(rwWindowsKeyboardEnabled(scope)).toBe(true);
  for(const patch of [{authorized:false},{active:false},{optical:true},{reactMode:"home"},{reactMode:null},{visible:false},{platform:"Linux armv8l",userAgent:"Android"},{platform:"MacIntel",userAgent:"Macintosh"}])expect(rwWindowsKeyboardEnabled({...scope,...patch})).toBe(false);
 });
 it("maps the review choices using physical keys even under Thai layout",()=>{
  for(const [letter,action] of [["I","cancel"],["A","cancel"],["O","cash"],["S","cash"],["P","transfer"],["D","transfer"]]){
   expect(rwKeyboardAction("review",key(letter.toLowerCase(),"Key"+letter))).toEqual({type:action});
   expect(rwKeyboardAction("review",key("ก","Key"+letter))).toEqual({type:action});
  }
  expect(rwKeyboardAction("review",key("Enter","Enter"))).toBeNull();
 });
 it("maps both number rows, decimal, clear, delete and confirmation",()=>{
  for(let n=0;n<10;n++)for(const code of ["Digit"+n,"Numpad"+n])expect(rwKeyboardAction("cash",key(String(n),code))).toEqual({type:"digit",value:String(n)});
  expect(rwKeyboardAction("cash",key("-","Digit3"))).toEqual({type:"digit",value:"3"});
  expect(rwKeyboardAction("cash",key("*","Digit5"))).toEqual({type:"digit",value:"5"});
  expect(rwKeyboardAction("cash",key(".","NumpadDecimal"))).toEqual({type:"digit",value:"."});
  expect(rwKeyboardAction("cash",key(".","Period"))).toEqual({type:"digit",value:"."});
  expect(rwKeyboardAction("cash",key("*","NumpadMultiply"))).toEqual({type:"clear"});
  expect(rwKeyboardAction("cash",key("*","Digit8",{shiftKey:true}))).toEqual({type:"clear"});
  expect(rwKeyboardAction("cash",key("-","NumpadSubtract"))).toEqual({type:"delete"});
  expect(rwKeyboardAction("cash",key("-","Minus"))).toEqual({type:"delete"});
  for(const code of ["Enter","NumpadEnter"])expect(rwKeyboardAction("cash",key("Enter",code))).toEqual({type:"confirm"});
  for(const code of ["KeyI","KeyA"])expect(rwKeyboardAction("cash",key("ก",code))).toEqual({type:"cancel"});
  expect(rwKeyboardAction("cash",key("ArrowLeft","Numpad4"))).toBeNull();
  expect(rwKeyboardAction("cash",key("Delete","NumpadDecimal"))).toBeNull();
 });
 it("never maps payment shortcuts in sales or transfer, and ignores modified keys",()=>{
  for(const stage of ["sales","review","cash","transfer"] as RwKeyboardStage[]){
   for(const modifier of [{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true}])expect(rwKeyboardAction(stage,key("Enter","Enter",modifier))).toBeNull();
   expect(rwKeyboardAction(stage,key("Escape","Escape"))).toEqual(stage==="sales"?null:{type:"close"});
  }
  expect(rwKeyboardAction("sales",key("Enter","Enter"))).toEqual({type:"checkout"});
  expect(rwKeyboardAction("sales",key("a","KeyA"))).toBeNull();
  expect(rwKeyboardAction("transfer",key("Enter","Enter"))).toBeNull();
 });
 it("uses only the existing buttons; protects scanner suffix, busy queue, disabled buttons and competing dialogs",()=>{
  const source=readFileSync(new URL("../../src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  for(const snippet of [
   "body.data.is_custom === true && body.data.retail_wholesale === true",
   "rwKeyboardGrantCurrent && rwWindowsScannerTerminatorMode()",
   "if (scannerInput.value.trim()) return;",
   "if (event.repeat || scanBusy || scanQueue.length > 0 || groceryScanTimer !== null) return;",
   "if (rwWindowsScannerTerminatorMode()) return;",
   "if (dialogs.length > 1) return;",
   "button.disabled || button.getAttribute",
   "if (event.repeat) return;",
   'document.addEventListener("keydown", onRwCheckoutKey, true)',
   'document.removeEventListener("keydown", onRwCheckoutKey, true)',
   ".posui-btn--checkout",".posui-btn--review-cancel",".posui-btn--review-cash",".posui-btn--review-transfer",
   ".posui-btn--cash-cancel",".posui-btn--cash-confirm",".posui-cash-keypad__key",".posui-cash-keypad__cmd"
  ])expect(source).toContain(snippet);
 });
});
