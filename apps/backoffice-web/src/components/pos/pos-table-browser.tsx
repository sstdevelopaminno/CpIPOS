"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { getFloorTableLabel, isHuaTableBranch } from "@/components/tables/floor-table-label";
import type { FloorViewport } from "@/components/tables/floor-view-fit";
import { FloorPlanCanvas } from "@/components/tables/floor-plan-canvas";
import { FloorPlanToolbar } from "@/components/tables/floor-plan-toolbar";
import { getTableStatusLabel } from "@/components/tables/table-i18n";
import { TableZoneTabs } from "@/components/tables/table-zone-tabs";
import type { DiningTableItem, FloorPlanObjectItem, TableZoneItem } from "@/components/tables/types";
import { formatBuffetTableSessionLabel } from "@/lib/buffet-table-session";
import { tableStatusColorMap, tableStatuses } from "@/lib/table-management";
import { isPos118TableBranch } from "@/lib/pos/pos118-zone-table-number";

type Lang = "th" | "en";
type TableViewMode = "list" | "floor";

type PosTableBrowserText = {
  tableSelectTitle: string;
  requestTimeout: string;
  tableLoading: string;
  tableEmpty: string;
  retryLoad: string;
  tableListMode: string;
  tableListModeSub: string;
  tableFloorMode: string;
  tableFloorModeSub: string;
  tableActionSelect: string;
  tableActionOpenBill: string;
};

type Props = {
  lang: Lang;
  text: PosTableBrowserText;
  tableLoadError: string | null;
  tableLoading: boolean;
  visibleTables: DiningTableItem[];
  visibleFloorObjects: FloorPlanObjectItem[];
  tableViewMode: TableViewMode;
  setTableViewMode: (value: TableViewMode) => void;
  tableZones: TableZoneItem[];
  tableZoneFilter: string;
  setTableZoneFilter: (value: string) => void;
  selectedTableId: string | null;
  isBusy: boolean;
  tableSwitching: boolean;
  tableZoom: number;
  setTableZoom: (updater: (current: number) => number) => void;
  tablePan: { x: number; y: number };
  setTablePan: (value: { x: number; y: number }) => void;
  hideControls?: boolean;
  onRetryLoad: () => void;
  onTablePrefetch: (table: DiningTableItem) => void;
  onSelectTable: (table: DiningTableItem) => void;
};

