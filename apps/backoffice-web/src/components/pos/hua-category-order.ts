"use client";

import { useEffect, useMemo, useState } from "react";
import { isHuaTableBranch } from "@/components/tables/floor-table-label";

const HUA_TENANT_ID = "81c69db0-930a-4312-9319-80fcf61b4449";

export function huaCategoryOrderKey(tenantId: string | null, branchId: string | null) {
  return tenantId === HUA_TENANT_ID && isHuaTableBranch(branchId)
    ? `pos_hua_category_order_v1:${tenantId}:${branchId}`
    : null;
}

export function orderedCategories(categories: readonly string[], saved: readonly string[]) {
  const available = new Set(categories);
  return [...new Set([...saved.filter((category) => available.has(category)), ...categories])];
}

export function moveCategory(categories: readonly string[], category: string, direction: -1 | 1) {
  const index = categories.indexOf(category);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= categories.length) return [...categories];
  const next = [...categories];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function useHuaCategoryOrder(tenantId: string | null, branchId: string | null, categories: string[], syncAcrossTabs = false) {
  const key = huaCategoryOrderKey(tenantId, branchId);
  const [saved, setSaved] = useState<{ key: string; order: string[] } | null>(null);
  const [errorScope, setErrorScope] = useState<string | null>(null);

  useEffect(() => {
    if (!key) return;
    const refresh = () => {
      try {
        const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
        const order = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
        setSaved({ key, order });
        setErrorScope(null);
      } catch {
        setSaved({ key, order: [] });
        setErrorScope(key);
      }
    };
    refresh();
    if (!syncAcrossTabs) return;
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === window.localStorage && (event.key === key || event.key === null)) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
    };
  }, [key, syncAcrossTabs]);

  const visible = useMemo(() => key ? orderedCategories(categories, saved?.key === key ? saved.order : []) : categories, [categories, key, saved]);

  function persist(order: string[]) {
    if (!key || saved?.key !== key) return;
    try {
      if (order.length) window.localStorage.setItem(key, JSON.stringify(order));
      else window.localStorage.removeItem(key);
      setSaved({ key, order });
      setErrorScope(null);
    } catch {
      setErrorScope(key);
    }
  }

  return {
    enabled: key !== null,
    ready: key !== null && saved?.key === key,
    categories: visible,
    storageError: key !== null && errorScope === key,
    move: (category: string, direction: -1 | 1) => persist(moveCategory(visible, category, direction)),
    reset: () => persist([])
  };
}
