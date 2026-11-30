import { PosCustomerDisplayV2AutoReview } from "@/components/pos/pos-customer-display-v2-auto-review";
import { parseCustomerDisplayOrientation } from "@/lib/customer-display-orientation";

export default async function CustomerDisplayV2PublicVisualReviewPage({searchParams}:{searchParams:Promise<{orientation?:string;phase?:string;lang?:string}>}) {
  const params=await searchParams;
  const phase=params.phase;
  if(phase==="idle"||phase==="cart"||phase==="cash"||phase==="qr"||phase==="paid"){
    return <PosCustomerDisplayV2AutoReview lang={params.lang==="en"?"en":"th"} orientation={parseCustomerDisplayOrientation(params.orientation)} previewPhase={phase}/>;
  }
  return <PosCustomerDisplayV2AutoReview lang="th" />;
}