function PosTableBrowserInner({
  lang,
  text,
  tableLoadError,
  tableLoading,
  visibleTables,
  visibleFloorObjects,
  tableViewMode,
  setTableViewMode,
  tableZones,
  tableZoneFilter,
  setTableZoneFilter,
  selectedTableId,
  isBusy,
  tableSwitching,
  tableZoom,
  setTableZoom,
  tablePan,
  setTablePan,
  hideControls = false,
  onRetryLoad,
  onTablePrefetch,
  onSelectTable
}: Props) {
  const huaSales = [...visibleTables, ...visibleFloorObjects, ...tableZones].some((item) => isHuaTableBranch(item.branch_id));
  // The accent is presentation-only and fails closed for missing or mixed branch data.
  const pos118StatusContrast = visibleTables.length > 0 && visibleTables.every((table) => isPos118TableBranch(table.branch_id));
  const [fitRequest, setFitRequest] = useState(0);
  const fitViewport = useCallback((viewport: FloorViewport) => {
    setTableZoom(() => viewport.zoom);
    setTablePan(viewport.pan);
  }, [setTableZoom, setTablePan]);
  const warmedTableIdsRef = useRef<Set<string>>(new Set());
  const prefetchRef = useRef(onTablePrefetch);
  const selectRef = useRef(onSelectTable);

  useEffect(() => {
    prefetchRef.current = onTablePrefetch;
    selectRef.current = onSelectTable;
  }, [onSelectTable, onTablePrefetch]);

  // FloorPlanCanvas memoizes each table node by table geometry/status. A
  // changing onSelect closure would otherwise be kept from a previous mode,
  // table session, or busy state, making taps appear frozen. Stable dispatchers
  // always call the current handler without re-rendering every node on each
  // POS state update.
  const selectCurrentTable = useCallback((table: DiningTableItem) => {
    selectRef.current(table);
  }, []);
  const prefetchCurrentTable = useCallback((table: DiningTableItem) => {
    warmedTableIdsRef.current.add(table.id);
    prefetchRef.current(table);
  }, []);

  const tableEmptyMessage = tableLoadError?.includes("Request timeout") ? text.requestTimeout : tableLoadError;
  const showTableLoading = tableLoading && visibleTables.length === 0;
  const showTableLoadError = !showTableLoading && Boolean(tableEmptyMessage);

  useEffect(() => {
    if (tableLoading || isBusy || tableSwitching || visibleTables.length === 0) return;

    // Touch devices often go from pointer-down to click too quickly for hover-prefetch to
    // finish. Warm only a small, prioritised set to avoid turning the table screen into a
    // database fan-out while making the most likely occupied tables open from memory.
    const candidates = visibleTables
      .filter((table) => Boolean(table.active_session_id) || table.status === "occupied" || table.status === "ordering" || table.status === "pending_payment")
      .sort((left, right) => {
        if (left.id === selectedTableId) return -1;
        if (right.id === selectedTableId) return 1;
        const leftQr = left.qr_activity?.latest_event_id ? 1 : 0;
        const rightQr = right.qr_activity?.latest_event_id ? 1 : 0;
        return rightQr - leftQr;
      })
      .filter((table) => !warmedTableIdsRef.current.has(table.id))
      .slice(0, 4);

    const timers = candidates.map((table, index) =>
      window.setTimeout(() => {
        if (warmedTableIdsRef.current.has(table.id)) return;
        warmedTableIdsRef.current.add(table.id);
        prefetchRef.current(table);
      }, 120 + index * 180)
    );

    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [isBusy, selectedTableId, tableLoading, tableSwitching, visibleTables]);

  const prefetchNow = prefetchCurrentTable;

  const renderTableEmptyState = () => (
    <div className={`posui-table-empty-state ${showTableLoadError ? "is-error" : ""}`} role="listitem" aria-live="polite">
      <p>{showTableLoading ? text.tableLoading : showTableLoadError ? tableEmptyMessage : text.tableEmpty}</p>
      {!showTableLoading ? (
        <button type="button" className="posui-btn posui-btn--ghost" onClick={onRetryLoad}>
          {text.retryLoad}
        </button>
      ) : null}
    </div>
  );

  return (
    <section className={`posui-table-browser${huaSales ? " is-hua-sales" : ""}${huaSales && tableViewMode === "floor" ? " is-hua-floor" : ""}${pos118StatusContrast ? " is-pos118-status-contrast" : ""}`} aria-label={text.tableSelectTitle}>
      {pos118StatusContrast ? (
        <div className="pos118-table-status-legend" aria-label={lang === "th" ? "สีสถานะโต๊ะ" : "Table status colors"}>
          {tableStatuses.map((status) => (
            <span key={status} className={`status-${status}`}>{getTableStatusLabel(lang, status)}</span>
          ))}
        </div>
      ) : null}
      {tableViewMode === "list" ? (
        <>
          {!hideControls ? (
            <div className="posui-table-browser__controls-card">
              <div className="posui-table-browser__controls-row">
                <div className="posui-table-browser__view-switch" role="tablist" aria-label={text.tableSelectTitle}>
                  <button
                    type="button"
                    role="tab"
                    className={`posui-chip posui-chip--dine-view ${lang === "th" ? "is-th" : ""} is-active`}
                    onClick={() => setTableViewMode("list")}
                  >
                    <span>{text.tableListMode}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={`posui-chip posui-chip--dine-view ${lang === "th" ? "is-th" : ""}`}
                    onClick={() => setTableViewMode("floor")}
                  >
                    <span>{text.tableFloorMode}</span>
                  </button>
                </div>
                <div className="posui-table-browser__zones-inline">
                  <TableZoneTabs zones={tableZones} activeZoneId={tableZoneFilter} onChange={setTableZoneFilter} lang={lang} />
                </div>
              </div>
            </div>
          ) : null}
          <div className="posui-table-strip" role="list">
            {visibleTables.length === 0 ? (
              renderTableEmptyState()
            ) : (
              visibleTables.map((table) => {
                const color = tableStatusColorMap[table.status] ?? "#94a3b8";
                const hasBill = Boolean(table.active_session_id);
                const buffetSummary = table.buffet_summary;
                const buffetLabel = buffetSummary?.enabled ? formatBuffetTableSessionLabel(buffetSummary, lang) : null;
                const qrActivity = table.qr_activity;
                const hasQrActivity = Boolean(qrActivity?.latest_event_id);
                const qrPendingItems = Math.max(0, Number(qrActivity?.pending_item_count ?? 0));
                const qrStatusLabel = qrActivity?.latest_event_type === "request_checkout"
                  ? lang === "th" ? "ขอชำระ" : "Checkout"
                  : qrActivity?.latest_event_type === "call_staff"
                    ? lang === "th" ? "เรียกพนักงาน" : "Call"
                    : qrPendingItems > 0
                      ? `${qrPendingItems} ${lang === "th" ? "รายการ" : "items"}`
                      : null;
                const selectable = table.status !== "disabled" && table.status !== "reserved";
                return (
                  <button
                    key={table.id}
                    type="button"
                    role="listitem"
                    className={`posui-table-chip ${selectedTableId === table.id ? "is-selected" : ""}${pos118StatusContrast ? ` status-${table.status}` : ""}`}
                    style={pos118StatusContrast ? undefined : { borderColor: color }}
                    disabled={isBusy || tableSwitching || !selectable}
                    onPointerEnter={() => prefetchNow(table)}
                    onPointerDown={() => prefetchNow(table)}
                    onFocus={() => prefetchNow(table)}
                    onClick={() => onSelectTable(table)}
                  >
                    {hasQrActivity ? (
                      <span className="posui-table-chip__qr-dot" aria-label={lang === "th" ? "มีรายการล่าสุดจาก QR" : "New QR activity"} />
                    ) : null}
                    <strong>{getFloorTableLabel(table, lang).primary}</strong>
                    <span>{getTableStatusLabel(lang, table.status)}</span>
                    {buffetLabel ? <em className="posui-table-chip__qr-badge">{buffetLabel}</em> : null}
                    {qrStatusLabel ? <em className="posui-table-chip__qr-badge">{qrStatusLabel}</em> : null}
                    <small>{hasBill ? text.tableActionSelect : text.tableActionOpenBill}</small>
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          {!hideControls ? (
            <div className="posui-table-browser__controls-card">
              <div className="posui-table-browser__controls-row">
                <div className="posui-table-browser__view-switch" role="tablist" aria-label={text.tableSelectTitle}>
                  <button
                    type="button"
                    role="tab"
                    className={`posui-chip posui-chip--dine-view ${lang === "th" ? "is-th" : ""}`}
                    onClick={() => setTableViewMode("list")}
                  >
                    <span>{text.tableListMode}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={`posui-chip posui-chip--dine-view ${lang === "th" ? "is-th" : ""} is-active`}
                    onClick={() => setTableViewMode("floor")}
                  >
                    <span>{text.tableFloorMode}</span>
                  </button>
                </div>
                <div className="posui-table-browser__zones-inline">
                  <TableZoneTabs zones={tableZones} activeZoneId={tableZoneFilter} onChange={setTableZoneFilter} lang={lang} />
                </div>
              </div>
            </div>
          ) : null}
          <div className="posui-table-floor-wrap">
            {visibleTables.length === 0 ? renderTableEmptyState() : null}
            <FloorPlanToolbar
              zoom={tableZoom}
              lang={lang}
              onZoomIn={() => setTableZoom((value) => Math.min(2.4, value + 0.1))}
              onZoomOut={() => setTableZoom((value) => Math.max(0.4, value - 0.1))}
              onResetViewport={() => {
                if (huaSales) {
                  setFitRequest((value) => value + 1);
                } else {
                  setTableZoom(() => 1);
                  setTablePan({ x: 0, y: 0 });
                }
              }}
            />
            <FloorPlanCanvas
              tables={visibleTables}
              objects={visibleFloorObjects}
              compactSales={huaSales}
              fitRequest={fitRequest}
              onFitViewport={fitViewport}
              zones={tableZones}
              lang={lang}
              selectedTableId={selectedTableId}
              editable={false}
              zoom={tableZoom}
              pan={tablePan}
              onPanChange={setTablePan}
              onTablePrefetch={prefetchCurrentTable}
              onSelect={selectCurrentTable}
            />
          </div>
        </>
      )}
    </section>
  );
}

export const PosTableBrowser = memo(PosTableBrowserInner);
