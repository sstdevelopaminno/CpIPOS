import {describe,expect,it} from "vitest";
import {BarcodeFormat,QRCodeWriter} from "@zxing/library";
import {decodeBarcodeFrame} from "@/lib/retail-wholesale/barcode-frame-decoder";
function pixels(w:number,h:number,black:(x:number,y:number)=>boolean){
 const rgba=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=(y*w+x)*4;const v=black(x,y)?0:255;rgba[p]=rgba[p+1]=rgba[p+2]=v;rgba[p+3]=255;}
 return rgba;
}
describe("local camera frame decoding (no BarcodeDetector)",()=>{
 it("decodes a QR frame and preserves leading zeroes",()=>{
  const code="0000123456789",matrix=new QRCodeWriter().encode(code,BarcodeFormat.QR_CODE,240,240,new Map());
  expect(decodeBarcodeFrame(pixels(240,240,(x,y)=>matrix.get(x,y)),240,240)).toEqual([code]);
 });
 it("decodes an EAN-13 retail barcode from RGBA pixels",()=>{
  // Standard EAN-13 4006381333931; first digit 4 selects LGLLGG.
  const L=["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
  const R=L.map(s=>s.replace(/[01]/g,b=>b==="0"?"1":"0"));
  const G=R.map(s=>s.split("").reverse().join(""));
  const code="4006381333931",left=code.slice(1,7).split("").map((d,i)=>("LGLLGG"[i]==="L"?L:G)[Number(d)]).join(""),right=code.slice(7).split("").map(d=>R[Number(d)]).join("");
  const modules="000000000000101"+left+"01010"+right+"101000000000000",w=modules.length*3,h=120;
  expect(decodeBarcodeFrame(pixels(w,h,x=>modules[Math.floor(x/3)]==="1"),w,h)).toEqual([code]);
 });
 it("ignores empty and malformed frames",()=>{
  expect(decodeBarcodeFrame(pixels(240,120,()=>false),240,120)).toEqual([]);
  expect(decodeBarcodeFrame(new Uint8ClampedArray(1),240,120)).toEqual([]);
 });
});
