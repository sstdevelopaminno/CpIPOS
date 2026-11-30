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
  `}</style>
  <div className="cdv2-oriented-surface">{children}</div>
 </div>;
}
