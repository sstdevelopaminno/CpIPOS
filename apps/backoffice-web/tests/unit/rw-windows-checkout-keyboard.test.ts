import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {RW_SCAN_IDLE_MS} from "../../src/lib/retail-wholesale/windows-scan-bridge";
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
 it("keeps payment and sales actions separated and ignores modified keys",()=>{
  for(const stage of ["sales","review","cash","transfer"] as RwKeyboardStage[]){
   for(const modifier of [{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true}])expect(rwKeyboardAction(stage,key("Enter","Enter",modifier))).toBeNull();
   expect(rwKeyboardAction(stage,key("Escape","Escape"))).toEqual(stage==="sales"?null:{type:"close"});
  }
  expect(rwKeyboardAction("sales",key("Enter","Enter"))).toEqual({type:"checkout"});
  expect(rwKeyboardAction("sales",key("a","KeyA"))).toBeNull();
  expect(rwKeyboardAction("transfer",key("Enter","Enter"))).toEqual({type:"confirm"});
  expect(rwKeyboardAction("transfer",key("Shift","ShiftLeft",{shiftKey:true}))).toEqual({type:"notice"});
  expect(rwKeyboardAction("transfer",key("Shift","ShiftRight",{shiftKey:true}))).toEqual({type:"notice"});
  expect(rwKeyboardAction("cash",key("Shift","ShiftLeft",{shiftKey:true}))).toBeNull();
  for(const [letter,action] of [["F","hold"],["G","held"],["H","drawer"],["J","discount"],["K","member"]]) {
   expect(rwKeyboardAction("sales",key(letter.toLowerCase(),"Key"+letter))).toEqual({type:action});
   expect(rwKeyboardAction("sales",key("ก","Key"+letter))).toEqual({type:action});
   expect(rwKeyboardAction("cash",key(letter.toLowerCase(),"Key"+letter))).toBeNull();
  }
 });
 it("gives slow RW HID bursts a longer idle window without delaying explicit terminators",()=>{
  expect(RW_SCAN_IDLE_MS).toBe(350);
  const source=readFileSync(new URL("../../src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  expect(source).toContain("if (code && !event.repeat) void submitScan(code, status, input, submit)");
  expect(source).toContain("paste ? 0 : rw ? RW_SCAN_IDLE_MS : OPTICAL_SCAN_IDLE_MS");
  expect(source).toContain("input.value.trim() !== raw");
  expect(source).toContain("if (groceryScanTimer !== null) window.clearTimeout(groceryScanTimer)");
 });
 it("preserves native Enter activation on focused payment controls",()=>{
  const source=readFileSync(new URL("../../src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  const handler=source.slice(source.indexOf("      if (dialog) {",source.indexOf("const onRwCheckoutKey =")),source.indexOf("const onRwCheckoutKeyUp ="));
  const guard='if (action.type === "confirm" && active?.closest("button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[contenteditable]:not([contenteditable=false])")) return;';
  expect(handler).toContain(guard);
  expect(handler.indexOf(guard)).toBeLessThan(handler.indexOf("event.preventDefault(); event.stopPropagation();"));
  expect(handler).toContain('stage === "transfer" ? ".posui-btn--transfer-confirm" : ".posui-btn--cash-confirm"');
 });
 it("preserves native Enter on sales action buttons while allowing scanner checkout",()=>{
  const source=readFileSync(new URL("../../src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  const start=source.indexOf('const action = rwKeyboardAction("sales", event);');
  const handler=source.slice(start,source.indexOf("const onRwCheckoutKeyUp =",start));
  const guard='if (action.type === "checkout" && active !== scannerInput && active?.closest("button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[contenteditable]:not([contenteditable=false])")) return;';
  expect(handler).toContain(guard);
  expect(handler.indexOf(guard)).toBeLessThan(handler.indexOf("event.preventDefault(); event.stopPropagation();"));
  expect(handler).toContain("if (scannerInput.value.trim()) return;");
  expect(handler).toContain('if (action.type !== "checkout" && active === scannerInput) {');
  expect(handler).toContain('.posui-btn--checkout');
 });
 it("uses only the existing buttons; protects scanner suffix, busy queue, disabled buttons and competing dialogs",()=>{
  const source=readFileSync(new URL("../../src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  for(const snippet of [
   "body.data.is_custom === true && body.data.retail_wholesale === true",
   "rwKeyboardGrantCurrent && rwWindowsScannerMode()",
   "if (scannerInput.value.trim()) return;",
   "if (event.repeat || scanBusy || scanQueue.length > 0 || groceryScanTimer !== null) return;",
   "const rw = rwWindowsScannerMode();",
   "rw ? groceryFastKeyCount < 4 : groceryFastKeyCount < 5",
   "paste ? 0 : rw ? RW_SCAN_IDLE_MS : OPTICAL_SCAN_IDLE_MS",
   "rwCheckoutQuietUntil = rwIdleBurst ? window.performance.now() + RW_LATE_SUFFIX_MS : 0",
   "lateSuffixUntil:rwCheckoutQuietUntil,now:window.performance.now()",
   "field.value !== expected",
   "clearRwLetterTimer();",
   ".posui-pin-modal__close", ".posui-held-modal__header > button", ".posui-cart-drawer__header > button",
   "document.elementFromPoint(window.innerWidth / 2,window.innerHeight / 2)",
   "if (dialogs.length > 1) return;",
   "button.disabled || button.getAttribute",
   "if (event.repeat) return;",
   'document.addEventListener("keydown", onRwCheckoutKey, true)',
   'document.removeEventListener("keydown", onRwCheckoutKey, true)',
   ".posui-btn--checkout",".posui-btn--review-cancel",".posui-btn--review-cash",".posui-btn--review-transfer",
   ".posui-btn--cash-cancel",".posui-btn--cash-confirm",".posui-cash-keypad__key",".posui-cash-keypad__cmd",
   ".posui-btn--transfer-confirm",".posui-btn--payment-notice",
   '!modal.classList.contains("posui-discount-popup") && modal.querySelector(".posui-btn--cash-confirm")',
   ".posui-payment-modal--cash:not(.posui-discount-popup):has(.posui-btn--cash-confirm)",
   'if (event.key !== "Shift" || event.ctrlKey || event.altKey || event.metaKey) resetRwShift();',
   'document.addEventListener("keyup", onRwCheckoutKeyUp, true)',
   'document.removeEventListener("keyup", onRwCheckoutKeyUp, true)',
   "!target.modal.isConnected || !dialogs[0].contains(target.modal)",
   'if (action.type !== "checkout" && active === scannerInput) {',
   'input.blur(); return;'
  ])expect(source).toContain(snippet);
 });
});
