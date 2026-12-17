import { notFound } from "next/navigation";
import { PrinterConnectionManagerSessionSetup } from "@/components/backoffice/printer-connection-manager-session-setup";
import { getPilotPrinterSettingsAuthContext } from "@/lib/server/android-print-setup-pilot";
import { getCurrentLanguage } from "@/lib/i18n";

export default async function AndroidPrinterSessionSetupPage() {
  try { await getPilotPrinterSettingsAuthContext(); } catch { notFound(); }
  const lang = await getCurrentLanguage();
  return <PrinterConnectionManagerSessionSetup lang={lang} />;
}
