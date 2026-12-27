"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { huaCategoryOrderKey, useHuaCategoryOrder } from "@/components/pos/hua-category-order";
import { usePos118MenuOrderSync } from "@/components/pos/pos118-menu-order-sync";
import { HuaCategoryOrderPanel } from "@/components/pos/hua-category-order-panel";

type CategoryItem = {
  id: string;
  label: string;
};

type Props = {
  items: CategoryItem[];
  salesScope?: { tenantId: string | null; branchId: string | null };
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel?: string;
  trailingActionLabel?: string;
  onTrailingAction?: () => void;
  protectMenuActions?: boolean;
  canManageMenu?: boolean;
  pos118SyncBranch?: string | null;
};

export function PosCategoryNav({
  items,
  salesScope,
  activeId,
  onSelect,
  ariaLabel = "Product categories",
  trailingActionLabel,
  onTrailingAction,
  protectMenuActions = false,
  canManageMenu = true,
  pos118SyncBranch = null
}: Props) {
  // The rendered sales snapshot owns this scope, never browser-global storage.
  const scope = trailingActionLabel && onTrailingAction ? salesScope : undefined;
  const scopeValue = huaCategoryOrderKey(scope?.tenantId ?? null, scope?.branchId ?? null);
  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const order = useHuaCategoryOrder(scope?.tenantId ?? null, scope?.branchId ?? null, ids, protectMenuActions);
  usePos118MenuOrderSync(scope, order.ready, ids, pos118SyncBranch);
  const orderedItems = order.enabled
    ? order.categories.flatMap((id) => { const item = items.find((entry) => entry.id === id); return item ? [item] : []; })
    : items;
  const [openScope, setOpenScope] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const locked = protectMenuActions && !canManageMenu;
  const open = !locked && order.enabled && openScope !== null && openScope === scopeValue;
  const lang = trailingActionLabel === "Manage Menu" ? "en" : "th";
  const title = lang === "en" ? "Category order" : "เรียงหมวดหมู่";
  const permissionHint = lang === "en" ? "Owner or manager only" : "เฉพาะเจ้าของร้านหรือผู้จัดการ";
  const actionStyle = (kind: "category" | "menu"): React.CSSProperties | undefined => !protectMenuActions ? undefined : {
    background: locked ? "#e2e8f0" : kind === "category" ? "linear-gradient(135deg, #0369a1, #1d4ed8)" : "linear-gradient(135deg, #6d28d9, #9333ea)",
    borderColor: locked ? "#cbd5e1" : kind === "category" ? "#1d4ed8" : "#7e22ce",
    color: locked ? "#475569" : "#fff", fontWeight: 700, opacity: 1
  };
  useEffect(() => { if (locked) setOpenScope(null); }, [locked]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [open]);

  function handleWheel(event: React.WheelEvent<HTMLElement>) {
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.currentTarget.scrollLeft += event.deltaY;
  }

  return (
    <div className="posui-category-row">
      <nav
        className="posui-category-nav"
        aria-label={ariaLabel}
        onWheel={handleWheel}
      >
        {orderedItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className={`posui-chip posui-chip--category ${activeId === item.id ? "is-active" : ""}`}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {order.enabled ? (
        <button type="button" className="posui-chip posui-chip--manage"
          style={actionStyle("category")} disabled={locked || !order.ready || ids.length < 2}
          title={protectMenuActions ? permissionHint : undefined}
          onClick={() => { if (!locked) setOpenScope(scopeValue); }}>
          {locked ? "🔒 " : ""}{title}
        </button>
      ) : null}
      {trailingActionLabel ? (
        <button type="button" className="posui-chip posui-chip--manage"
          style={actionStyle("menu")} disabled={locked} title={protectMenuActions ? permissionHint : undefined}
          onClick={() => { if (!locked) onTrailingAction?.(); }}>
          {locked ? "🔒 " : ""}{trailingActionLabel}
        </button>
      ) : null}
      {open ? (
        <dialog ref={dialogRef} className="posui-menu-manager" aria-label={title}
          style={{ margin: "auto", maxWidth: "min(94vw, 560px)", maxHeight: "85dvh", overflowY: "auto" }}
          onCancel={() => setOpenScope(null)}
          onClose={() => setOpenScope(null)}>
          <header className="posui-menu-manager__header">
            <strong>{title}</strong>
            <button autoFocus type="button" className="posui-btn" onClick={() => setOpenScope(null)}>
              {lang === "en" ? "Close" : "ปิด"}
            </button>
          </header>
          <HuaCategoryOrderPanel categories={order.categories} ready={order.ready}
            storageError={order.storageError} onMove={(category, direction) => { if (!locked) order.move(category, direction); }} onReset={() => { if (!locked) order.reset(); }} lang={lang} />
        </dialog>
      ) : null}
    </div>
  );
}
