import { CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS, type CustomerDisplayV2ItemPayload, type CustomerDisplayV2Payload } from "./customer-display-v2";
export type RecyclingDisplayInput = {
  storeName:string; branchName:string; deviceCode:string|null; direction:"buy"|"sell";
  lines:CustomerDisplayV2ItemPayload[]; subtotalMinor:number; vatMinor:number;
  ready:boolean; confirmed?:{direction:"buy"|"sell"; receiptNo:string|null; totalMinor:number; confirmedAt:number}|null;
};
export function buildRecyclingDisplay(input:RecyclingDisplayInput,now:number):CustomerDisplayV2Payload {
  const stamp=new Date(now).toISOString();
  const committed=input.ready && input.confirmed && now>=input.confirmed.confirmedAt && now-input.confirmed.confirmedAt<CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS && Number.isSafeInteger(input.confirmed.totalMinor) && input.confirmed.totalMinor>=0 ? input.confirmed : null;
  const validDraft=input.ready && !committed && input.lines.length>0 && Number.isSafeInteger(input.subtotalMinor) && input.subtotalMinor>=0 && Number.isSafeInteger(input.vatMinor) && input.vatMinor>=0 && Number.isSafeInteger(input.subtotalMinor+input.vatMinor);
  return {
    version:2,phase:committed?"paid":validDraft?"cart":"idle",
    transaction_kind:(committed?.direction??input.direction)==="buy"?"recycling_buy":"recycling_sell",
    store_name:input.storeName,store_logo_url:null,branch_name:input.branchName,device_id:null,device_code:input.deviceCode,device_name:input.deviceCode,
    order_no:committed?.receiptNo??null,items:validDraft?input.lines:[],
    subtotal_amount:validDraft?input.subtotalMinor/100:0,discount_amount:0,tax_amount:validDraft?input.vatMinor/100:0,
    total_amount:committed?committed.totalMinor/100:validDraft?(input.subtotalMinor+input.vatMinor)/100:0,
    cash_received:null,change_amount:null,payment_method:null,payment_qr_url:null,media_urls:[],last_activity_at:stamp,updated_at:stamp
  };
}
