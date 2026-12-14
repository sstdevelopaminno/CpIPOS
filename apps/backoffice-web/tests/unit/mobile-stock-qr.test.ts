import {expect,it} from "vitest";
import QRCode from "qrcode";
import {BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource} from "@zxing/library";
import {mobileStockQr,mobileStockQrOptions,mobileStockUrl} from "@/lib/retail-wholesale/mobile-stock-qr";

it("encodes only the HTTPS mobile inventory entry without credentials or branch scope", async()=>{
  expect(await mobileStockQr()).toMatch(/^data:image\/png;base64,/);
  const {modules}=QRCode.create(mobileStockUrl,{errorCorrectionLevel:mobileStockQrOptions.errorCorrectionLevel});
  const margin=mobileStockQrOptions.margin;
  const width=(modules.size+2*margin)*6;
  const pixels=new Uint8ClampedArray(width*width).fill(255);
  for(let y=0;y<modules.size;y++) for(let x=0;x<modules.size;x++) {
    if(!modules.get(y,x)) continue;
    for(let j=0;j<6;j++) {
      const start=((y+margin)*6+j)*width+(x+margin)*6;
      pixels.fill(0,start,start+6);
    }
  }
  const image=new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels,width,width)));
  expect(new QRCodeReader().decode(image).getText()).toBe("https://pos.cuttingpointinnovation.com/mobile/stock");
});
