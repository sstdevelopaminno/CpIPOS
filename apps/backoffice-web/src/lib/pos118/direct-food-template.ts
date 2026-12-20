import { parsePosItemNotes } from "@/lib/pos-item-notes";

type KitchenTicketHtmlItem = {
  name: string;
  quantity: number;
  notes?: string | null;
  action?: string | null;
};

export type KitchenTicketHtmlInput = {
  storeName: string;
  branchName: string;
  zoneName: string;
  zoneCode: string;
  queueNo: number;
  roundNo: number;
  orderNo: string;
  orderType: string;
  tableLabel?: string | null;
  ticketId: string;
  eventType: string;
  createdAtIso: string;
  paperWidthMm: 58 | 80;
  directFoodOrder?: boolean;
  languageCode?: "th" | "en" | "lo";
  items: KitchenTicketHtmlItem[];
};

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function eventLabel(value: string,L:(th:string,en:string,lo:string)=>string) {
  const normalized = value.toLowerCase();
  if (normalized === "add") return L("เพิ่มรายการ","Add items","ເພີ່ມລາຍການ");
  if (normalized === "cancel") return L("ยกเลิกรายการ","Cancel items","ຍົກເລີກລາຍການ");
  if (normalized === "reprint") return L("พิมพ์ซ้ำ","Reprint","ພິມຊ້ຳ");
  return L("รายการใหม่","New items","ລາຍການໃໝ່");
}

function isCancelAction(value: string | null | undefined) {
  return String(value ?? "").trim().toLowerCase() === "cancel";
}

function orderTypeLabel(value: string,L:(th:string,en:string,lo:string)=>string) {
  const normalized = value.trim().toLowerCase();
  if (normalized === "dine_in") return L("ทานที่ร้าน","Dine-in","ກິນທີ່ຮ້ານ");
  if (normalized === "takeaway") return L("กลับบ้าน","Takeaway","ເອົາກັບບ້ານ");
  if (normalized === "delivery_manual") return L("เดลิเวอรี","Delivery","ຈັດສົ່ງ");
  return value || "-";
}

function thaiDateTime(value: string,lang:"th"|"en"|"lo") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(lang==="en"?"en-US":lang==="lo"?"lo-LA":"th-TH", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "Asia/Bangkok"
  }).format(date);
}

