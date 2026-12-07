import {parseRwSessionStockAdjustment} from "./branch-stock-adjustment";
export type MobileStockCommand={branchId:string;productId:string;requestId:string;kind:"opening_balance"|"count_adjustment";delta:number;openingUnitCost:string|null};
export type MobileStockRecovery={actorId:string;command:MobileStockCommand};
export function mobileStockRecoveryKey(tenantId:string,branchId:string){return "cpipos:mobile-stock-pending:v1:"+tenantId+":"+branchId;}
export function decodeMobileStockRecovery(raw:string,branchId:string):MobileStockRecovery{
 const x=JSON.parse(raw) as MobileStockRecovery;
 if(!x||typeof x.actorId!=="string"||!x.actorId||!x.command||x.command.branchId!==branchId)throw Error("INVALID_RECOVERY");
 parseRwSessionStockAdjustment(x.command);
 return x;
}
