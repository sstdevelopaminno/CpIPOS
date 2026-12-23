import "server-only";

import QRCode from "qrcode";
import type { AuthContext } from "@/lib/auth-context";
import type { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getTenantPosCurrencyCode } from "@/lib/server/custom-pos-currency";
import { isPos118PrintScope, POS118_DEVICE_ID, POS118_UUID } from "./pos118-checkout-print-status";
import type { canonicalPos118Notice } from "./pos118-verified-payment-notice";

type Session = Awaited<ReturnType<typeof requirePosSession>>["session"];
type Snapshot = ReturnType<typeof canonicalPos118Notice>;
type Account = {
  id: string; tenant_id: string; branch_id: string; account_name: string;
  promptpay_phone: string | null; promptpay_payload: string | null; qr_mode: string;
  applies_to_all_branches: boolean; is_active: boolean; updated_at: string;
};

function reject(): never { throw new Error("pos118_notice_payment_account_unverified"); }

// Local QR encoding only; no account or order information leaves the server.
// Thai QR Payment Standard (BOT), Merchant-Presented PromptPay ID (tag 29).
// Limit this pilot to a configured domestic mobile proxy, THB and exact satang.
function tlv(tag:string,value:string) {
  if(!/^\d{2}$/.test(tag)||!value.length||value.length>99||!/^[\x20-\x7e]+$/.test(value)) reject();
  return tag+String(value.length).padStart(2,"0")+value;
}

export function pos118NoticeCrc(value:string) {
  let crc=0xffff;
  for(const char of value){
    crc^=char.charCodeAt(0)<<8;
    for(let bit=0;bit<8;bit++) crc=((crc&0x8000)?(crc<<1)^0x1021:crc<<1)&0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4,"0");
}

export function buildPos118NoticePromptPayPayload(phone:string,amount:number) {
  if(!/^0[689]\d{8}$/.test(phone)||!Number.isFinite(amount)||amount<=0) reject();
  const satang=Math.round(amount*100);
  if(!Number.isSafeInteger(satang)||Math.abs(amount*100-satang)>0.0001||satang>999999999999) reject();
  const amountText=`${Math.floor(satang/100)}.${String(satang%100).padStart(2,"0")}`;
  const proxy=tlv("00","A000000677010111")+tlv("01","0066"+phone.slice(1));
  const body=tlv("00","01")+tlv("01","12")+tlv("29",proxy)+tlv("53","764")+
    tlv("54",amountText)+tlv("58","TH")+"6304";
  return body+pos118NoticeCrc(body);
}

export function verifiedPos118NoticeAccount(rows:readonly Account[],session:Session) {
  if(rows.length!==1) reject();
  const a=rows[0];
  if(!a||!POS118_UUID.test(a.id)||a.tenant_id!==session.tenant_id||a.branch_id!==session.branch_id||
    a.is_active!==true||a.applies_to_all_branches!==false||a.qr_mode!=="promptpay_link"||
    !Number.isFinite(Date.parse(a.updated_at))||typeof a.promptpay_phone!=="string"||
    !/^[0-9 -]+$/.test(a.promptpay_phone)||typeof a.account_name!=="string"||
    !a.account_name.trim()||a.account_name.length>180||/[\u0000-\u001f\u007f]/.test(a.account_name)) reject();
  const phone=a.promptpay_phone.replace(/[ -]/g,"");
  // Do not fetch or embed the saved external URL; it only corroborates the
  // configured proxy. A mismatched URL, bank ID or other provider is refused.
  if(!/^0[689]\d{8}$/.test(phone)||a.promptpay_payload!=="https://promptpay.io/"+phone) reject();
  return {id:a.id,version:a.updated_at,phone,label:a.account_name.trim()};
}

/**
 * Source-only QR admission for a future trusted server caller. Never accept
 * client totals, account IDs, QR images, URLs or labels. No payment or print
 * mutation; before enqueue the transaction must revalidate the order and the
 * same account version under lock. Bank-app scan UAT is still mandatory.
 */
export async function loadPos118VerifiedNoticeQr(auth:AuthContext,session:Session,snapshot:Snapshot) {
  if(!isPos118PrintScope(session)||session.device_id!==POS118_DEVICE_ID||session.status!=="active"||
    !session.shift_id||!["owner","manager","staff"].includes(session.role)||
    auth.tenantId!==session.tenant_id||auth.branchId!==session.branch_id||auth.userId!==session.user_id||
    auth.branchRole!==session.role||!POS118_UUID.test(snapshot.order.id)) reject();
  if(await getTenantPosCurrencyCode(session.tenant_id)!=="THB") reject();
  const db=getSupabaseServiceClient();
  const {data,error}=await db.from("tenant_payment_accounts")
    .select("id,tenant_id,branch_id,account_name,promptpay_phone,promptpay_payload,qr_mode,applies_to_all_branches,is_active,updated_at")
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("is_active",true)
    .limit(2).returns<Account[]>();
  if(error||!data) reject();
  const account=verifiedPos118NoticeAccount(data,session);
  const payload=buildPos118NoticePromptPayPayload(account.phone,snapshot.order.total_amount);
  const qrDataUri=await QRCode.toDataURL(payload,{errorCorrectionLevel:"M",margin:4,width:480});
  return {accountId:account.id,accountVersion:account.version,accountLabel:account.label,
    promptPayLabel:"พร้อมเพย์",qrDataUri,orderId:snapshot.order.id,orderVersion:snapshot.orderVersion};
}
