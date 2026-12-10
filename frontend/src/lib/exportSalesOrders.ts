import { buildXlsx, XLSX_MIME, type CellStyle, type XlsxCell, type XlsxRow, type XlsxSheet } from "./xlsx";
import { formatArabicDate } from "./date";
import { formatWaybillDate } from "./waybillPdf";
import type { FollowOrder } from "../types";

function downloadBlob(bytes: Uint8Array<ArrayBuffer>, filename: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function orderStatusCell(o: FollowOrder): { v: string; s: CellStyle } {
  if (o.cancelled) return { v: "ملغي", s: "salesStatusCancelled" };
  if (o.status === "RETURNED" || o.returnFlagged) return { v: "مرتجع", s: "salesStatusReturned" };
  if (o.status === "DELIVERED") return { v: "تم التسليم", s: "salesStatusDelivered" };
  if (o.status === "SHIPPED") return { v: "تم الشحن", s: "salesStatusShipped" };
  if (o.status === "EXECUTED") return { v: "تم التنفيذ", s: "salesStatusExecuted" };
  return { v: "مسجل", s: "salesStatusRegistered" };
}

/**
 * تصدير أوردرات المبيعات لملف Excel بالترتيب والتصميم المعتمدين لمتابعة الشحن:
 * الصف 1: لافتة «عام» (أصفر / أحمر)
 * الصف 2 (16 عموداً): م | اليوم | التاريخ | بوليصه | الاسم | العنوان | رقم التليفون | السعر | م شحن | الاجمالي | الملاحظات | اسم البنت | اسم الصفحه | المنتج | العدد | حاله الأوردر
 */
export function exportSalesOrdersExcel(orders: FollowOrder[], opts: { mode: "day" | "month"; date: string }) {
  const bannerRow: XlsxRow = [
    { v: "عام", s: "salesBanner" },
    ...Array.from({ length: 15 }, () => ({ v: null, s: "salesBanner" as const })),
  ];

  const headers: XlsxRow = [
    { v: "م", s: "salesHeader" },
    { v: "اليوم", s: "salesHeader" },
    { v: "التاريخ", s: "salesHeader" },
    { v: "بوليصه", s: "salesHeader" },
    { v: "الاسم", s: "salesHeader" },
    { v: "العنوان", s: "salesHeader" },
    { v: "رقم التليفون", s: "salesHeader" },
    { v: "السعر", s: "salesHeader" },
    { v: "م شحن", s: "salesHeader" },
    { v: "الاجمالي", s: "salesHeader" },
    { v: "الملاحظات", s: "salesHeader" },
    { v: "اسم البنت", s: "salesHeader" },
    { v: "اسم الصفحه", s: "salesHeader" },
    { v: "المنتج", s: "salesHeader" },
    { v: "العدد", s: "salesHeader" },
    { v: "حاله الأوردر", s: "salesHeader" },
  ];

  const dataRows: XlsxRow[] = orders.map((o, idx) => {
    const customer = o.customerName || (o.source === "MANUAL" ? o.closerName || "—" : "—");
    const agentName = o.agentName || (o.source === "MANUAL" ? o.closerName || "يدوي" : "—");
    const dayName = o.date ? formatArabicDate(`${o.date}T12:00:00`, "EEEE") : "—";
    const formattedDate = o.date ? formatWaybillDate(o.date) : "—";
    const qty = o.totalQuantity || o.lines.reduce((s, l) => s + l.quantity, 0);
    const productSummary =
      o.lines
        .map((l) => (l.quantity > 1 ? `${l.quantity} ${l.productName}` : l.productName))
        .join(" + ") ||
      o.boxName ||
      "—";
    const totalDeposit = o.totalDeposit ?? Math.round(((o.deposit ?? 0) + (o.extraDeposit ?? 0)) * 100) / 100;
    const netTotal =
      o.remainingTotal ??
      Math.max(0, Math.round(((o.sellPrice ?? 0) + (o.shippingPrice ?? 0) - totalDeposit) * 100) / 100);
    const notesParts = [
      o.notes.trim(),
      totalDeposit > 0 ? `عربون: ${totalDeposit} ج.م` : "",
      o.cancelled ? `(ملغي${o.cancelReason ? `: ${o.cancelReason}` : ""})` : "",
    ].filter(Boolean);
    const waybillVal: XlsxCell = {
      v: o.waybill && /^\d+$/.test(o.waybill.trim()) ? Number(o.waybill.trim()) : o.waybill || "—",
      s: "salesWaybill",
    };

    return [
      { v: idx + 1, s: "salesSerial" },
      { v: dayName, s: "salesCell" },
      { v: formattedDate, s: "salesCell" },
      waybillVal,
      { v: customer, s: "salesCell" },
      { v: o.customerAddress || "—", s: "salesCell" },
      { v: o.customerPhone || "—", s: "salesCell" },
      { v: o.sellPrice ?? 0, s: "salesCell" },
      { v: o.shippingPrice === null ? "" : o.shippingPrice, s: "salesCell" },
      { v: netTotal, s: "salesTotalCol" },
      { v: notesParts.join("\n") || "—", s: "salesCell" },
      { v: agentName, s: "salesCell" },
      { v: o.salesPageName || "—", s: "salesCell" },
      { v: productSummary, s: "salesCell" },
      { v: qty, s: "salesCell" },
      orderStatusCell(o),
    ];
  });

  const sheet: XlsxSheet = {
    name: "عام",
    rtl: true,
    freezeRows: 2,
    merges: ["A1:P1"],
    autoFilter: `A2:P${Math.max(2, orders.length + 2)}`,
    rowHeights: { 1: 28, 2: 24 },
    widths: [7, 13, 14, 13, 22, 34, 24, 11, 11, 12, 32, 16, 18, 26, 9, 15],
    rows: [bannerRow, headers, ...dataRows],
  };

  const bytes = buildXlsx([sheet]);
  downloadBlob(bytes, `orders-${opts.mode}-${opts.date}.xlsx`);
}
