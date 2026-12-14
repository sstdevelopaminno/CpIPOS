import QRCode from "qrcode";

// Fixed public entry only. The signed-in phone determines identity and branch.
export const mobileStockUrl = "https://pos.cuttingpointinnovation.com/mobile/stock";
export const mobileStockQrOptions = {width:280,margin:4,errorCorrectionLevel:"M"} as const;

export function mobileStockQr() {
  return QRCode.toDataURL(mobileStockUrl,mobileStockQrOptions);
}
