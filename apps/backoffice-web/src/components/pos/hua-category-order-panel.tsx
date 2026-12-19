"use client";

type Props = {
  categories: string[];
  ready: boolean;
  storageError: boolean;
  onMove: (category: string, direction: -1 | 1) => void;
  onReset: () => void;
  lang: "th" | "en" | "lo";
};

export function HuaCategoryOrderPanel({ categories, ready, storageError, onMove, onReset, lang }: Props) {
  const th = lang !== "en";
  return (
    <>
      <div className="posui-menu-manager__tools">
        <strong>{th ? "ลำดับหมวดหมู่" : "Category order"}</strong>
        <button type="button" className="posui-btn" disabled={!ready || !categories.length} onClick={onReset}>{th ? "รีเซ็ตลำดับ" : "Reset order"}</button>
      </div>
      <p role="status" style={{ fontSize: 12, margin: "0 0 8px" }}>{storageError ? (th ? "บันทึกลำดับบนเครื่องไม่สำเร็จ" : "Could not save order on this device.") : (th ? "ลำดับนี้บันทึกอัตโนมัติเฉพาะเครื่องและสาขานี้" : "Order is saved on this device for this branch.")}</p>
      <div className="posui-menu-manager__list">
        {categories.map((category, index) => (
          <article key={category} className="posui-menu-manager__item">
            <span className="posui-menu-manager__rank">{index + 1}</span>
            <strong>{category}</strong>
            <div className="posui-menu-manager__actions">
              <button type="button" className="posui-icon-btn" disabled={!ready || index === 0} onClick={() => onMove(category, -1)} aria-label={th ? `เลื่อน ${category} ขึ้น` : `Move ${category} up`}>↑</button>
              <button type="button" className="posui-icon-btn" disabled={!ready || index === categories.length - 1} onClick={() => onMove(category, 1)} aria-label={th ? `เลื่อน ${category} ลง` : `Move ${category} down`}>↓</button>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
