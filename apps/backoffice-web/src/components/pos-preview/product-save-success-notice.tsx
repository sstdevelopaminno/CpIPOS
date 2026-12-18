"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";

type Props = {
  message: string;
  clearMessage: (message: string) => void;
};

// A successful save is feedback, not another modal. It must not block
// the stock table or be clipped by an overflow/sticky table cell.
export function ProductSaveSuccessNotice({ message, clearMessage }: Props) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => clearMessage(""), 3000);
    return () => window.clearTimeout(timer);
  }, [message, clearMessage]);

  if (!message || typeof document === "undefined") return null;
  return createPortal(
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 top-4 z-[180] mx-auto w-fit max-w-[calc(100%_-_2rem)] rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-semibold text-emerald-800 shadow-lg">
      {message}
    </div>,
    document.body
  );
}