export function renderKitchenTicketHtml(input: KitchenTicketHtmlInput) {
  const lang=input.languageCode??"th";
  const L=(th:string,en:string,lo:string)=>lang==="en"?en:lang==="lo"?lo:th;
  const width = input.paperWidthMm === 58 ? "58mm" : "80mm";
  const tableLabel = input.tableLabel?.trim() || null;
  const cancelTicket = isCancelAction(input.eventType);
  const itemRows = input.items
    .map((item) => {
      const cancelItem = cancelTicket || isCancelAction(item.action);
      const parsedNotes = parsePosItemNotes(item.notes);
      const optionNotes = parsedNotes.optionNotes
        ? `<div class="notes"><span>${L("ตัวเลือก:","Options:","ຕົວເລືອກ:")}</span> ${escapeHtml(parsedNotes.optionNotes)}</div>`
        : "";
      const detailNotes = parsedNotes.detailNote
        ? `<div class="notes detail-notes"><span>${L("รายละเอียด:","Details:","ລາຍລະອຽດ:")}</span> ${escapeHtml(parsedNotes.detailNote)}</div>`
        : "";
      const notes = optionNotes + detailNotes;
      return `<div class="item${cancelItem ? " item-cancel" : ""}">
        ${cancelItem ? `<div class="cancel-item-label">${L("*** ยกเลิก ***","*** CANCELLED ***","*** ຍົກເລີກ ***")}</div>` : ""}
        <div class="item-main">
          <span class="qty">${escapeHtml(item.quantity)} x</span>
          <span class="name">${escapeHtml(item.name)}</span>
        </div>
        ${notes}
      </div>`;
    })
    .join("");

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    @page { size: ${width} auto; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: #fff;
      color: #111;
      font-family: "Noto Sans Thai", "Tahoma", "Arial", sans-serif;
      font-size: ${input.paperWidthMm === 58 ? "10.5px" : "14px"};
      line-height: ${input.paperWidthMm === 58 ? "1.24" : "1.35"};
    }
    .ticket { width: ${width}; padding: ${input.paperWidthMm === 58 ? "7px 6px" : "10px"}; }
    .center { text-align: center; }
    .title { font-size: ${input.paperWidthMm === 58 ? "1.35em" : "1.45em"}; font-weight: 900; }
    .cancel-title {
      border: 4px double #111;
      padding: ${input.paperWidthMm === 58 ? "5px 3px" : "7px 5px"};
      font-size: ${input.paperWidthMm === 58 ? "1.65em" : "1.9em"};
      line-height: 1.05;
      letter-spacing: .02em;
    }
    .cancel-notice {
      margin-top: 5px;
      border-top: 2px solid #111;
      border-bottom: 2px solid #111;
      padding: 4px 2px;
      font-size: ${input.paperWidthMm === 58 ? "1.15em" : "1.25em"};
      font-weight: 900;
    }
    .store { font-weight: 800; font-size: 1.05em; }
    .zone { margin-top: ${input.paperWidthMm === 58 ? "5px" : "6px"}; font-size: ${input.paperWidthMm === 58 ? "1.55em" : "1.7em"}; font-weight: 900; line-height: 1.1; }
    .badge { display: inline-block; margin-top: 4px; border: 2px solid #111; padding: ${input.paperWidthMm === 58 ? "2px 7px" : "2px 8px"}; font-weight: 900; }
    .table-box { margin: ${input.paperWidthMm === 58 ? "7px 0" : "9px 0"}; border: 3px solid #111; padding: ${input.paperWidthMm === 58 ? "5px" : "7px"}; text-align: center; }
    .table-box span { display: block; font-weight: 800; }
    .table-box strong { display: block; font-size: ${input.paperWidthMm === 58 ? "2.2em" : "2.5em"}; line-height: 1.05; overflow-wrap: anywhere; }
    .queue { display: grid; grid-template-columns: 1fr 1fr; gap: ${input.paperWidthMm === 58 ? "5px" : "6px"}; margin: ${tableLabel ? "0 0 7px" : input.paperWidthMm === 58 ? "7px 0" : "10px 0"}; }
    .queue div { border: 2px solid #111; padding: ${input.paperWidthMm === 58 ? "4px" : "6px"}; text-align: center; }
    .queue strong { display: block; font-size: ${input.paperWidthMm === 58 ? "2.1em" : "2.25em"}; line-height: 1; }
    .meta { border-top: 1px dashed #111; border-bottom: 1px dashed #111; padding: ${input.paperWidthMm === 58 ? "4px 0" : "6px 0"}; }
    .row { display: flex; justify-content: space-between; gap: ${input.paperWidthMm === 58 ? "6px" : "8px"}; }
    .row strong { text-align: right; overflow-wrap: anywhere; }
    .items { margin-top: ${input.paperWidthMm === 58 ? "5px" : "8px"}; }
    .item { padding: ${input.paperWidthMm === 58 ? "4px 0" : "7px 0"}; border-bottom: 1px solid #ddd; }
    .item-cancel {
      border-top: 2px solid #111;
      border-bottom: 2px solid #111;
      margin-top: 4px;
      padding: ${input.paperWidthMm === 58 ? "5px 0" : "8px 0"};
    }
    .cancel-item-label {
      text-align: center;
      font-size: ${input.paperWidthMm === 58 ? "1.35em" : "1.5em"};
      font-weight: 900;
      line-height: 1.1;
      margin-bottom: 3px;
    }
    .item-main { display: flex; gap: ${input.paperWidthMm === 58 ? "5px" : "8px"}; align-items: baseline; min-width: 0; }
    .qty { min-width: ${input.paperWidthMm === 58 ? "2.8em" : "3.2em"}; font-size: ${input.paperWidthMm === 58 ? "1.22em" : "1.35em"}; font-weight: 900; }
    .name { flex: 1; min-width: 0; font-size: ${input.paperWidthMm === 58 ? "1.18em" : "1.25em"}; font-weight: 800; line-height: ${input.paperWidthMm === 58 ? "1.22" : "normal"}; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
    .item-cancel .qty,
    .item-cancel .name { font-size: ${input.paperWidthMm === 58 ? "1.35em" : "1.5em"}; font-weight: 900; }
    .notes { margin-left: ${input.paperWidthMm === 58 ? "3.2em" : "3.8em"}; margin-top: 2px; font-weight: 700; overflow-wrap: anywhere; }
    .notes span { font-weight: 900; }\n    .detail-notes { white-space: pre-line; background: #fff7ed; padding: 2px 4px; border-radius: 4px; }
    .footer { margin-top: ${input.paperWidthMm === 58 ? "5px" : "8px"}; font-size: ${input.paperWidthMm === 58 ? ".8em" : ".85em"}; border-top: 1px dashed #111; padding-top: ${input.paperWidthMm === 58 ? "4px" : "6px"}; overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main class="ticket">
    <section class="center">
      <div class="title${cancelTicket ? " cancel-title" : ""}">${cancelTicket ? L("!!! ยกเลิกรายการ !!!","!!! CANCEL ITEMS !!!","!!! ຍົກເລີກລາຍການ !!!") : input.directFoodOrder ? L("ใบรายการอาหาร","Food order","ໃບສັ່ງອາຫານ") : L("ใบสั่งอาหารเข้าครัว","Kitchen order","ໃບສັ່ງອາຫານ")}</div>
      ${cancelTicket ? `<div class="cancel-notice">${L("หยุดทำ / ยกเลิกรายการด้านล่าง","Stop / cancel items below","ຢຸດເຮັດ / ຍົກເລີກລາຍການລຸ່ມນີ້")}</div>` : ""}
      <div class="store">${escapeHtml(input.storeName)}</div>
      <div>${escapeHtml(input.branchName)}</div>
      ${input.directFoodOrder ? "" : `<div class="zone">${escapeHtml(input.zoneName)}</div>`}
      <div class="badge">${input.directFoodOrder ? L("รายการอาหารทั้งหมด · ไม่ใช่ใบเสร็จรับเงิน","Full order · not a payment receipt","ລາຍການອາຫານ") : eventLabel(input.eventType,L)}</div>
    </section>
    ${tableLabel ? `<section class="table-box"><span>${L("โต๊ะ","Table","ໂຕະ")}</span><strong>${escapeHtml(tableLabel)}</strong></section>` : ""}
    ${input.directFoodOrder ? "" : `<section class="queue">
      <div><span>${L("คิว","Queue","ຄິວ")}</span><strong>${escapeHtml(input.queueNo)}</strong></div>
      <div><span>${L("รอบ","Round","ຮອບ")}</span><strong>${escapeHtml(input.roundNo)}</strong></div>
    </section>`}
    <section class="meta">
      <div class="row"><span>${L("เลขที่ออเดอร์","Order no.","ເລກອໍເດີ")}</span><strong>${escapeHtml(input.orderNo)}</strong></div>
      <div class="row"><span>${L("ประเภท","Type","ປະເພດ")}</span><strong>${escapeHtml(orderTypeLabel(input.orderType,L))}</strong></div>
      <div class="row"><span>${L("เวลา","Time","ເວລາ")}</span><strong>${escapeHtml(thaiDateTime(input.createdAtIso,lang))}</strong></div>
    </section>
    <section class="items">${itemRows}</section>
    ${input.directFoodOrder ? "" : `<section class="footer">
      <div>${L("เลขที่ใบครัว:","Kitchen ticket:","ເລກໃບຄົວ:")} ${escapeHtml(input.ticketId)}</div>
      <div>${L("โซนครัว:","Kitchen zone:","ໂຊນຄົວ:")} ${escapeHtml(input.zoneCode)}</div>
      <div>${L("เหตุการณ์:","Event:","ເຫດການ:")} ${escapeHtml(eventLabel(input.eventType,L))}</div>
    </section>`}
  </main>
</body>
</html>`;
}
