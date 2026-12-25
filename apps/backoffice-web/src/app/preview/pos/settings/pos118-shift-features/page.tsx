import { redirect } from "next/navigation";
import { requirePosSession,requirePermission } from "@/lib/pos-session-guard";
import { isPos118FeatureSession } from "@/lib/server/pos118-shift-features";
import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { Pos118ShiftFeaturesPanel } from "@/components/pos-preview/pos118-shift-features-panel";
export default async function Page({searchParams}:{searchParams:Promise<{shift_id?:string}>}){
  const scope=await requirePosSession();
  if(!isPos118FeatureSession(scope.session))redirect("/preview/pos");
  requirePermission(scope,"shift:join");
  await assertPosMenuPageAllowed(scope.session.tenant_id,"/preview/pos/settings");
  const query=await searchParams;
  return <Pos118ShiftFeaturesPanel historicalShiftId={query.shift_id??null}/>;
}
