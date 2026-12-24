"use client";

import { useEffect } from "react";
import { readPos118LoginOrientation } from "@/lib/pos/pos118-login-orientation";
import type { PosOrientation } from "@/lib/hua-pos-orientation";

/** Carry the last verified station's display preference through login.
 * The native bridge owns physical orientation; never rotate DOM or bypass login.
 */
export function Pos118LoginOrientation() {
  useEffect(() => {
    try {
      const mode = readPos118LoginOrientation(window.localStorage);
      if (!mode) return;
      const bridge = (window as Window & { CpiposOrientation?: { requestOrientation: (mode: PosOrientation) => void } }).CpiposOrientation;
      if (typeof bridge?.requestOrientation === "function") bridge.requestOrientation(mode);
    } catch { /* A denied or missing bridge must not block authentication. */ }
  }, []);
  return null;
}
