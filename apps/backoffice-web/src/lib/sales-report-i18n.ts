import type { Language } from "@/lib/i18n";

// UI labels only. Never pass customer, branch, product or cashier names.
export const salesReportLabels = {
  "ยอดขายรวม": {
    "en": "Gross sales",
    "lo": "ຍອດຂາຍລວມ"
  },
  "ยอดขายสุทธิ": {
    "en": "Net sales",
    "lo": "ຍອດຂາຍສຸດທິ"
  },
  "จำนวนบิล": {
    "en": "Receipts",
    "lo": "ຈຳນວນບິນ"
  },
  "เงินสด": {
    "en": "Cash",
    "lo": "ເງິນສົດ"
  },
  "โอน / QR": {
    "en": "Transfer / QR",
    "lo": "ໂອນ / QR"
  },
  "บัตรเครดิต / เดบิต": {
    "en": "Credit / Debit Card",
    "lo": "ບັດເຄຣດິດ / ເດບິດ"
  },
  "ส่วนลด": {
    "en": "Discount",
    "lo": "ສ່ວນຫຼຸດ"
  },
  "ยกเลิก / คืนเงิน": {
    "en": "Cancelled / refunded",
    "lo": "ຍົກເລີກ / ຄືນເງິນ"
  },
  "สรุปยอดขาย": {
    "en": "Sales Summary",
    "lo": "ສະຫຼຸບຍອດຂາຍ"
  },
  "ดูภาพรวมยอดขายตามวัน กะ พนักงาน ช่องทางชำระเงิน และสาขา": {
    "en": "Review sales by date, shift, cashier, payment method and branch.",
    "lo": "ເບິ່ງຍອດຂາຍຕາມມື້ ກະ ພະນັກງານ ຊ່ອງທາງຊຳລະ ແລະສາຂາ"
  },
  "พิมพ์สรุปยอดขาย": {
    "en": "Print Sales Summary",
    "lo": "ພິມສະຫຼຸບຍອດຂາຍ"
  },
  "ดูรายละเอียดสรุป": {
    "en": "View summary details",
    "lo": "ເບິ່ງລາຍລະອຽດສະຫຼຸບ"
  },
  "คัดกรอง": {
    "en": "Filter",
    "lo": "ກັ່ນຕອງ"
  },
  "ดูเพิ่มเติม": {
    "en": "More details",
    "lo": "ເບິ່ງເພີ່ມເຕີມ"
  },
  "รายการขาย": {
    "en": "Sales List",
    "lo": "ລາຍການຂາຍ"
  },
  "เงินสด / โอน": {
    "en": "Cash / Transfer",
    "lo": "ເງິນສົດ / ໂອນ"
  },
  "ประวัติสรุปกะ (ตามช่วงเวลาที่บันทึก)": {
    "en": "Shift summary history (recorded period)",
    "lo": "ປະຫວັດສະຫຼຸບກະ (ຕາມຊ່ວງເວລາທີ່ບັນທຶກ)"
  },
  "สรุปกะ": {
    "en": "Shift Summary",
    "lo": "ສະຫຼຸບກະ"
  },
  "เปิดกะ": {
    "en": "Opened At",
    "lo": "ເປີດກະ"
  },
  "ปิดกะ": {
    "en": "Closed At",
    "lo": "ປິດກະ"
  },
  "สาขา": {
    "en": "Branch",
    "lo": "ສາຂາ"
  },
  "พนักงาน": {
    "en": "Cashier",
    "lo": "ພະນັກງານ"
  },
  "เงินต้น": {
    "en": "Opening cash",
    "lo": "ເງິນທອນຕົ້ນກະ"
  },
  "คาดหวัง": {
    "en": "Expected cash",
    "lo": "ເງິນຄາດຫວັງ"
  },
  "เงินจริง": {
    "en": "Actual cash",
    "lo": "ເງິນນັບຈິງ"
  },
  "ต่าง": {
    "en": "Difference",
    "lo": "ສ່ວນຕ່າງ"
  },
  "พิมพ์": {
    "en": "Print",
    "lo": "ພິມ"
  },
  "ตั้งแต่": {
    "en": "From",
    "lo": "ຕັ້ງແຕ່"
  },
  "ถึง": {
    "en": "To",
    "lo": "ເຖິງ"
  },
  "ทุกสาขา": {
    "en": "All branches",
    "lo": "ທຸກສາຂາ"
  },
  "กะ": {
    "en": "Shift",
    "lo": "ກະ"
  },
  "ทุกกะ": {
    "en": "All shifts",
    "lo": "ທຸກກະ"
  },
  "ทุกคน": {
    "en": "All cashiers",
    "lo": "ທຸກຄົນ"
  },
  "ชำระเงิน": {
    "en": "Payment",
    "lo": "ຊຳລະເງິນ"
  },
  "สถานะ": {
    "en": "Status",
    "lo": "ສະຖານະ"
  },
  "สิทธิ์ปัจจุบันดูได้เฉพาะข้อมูลกะ/ผู้ใช้งานของตัวเอง": {
    "en": "Your access is limited to your own shift and user records.",
    "lo": "ສິດປັດຈຸບັນເບິ່ງໄດ້ສະເພາະຂໍ້ມູນກະ/ຜູ້ໃຊ້ຂອງຕົນເອງ"
  },
  "ปิด": {
    "en": "Close",
    "lo": "ປິດ"
  },
  "กำลังโหลด": {
    "en": "Loading",
    "lo": "ກຳລັງໂຫຼດ"
  },
  "ใช้ตัวกรอง": {
    "en": "Apply filters",
    "lo": "ນຳໃຊ້ຕົວກອງ"
  },
  "พิมพ์รายการขาย": {
    "en": "Print Sales List",
    "lo": "ພິມລາຍການຂາຍ"
  },
  "เลขที่บิล": {
    "en": "Receipt No.",
    "lo": "ເລກບິນ"
  },
  "วันเวลา": {
    "en": "Date / Time",
    "lo": "ວັນເວລາ"
  },
  "ยอดรวม": {
    "en": "Gross",
    "lo": "ຍອດລວມ"
  },
  "ภาษี": {
    "en": "Tax",
    "lo": "ພາສີ"
  },
  "สุทธิ": {
    "en": "Net",
    "lo": "ສຸດທິ"
  },
  "ยอดสุทธิ": {
    "en": "Net",
    "lo": "ຍອດສຸດທິ"
  },
  "รีเฟรช": {
    "en": "Refresh",
    "lo": "ໂຫຼດຂໍ້ມູນໃໝ່"
  },
  "ส่งออก CSV": {
    "en": "Export CSV",
    "lo": "ສົ່ງອອກ CSV"
  },
  "ภาพรวมยอดขาย Optical": {
    "en": "Optical sales overview",
    "lo": "ພາບລວມຍອດຂາຍ Optical"
  },
  "ช่องทางชำระเงิน": {
    "en": "Payment Methods",
    "lo": "ຊ່ອງທາງຊຳລະເງິນ"
  },
  "สินค้าขายดี": {
    "en": "Best Products",
    "lo": "ສິນຄ້າຂາຍດີ"
  },
  "ประสิทธิภาพพนักงาน": {
    "en": "Cashier Performance",
    "lo": "ປະສິດທິພາບພະນັກງານ"
  },
  "ลำดับ": {
    "en": "No.",
    "lo": "ລຳດັບ"
  },
  "สินค้า": {
    "en": "Product",
    "lo": "ສິນຄ້າ"
  },
  "หมวดหมู่": {
    "en": "Category",
    "lo": "ໝວດໝູ່"
  },
  "จำนวน": {
    "en": "Quantity",
    "lo": "ຈຳນວນ"
  },
  "บิล": {
    "en": "Bills",
    "lo": "ບິນ"
  },
  "ยกเลิก": {
    "en": "Cancelled",
    "lo": "ຍົກເລີກ"
  },
  "เฉลี่ย/บิล": {
    "en": "Average / Bill",
    "lo": "ສະເລ່ຍ/ບິນ"
  },
  "ทั้งหมด": {
    "en": "Total",
    "lo": "ທັງໝົດ"
  },
  "รายการ": {
    "en": "records",
    "lo": "ລາຍການ"
  },
  "หน้า": {
    "en": "page",
    "lo": "ໜ້າ"
  },
  "ก่อนหน้า": {
    "en": "Previous",
    "lo": "ກ່ອນໜ້າ"
  },
  "ถัดไป": {
    "en": "Next",
    "lo": "ຖັດໄປ"
  },
  "ยังไม่มีข้อมูลยอดขายในช่วงเวลานี้": {
    "en": "No sales in this period",
    "lo": "ຍັງບໍ່ມີຍອດຂາຍໃນຊ່ວງເວລານີ້"
  },
  "ทุกสถานะ": {
    "en": "All statuses",
    "lo": "ທຸກສະຖານະ"
  },
  "ทุกช่องทาง": {
    "en": "All payment methods",
    "lo": "ທຸກຊ່ອງທາງ"
  },
  "สำเร็จ": {
    "en": "Completed",
    "lo": "ສຳເລັດ"
  },
  "ร่าง": {
    "en": "Draft",
    "lo": "ຮ່າງ"
  },
  "รอทำ": {
    "en": "Queued",
    "lo": "ລໍຖ້າ"
  },
  "กำลังทำ": {
    "en": "Preparing",
    "lo": "ກຳລັງຈັດກຽມ"
  },
  "อื่น ๆ": {
    "en": "Other",
    "lo": "ອື່ນໆ"
  },
  "ยังไม่ชำระ": {
    "en": "Unpaid",
    "lo": "ຍັງບໍ່ຊຳລະ"
  },
  "หลายช่องทาง": {
    "en": "Multiple payment methods",
    "lo": "ຫຼາຍຊ່ອງທາງ"
  },
  "ไม่สามารถโหลดข้อมูลสรุปยอดขายได้ กรุณาลองใหม่อีกครั้ง": {
    "en": "Unable to load sales summary. Please try again.",
    "lo": "ບໍ່ສາມາດໂຫຼດສະຫຼຸບຍອດຂາຍ ກະລຸນາລອງໃໝ່"
  },
  "บิลขายที่เลือก": {
    "en": "Selected sale",
    "lo": "ບິນຂາຍທີ່ເລືອກ"
  },
  "กะที่เลือก": {
    "en": "Selected shift",
    "lo": "ກະທີ່ເລືອກ"
  },
  "วันที่": {
    "en": "Date",
    "lo": "ວັນທີ"
  },
  "เดือน": {
    "en": "Month",
    "lo": "ເດືອນ"
  },
  "ปี ค.ศ.": {
    "en": "Year (AD)",
    "lo": "ປີ ຄ.ສ."
  },
  "สร้างตัวอย่างรายงานไม่สำเร็จ": {
    "en": "Unable to prepare report preview.",
    "lo": "ສ້າງຕົວຢ່າງລາຍງານບໍ່ສຳເລັດ"
  },
  "ส่งงานพิมพ์ไม่สำเร็จ": {
    "en": "Unable to submit print job.",
    "lo": "ສົ່ງວຽກພິມບໍ່ສຳເລັດ"
  },
  "กรุณาเลือกเดือน": {
    "en": "Select a month.",
    "lo": "ກະລຸນາເລືອກເດືອນ"
  },
  "เดือนที่เลือกไม่ถูกต้อง": {
    "en": "Invalid month.",
    "lo": "ເດືອນບໍ່ຖືກຕ້ອງ"
  },
  "กรุณาระบุปี ค.ศ. 4 หลัก": {
    "en": "Enter a four-digit Gregorian year.",
    "lo": "ກະລຸນາລະບຸປີ ຄ.ສ. 4 ຕົວເລກ"
  },
  "ไม่พบเครื่องพิมพ์ Android ที่เชื่อมต่อ": {
    "en": "No Android-compatible printer assigned to this device.",
    "lo": "ບໍ່ພົບເຄື່ອງພິມ Android ທີ່ກຳນົດໃຫ້ເຄື່ອງນີ້"
  },
  "หากผลไม่แน่นอน กรุณาตรวจคิวก่อนสั่งพิมพ์ซ้ำ": {
    "en": "If the result is uncertain, check the queue before retrying.",
    "lo": "ຖ້າບໍ່ແນ່ໃຈ ກະລຸນາກວດຄິວກ່ອນພິມຊ້ຳ"
  },
  "ส่งเข้าคิวพิมพ์ Android/Print Agent แล้ว โปรดตรวจงานที่เครื่องพิมพ์": {
    "en": "Queued to Android / Print Agent. Check physical output.",
    "lo": "ສົ່ງເຂົ້າຄິວ Android / Print Agent ແລ້ວ ກະລຸນາກວດຜົນພິມ"
  },
  "รายงานมีการเปลี่ยนแปลง กรุณาสร้างตัวอย่างใหม่": {
    "en": "Report changed. Refresh the preview before printing.",
    "lo": "ລາຍງານປ່ຽນແປງ ກະລຸນາສ້າງຕົວຢ່າງໃໝ່"
  },
  "รายการขายมากเกินไป กรุณาเลือกช่วงสั้นลง": {
    "en": "Too many sales to print. Choose a shorter period.",
    "lo": "ລາຍການຂາຍຫຼາຍເກີນໄປ ກະລຸນາເລືອກຊ່ວງສັ້ນລົງ"
  },
  "ไม่มีข้อมูลที่ได้รับสิทธิ์ในช่วงเวลานี้": {
    "en": "No authorized sales in this period.",
    "lo": "ບໍ່ມີຍອດຂາຍທີ່ມີສິດໃນຊ່ວງນີ້"
  }
} as const;
export type SalesReportLabel = keyof typeof salesReportLabels;
export function salesReportText(lang: Language, label: string): string {
  if (lang === "th") return label;
  return salesReportLabels[label as SalesReportLabel]?.[lang] ?? label;
}
export function salesReportPayment(lang: Language, method: string, label?: string): string {
  if (label === "หลายช่องทาง" || label === "ยังไม่ชำระ") return salesReportText(lang, label);
  const labels: Record<string, SalesReportLabel> = {cash:"เงินสด",bank_transfer:"โอน / QR",card:"บัตรเครดิต / เดบิต",other:"อื่น ๆ",unpaid:"ยังไม่ชำระ",multiple:"หลายช่องทาง"};
  return labels[method] ? salesReportText(lang, labels[method]) : label || method || "-";
}
export function salesReportStatus(lang: Language, status: string): string {
  const labels: Record<string, SalesReportLabel> = {completed:"สำเร็จ",cancelled:"ยกเลิก",draft:"ร่าง",queued:"รอทำ",preparing:"กำลังทำ"};
  return labels[status] ? salesReportText(lang, labels[status]) : status;
}
export function salesPrintError(lang: Language, code: string | undefined, action: "preview" | "queue"): string {
  const labels: Record<string, SalesReportLabel> = {
    invalid_month:"เดือนที่เลือกไม่ถูกต้อง",select_month:"กรุณาเลือกเดือน",invalid_year:"กรุณาระบุปี ค.ศ. 4 หลัก",
    sales_print_no_data:"ไม่มีข้อมูลที่ได้รับสิทธิ์ในช่วงเวลานี้",sales_print_preview_stale:"รายงานมีการเปลี่ยนแปลง กรุณาสร้างตัวอย่างใหม่",
    sales_print_too_many_rows_narrow_period:"รายการขายมากเกินไป กรุณาเลือกช่วงสั้นลง",sales_print_printer_not_configured:"ไม่พบเครื่องพิมพ์ Android ที่เชื่อมต่อ"
  };
  return salesReportText(lang, labels[code ?? ""] ?? (action === "preview" ? "สร้างตัวอย่างรายงานไม่สำเร็จ" : "ส่งงานพิมพ์ไม่สำเร็จ"));
}
