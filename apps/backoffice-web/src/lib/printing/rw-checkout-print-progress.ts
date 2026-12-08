export const RW_WINDOWS_DOCUMENT_RESULT_EVENT="cpi-rw-windows-document-result";
export type RwReceiptAttempt={orderNo:string;startedAt:number};
export type RwNoticeAttempt=RwReceiptAttempt&{jobIds:string[]};
export type RwDocumentResult={jobId:string;orderNo:string|null;receipt:boolean;status:"spooled"|"failed";receivedAt:number};
export type RwProgress="pending"|"spooled"|"failed"|"unknown";
export function readRwDocumentResult(value:unknown,receivedAt:number):RwDocumentResult|null{
 if(!value||typeof value!=="object"||!Number.isFinite(receivedAt))return null;
 const d=value as Record<string,unknown>;
 if(typeof d.jobId!=="string"||!d.jobId||typeof d.receipt!=="boolean"||(d.orderNo!==null&&typeof d.orderNo!=="string")||(d.status!=="spooled"&&d.status!=="failed"))return null;
 return {jobId:d.jobId,orderNo:d.orderNo,receipt:d.receipt,status:d.status,receivedAt};
}
export function rememberRwDocumentResult(results:RwDocumentResult[],result:RwDocumentResult):RwDocumentResult[]{
 return [...results.filter(x=>x.jobId!==result.jobId),result].slice(-64);
}
export function rwReceiptProgress(attempt:RwReceiptAttempt,results:RwDocumentResult[],expired:boolean):RwProgress{
 const matching=results.filter(x=>x.receipt&&x.orderNo===attempt.orderNo&&x.receivedAt>=attempt.startedAt);
 if(matching.some(x=>x.status==="failed"))return "failed";
 if(matching.some(x=>x.status==="spooled"))return "spooled";
 return expired?"unknown":"pending";
}
export function rwNoticeProgress(attempt:RwNoticeAttempt,results:RwDocumentResult[],expired:boolean):RwProgress{
 const ids=new Set(attempt.jobIds);
 const matching=results.filter(x=>ids.has(x.jobId)&&!x.receipt&&x.receivedAt>=attempt.startedAt);
 if(matching.some(x=>x.status==="failed"))return "failed";
 if(ids.size>0&&[...ids].every(id=>matching.some(x=>x.jobId===id&&x.status==="spooled")))return "spooled";
 return expired?"unknown":"pending";
}
