/** Presentation-only eligibility, in addition to the existing exact POS-118 native bridge scope. */
export function canPreviewPos118FoodReview(args: {
  enabled: boolean;
  online: boolean;
  shiftOpen: boolean;
  busy: boolean;
  hasBlockingOverlay: boolean;
  quickMode: string;
  orderType: string;
  tableActive: boolean;
  itemCount: number;
}): boolean {
  if (!args.enabled || !args.online || !args.shiftOpen || args.busy || args.hasBlockingOverlay || args.itemCount < 1) return false;
  return (args.quickMode === "home" && args.orderType === "takeaway") ||
    (args.quickMode === "dine_in" && args.orderType === "dine_in" && args.tableActive);
}
