import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "CpiPOS Mobile Counter",
  description: "เคาน์เตอร์ขายสินค้าบนมือถือ",
  manifest: "/mobile-counter/app-manifest",
  appleWebApp: {
    capable: true,
    title: "CpiPOS Mobile",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  themeColor: "#102b49",
};

export default function MobileCounterLayout({ children }: { children: ReactNode }) {
  return children;
}
