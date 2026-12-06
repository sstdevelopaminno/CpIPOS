type RpcArgs={p_tenant_id:string;p_branch_id:string;p_order_id:string;p_actor:string;p_request_group_id:string;p_cash_due:number;p_cash_received:number};
type RpcResult={data:unknown;error:{message:string}|null};
type Input={tenantId:string;branchId:string;actorId:string;orderId:string;requestKey?:string;amount:unknown;received:unknown;invoke:(args:RpcArgs)=>Promise<RpcResult>};
const invalid={diagnostic:"invalid_input",ok:false as const,code:"optical_tender_invalid",status:422,message:"Cash payment requires a persistent request key and whole LAK amounts."};
const uncertain={diagnostic:"unverified_rpc_result",ok:false as const,code:"optical_tender_reconciliation_required",status:409,message:"Payment outcome not verified. Check the original bill and money received. Do not collect twice."};
/** Never fall back to another writer, including on RPC timeout or malformed response. */
export async function executeOpticalCashTenderCandidate(input:Input){
 const {tenantId,branchId,actorId,orderId,requestKey,amount,received,invoke}=input;
 if(!tenantId||!branchId||!actorId||!orderId||!requestKey||requestKey.length<8||requestKey.length>180||
 typeof amount!=="number"||!Number.isSafeInteger(amount)||amount<=0||typeof received!=="number"||
 !Number.isSafeInteger(received)||received<amount||received>999999999999)return invalid;
 try{
  const result=await invoke({p_tenant_id:tenantId,p_branch_id:branchId,p_order_id:orderId,p_actor:actorId,p_request_group_id:requestKey,p_cash_due:amount,p_cash_received:received});
  if(result.error)return {...uncertain,diagnostic:"rpc_error:"+result.error.message.slice(0,500)};
  if(!Array.isArray(result.data)||result.data.length!==1)return uncertain;
  const row=result.data[0];
  if(!row||row.payment_group_id!==requestKey||row.order_status!=="completed"||typeof row.duplicate_request!=="boolean"||
   Number(row.total_paid)!==amount||Number(row.cash_received)!==received||Number(row.change_amount)!==received-amount)return uncertain;
  return {ok:true as const,data:{payment_group_id:requestKey,total_paid:amount,status:"completed",duplicate_request:row.duplicate_request as boolean},received,change:received-amount};
 }catch(error){return {...uncertain,diagnostic:error instanceof Error?"rpc_exception:"+error.message.slice(0,500):"rpc_exception"};}
}
