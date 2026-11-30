"use client";
import type {ReactNode} from "react";
import type {CustomerDisplayOrientation} from "@/lib/customer-display-orientation";

/** Rotate only the customer renderer if the requested logical orientation
 * differs from its actual viewport; never rotate the cashier or OS desktop. */
export function CustomerDisplayOrientationFrame({orientation,children}:{orientation:CustomerDisplayOrientation;children:ReactNode}){
 return <div className="cdv2-orientation-frame" data-cdv2-orientation={orientation}>
  <style>{`
    .cdv2-orientation-frame {position:relative;width:100%;height:100%;min-height:0;overflow:hidden;background:#fff}
    .cdv2-orientation-frame .cdv2-oriented-surface {position:absolute;inset:0;overflow:hidden;container-type:size}
    .cdv2-orientation-frame .cdv2-oriented-surface .cdv2-screen {width:100%!important;height:100%!important;min-height:0!important}
    @media (orientation:landscape) {
      .cdv2-orientation-frame:is([data-cdv2-orientation="portrait"],[data-cdv2-orientation="portrait-left"]) .cdv2-oriented-surface {inset:auto;top:50%;left:50%;width:100dvh;height:100vw;transform:translate(-50%,-50%) rotate(90deg)}
      .cdv2-orientation-frame[data-cdv2-orientation="portrait-left"] .cdv2-oriented-surface {transform:translate(-50%,-50%) rotate(-90deg)}
    }
    @media (orientation:portrait) {
      .cdv2-orientation-frame[data-cdv2-orientation="landscape"] .cdv2-oriented-surface {inset:auto;top:50%;left:50%;width:100dvh;height:100vw;transform:translate(-50%,-50%) rotate(90deg)}
    }
    .cdv2-orientation-frame:is([data-cdv2-orientation="portrait"],[data-cdv2-orientation="portrait-left"]) .cdv2-oriented-surface .cdv2-layout {grid-template-columns:minmax(0,1fr)!important;grid-template-rows:minmax(0,64%) minmax(0,36%)!important}
    .cdv2-orientation-frame:is([data-cdv2-orientation="portrait"],[data-cdv2-orientation="portrait-left"]) .cdv2-oriented-surface .cdv2-transaction {border-right:0!important;border-bottom:1px solid #dbe3ec!important}
    .cdv2-orientation-frame:is([data-cdv2-orientation="portrait"],[data-cdv2-orientation="portrait-left"]) .cdv2-oriented-surface .cdv2-media {padding:12px!important}
    .cdv2-orientation-frame[data-cdv2-orientation="landscape"] .cdv2-oriented-surface .cdv2-layout {grid-template-columns:minmax(0,1.55fr) minmax(140px,.75fr)!important;grid-template-rows:minmax(0,1fr)!important}
    .cdv2-orientation-frame[data-cdv2-orientation="landscape"] .cdv2-oriented-surface .cdv2-transaction {border-right:1px solid #dbe3ec!important;border-bottom:0!important}
    .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-row {grid-template-columns:minmax(0,1fr) minmax(42px,.3fr) minmax(64px,.45fr) minmax(72px,.55fr)}
    .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-row > :nth-child(3) {display:block}
    .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-total {font-size:clamp(24px,5cqw,62px)}
    .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-qr-img,
    .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-qr-placeholder {width:min(52cqw,22cqh,260px)!important;max-height:22cqh!important}
    @container (max-width:620px) {
      .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-row {grid-template-columns:minmax(0,1fr) 48px 78px}
      .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-row > :nth-child(3) {display:none}
      .cdv2-orientation-frame:not([data-cdv2-orientation="auto"]) .cdv2-oriented-surface .cdv2-item-name {font-size:14px}
    }
  `}</style>
  <div className="cdv2-oriented-surface">{children}</div>
 </div>;
}
