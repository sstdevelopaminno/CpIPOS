import {BarcodeFormat,BinaryBitmap,ChecksumException,DecodeHintType,FormatException,HybridBinarizer,MultiFormatReader,NotFoundException,RGBLuminanceSource} from "@zxing/library";
const formats=[BarcodeFormat.EAN_13,BarcodeFormat.EAN_8,BarcodeFormat.UPC_A,BarcodeFormat.UPC_E,BarcodeFormat.CODE_128,BarcodeFormat.CODE_39,BarcodeFormat.ITF,BarcodeFormat.QR_CODE];
// The caller keeps frames inside the browser. This function performs no network I/O.
export function decodeBarcodeFrame(rgba:Uint8ClampedArray,width:number,height:number):string[]{
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>960||height>960||rgba.length!==width*height*4)return [];
 const gray=new Uint8ClampedArray(width*height);
 for(let p=0,j=0;p<gray.length;p++,j+=4)gray[p]=(rgba[j]+2*rgba[j+1]+rgba[j+2])>>2;
 const reader=new MultiFormatReader();
 reader.setHints(new Map([[DecodeHintType.POSSIBLE_FORMATS,formats]]));
 try{return [reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(gray,width,height)))).getText()];}
 catch(e){if(e instanceof NotFoundException||e instanceof ChecksumException||e instanceof FormatException)return [];throw e;}
 finally{reader.reset();}
}
