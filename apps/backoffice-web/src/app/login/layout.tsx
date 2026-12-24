import type { ReactNode } from "react";
import { Pos118LoginOrientation } from "@/components/pos-preview/pos118-login-orientation";

export default function LoginLayout({ children }: { children: ReactNode }) {
  return <><Pos118LoginOrientation />{children}</>;
}
