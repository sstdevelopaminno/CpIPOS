import QRCode from "qrcode";
import {mobileCountUrl} from "@/lib/retail-wholesale/mobile-count-policy";
import {inventorySessionEnabled} from "@/lib/retail-wholesale/inventory-session-policy";
import {RwMobileCountQrDialog} from "./rw-mobile-count-qr-dialog";
export async function RwMobileCountQr({branchId,branchName,th,unavailableReason}:{branchId:string;branchName:string;th:boolean;unavailableReason?:string}){
 // An unavailable feature remains discoverable, but no QR or link is generated.
 if(unavailableReason)return <RwMobileCountQrDialog key={branchId} th={th} branchName={branchName} unavailableReason={unavailableReason}/>;
 const standalone=inventorySessionEnabled(process.env);
 const url=standalone?"https://pos.cuttingpointinnovation.com/rw-inventory/count?branch_id="+encodeURIComponent(branchId):mobileCountUrl(branchId);
 const image=await QRCode.toDataURL(url,{width:280,margin:4,errorCorrectionLevel:"M"});
 return <RwMobileCountQrDialog key={branchId} th={th} branchName={branchName} qrImage={image} url={url} standalone={standalone}/>;
}
