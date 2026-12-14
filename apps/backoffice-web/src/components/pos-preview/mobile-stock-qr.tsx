import { RwMobileCountQrDialog } from "./rw-mobile-count-qr-dialog";
import { mobileStockQr, mobileStockUrl } from "@/lib/retail-wholesale/mobile-stock-qr";

export async function MobileStockQr({th,branchName}:{th:boolean;branchName:string}) {
  const qrImage = await mobileStockQr();
  return <RwMobileCountQrDialog portrait th={th} branchName={branchName} qrImage={qrImage} url={mobileStockUrl}/>;
}
