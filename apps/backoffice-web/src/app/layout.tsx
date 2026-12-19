import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AndroidPosMandatoryUpdate } from "@/components/android-pos/android-pos-mandatory-update";
import { BrowserPrintAgentPosHost } from "@/components/printing/browser-print-agent-pos-host";
import { PosMaintenanceNotice } from "@/components/pos/pos-maintenance-notice";
import { StockBundleInlineController } from "@/components/pos-preview/stock-bundle-inline-controller";
import { StockBundlePickerPagination } from "@/components/pos-preview/stock-bundle-picker-pagination";
import { PwaBootstrap } from "@/components/pwa/pwa-bootstrap";
import { ThaiMojibakeRecovery } from "@/components/system/thai-mojibake-recovery";
import "./globals.css";
import "./legacy-webview-colors.css";
import "./pos-buffet-ui-polish.css";
import "./fg0003-qr-review-feedback.css";
import "./pos-webview-touch-recovery.css";
import "./hua-sales-floor.css";

export const metadata: Metadata = {
  title: "CpIPOS",
  description: "Multi-tenant POS back office and IT admin",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      {
        url: "/icons/cpipos-browser-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
    shortcut: "/icons/cpipos-browser-icon.png",
    apple: "/icons/cpipos-browser-icon.png",
  },
  appleWebApp: {
    capable: true,
    title: "CpIPOS",
    statusBarStyle: "default",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="th" className="m-0 h-full w-full p-0">
      <body className="m-0 h-full w-full overflow-hidden p-0">
        <ThaiMojibakeRecovery />
        {children}
        <StockBundleInlineController />
        <StockBundlePickerPagination />
        <PosMaintenanceNotice />
        <AndroidPosMandatoryUpdate />
        <PwaBootstrap loadedCommit={process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? null} />
        <BrowserPrintAgentPosHost />
      </body>
    </html>
  );
}
