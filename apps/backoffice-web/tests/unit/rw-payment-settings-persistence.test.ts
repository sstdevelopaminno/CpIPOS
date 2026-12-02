import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const source=readFileSync(new URL("../../src/components/pos-preview/pos-settings-workspace.tsx",import.meta.url),"utf8");
const panel=source.slice(source.indexOf("function PaymentPanel({"),source.indexOf("\nfunction ",source.indexOf("function PaymentPanel({")+10));
describe("CUSTOM RW payment settings persistence",()=>{
 it("enables strict persistence only after authenticated CUSTOM RW policy",()=>{
  expect(source).toContain("setRwPaymentPersistence(body.data.is_custom === true && body.data.retail_wholesale === true)");
  expect(source).toContain("strictRwPersistence={rwPaymentPersistence}");
  expect(panel).toContain("strictRwPersistence = false");
 });
 it("does not use local preview accounts for RW or acknowledge failed mutations",()=>{
  expect(panel).toContain("if (!strictRwPersistence) writePreviewPaymentAccounts");
  expect(panel).toContain("if (strictRwPersistence) return;\n    const storedAccounts");
  expect(panel).toContain("if (strictRwPersistence && revision !== accountMutationRevision.current) return;");
  expect(panel).toContain("if (strictRwPersistence && !data?.account?.id) throw");
  expect(panel).toContain("if (strictRwPersistence && result?.deleted !== true) throw");
  expect(panel).toContain("else if (isTimeout || isRecoverablePaymentAccountError(message))");
  expect(panel).toContain("setRwUncertain(true)");
  expect(panel).toContain("setRwUncertain(false)");
  expect(panel).toContain("rwMutationLock.current || rwUncertain || isLoadingAccounts");
  expect(panel).toContain("signalPaymentSettingsUpdated()");
 });
});
