import {POS118_INGREDIENT_PRICE_SCOPE as target} from "./ingredient-price-scope";

export type Pos118CloseSnapshot={
 version:1;shift_id:string;order_count:number;cancelled_order_count:number;
 gross_sales_satang:number;gross_cash_satang:number;gross_transfer_satang:number;
 refund_cash_satang:number;net_sales_satang:number;net_cash_satang:number;
 opening_cash_satang:number;expected_cash_satang:number;
};

function exactInt(v:unknown,signed=false):number{
 if(typeof v!=="number"||!Number.isSafeInteger(v)||(!signed&&v<0))throw Error("pos118_close_invalid");
 return v;
}
/** Reject even a server response with an inconsistent monetary identity. */
export function parsePos118CloseSnapshot(input:unknown,shiftId:string):Pos118CloseSnapshot{
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("pos118_close_invalid");
 const x=input as Record<string,unknown>;
 if(x.version!==1||x.shift_id!==shiftId||!shiftId)throw Error("pos118_close_invalid");
 const s:Pos118CloseSnapshot={version:1,shift_id:shiftId,order_count:exactInt(x.order_count),
  cancelled_order_count:exactInt(x.cancelled_order_count),gross_sales_satang:exactInt(x.gross_sales_satang),
  gross_cash_satang:exactInt(x.gross_cash_satang),gross_transfer_satang:exactInt(x.gross_transfer_satang),
  refund_cash_satang:exactInt(x.refund_cash_satang),net_sales_satang:exactInt(x.net_sales_satang,true),
  net_cash_satang:exactInt(x.net_cash_satang,true),opening_cash_satang:exactInt(x.opening_cash_satang),
  expected_cash_satang:exactInt(x.expected_cash_satang)};
 if(s.cancelled_order_count>s.order_count||s.gross_sales_satang!==s.gross_cash_satang+s.gross_transfer_satang||
   s.net_sales_satang!==s.gross_sales_satang-s.refund_cash_satang||s.net_cash_satang!==s.gross_cash_satang-s.refund_cash_satang||
   s.expected_cash_satang!==s.opening_cash_satang+s.net_cash_satang)throw Error("pos118_close_invalid");
 return s;
}

export function readPos118ClosedSnapshot(shift:{id:string;tenant_id:string;branch_id:string;device_code?:string|null;status:string;metadata?:unknown}):Pos118CloseSnapshot|null{
 if(shift.tenant_id!==target.tenant_id||shift.branch_id!==target.branch_id||shift.device_code!==target.device_code||shift.status!=="closed")return null;
 const metadata=shift.metadata;
 if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))return null;
 if(!Object.hasOwn(metadata,"pos118_close_snapshot_v1"))return null;
 return parsePos118CloseSnapshot((metadata as Record<string,unknown>).pos118_close_snapshot_v1,shift.id);
}

/** Original sales count/turnover are gross. Cash column is net of cash
 * refunds for this shift; separate fields explain both amounts. */
export function pos118CloseMetrics(s:Pos118CloseSnapshot){
 return {order_count:s.order_count,cancelled_order_count:s.cancelled_order_count,
  sales_total:s.gross_sales_satang/100,cash_total:s.net_cash_satang/100,
  transfer_total:s.gross_transfer_satang/100,gross_cash_total:s.gross_cash_satang/100,
  refund_cash_total:s.refund_cash_satang/100,net_sales_total:s.net_sales_satang/100};
}
