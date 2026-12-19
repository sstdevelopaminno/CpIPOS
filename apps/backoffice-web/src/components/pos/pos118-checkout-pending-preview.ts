// Presentation only. This module never submits orders, prices items, or takes payments.
type PendingPreviewItem = { product_id: string; name: string; quantity: number };

export type CheckoutCreatingPreview<T extends PendingPreviewItem> =
  | { provisional: true; items: PendingPreviewItem[] }
  | { provisional?: false; items: T[]; total_amount: number };

export function buildPos118ProvisionalCheckoutPreview(args: {
  enabled: boolean;
  online: boolean;
  quickMode: string;
  orderType: string;
  hasBlockingOverlay: boolean;
  items: readonly PendingPreviewItem[];
}): { provisional: true; items: PendingPreviewItem[] } | null {
  const ordinaryRestaurantMode =
    (args.quickMode === "home" && args.orderType === "takeaway") ||
    (args.quickMode === "dine_in" && args.orderType === "dine_in");
  if (!args.enabled || !args.online || !ordinaryRestaurantMode || args.hasBlockingOverlay || !args.items.length) return null;
  // Copy only the information that can be shown while the existing checkout
  // request runs. No unverified unit prices, totals, tax, or payment actions.
  return {
    provisional: true,
    items: args.items.map(({ product_id, name, quantity }) => ({ product_id, name, quantity }))
  };
}
