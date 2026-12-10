import { buildXlsx, XLSX_MIME, type XlsxRow, type XlsxSheet } from "./xlsx";
import { todayISO } from "./date";
import { composeFullAddress, detectGovernorateAndArea } from "./egyptShippingZones";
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

/** تقسيم أرقام هاتف العميل المخزنة نصاً ("010... / 011...") إلى رقم الموبايل ورقم الهاتف */
export function splitOrderPhones(raw: string): [string, string] {
  const parts = raw
    .split(/[/،,|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return [parts[0] ?? "", parts[1] ?? ""];
}

const SHIPPING_COLUMNS: { label: string; style: "shippingHeaderReq" | "shippingHeaderOpt"; width: number }[] = [
  { label: "رقم السطر", style: "shippingHeaderReq", width: 10 },
  { label: "الخدمة", style: "shippingHeaderReq", width: 12 },
  { label: "نوع الطلب", style: "shippingHeaderReq", width: 11 },
  { label: "اسم المرسل اليه", style: "shippingHeaderOpt", width: 20 },
  { label: "المحافظه", style: "shippingHeaderReq", width: 12 },
  { label: "اسم المنطقه", style: "shippingHeaderReq", width: 14 },
  { label: "رقم الموبايل", style: "shippingHeaderReq", width: 15 },
  { label: "رقم الهاتف", style: "shippingHeaderOpt", width: 15 },
  { label: "الرمز البريدي للمرسل اليه", style: "shippingHeaderOpt", width: 18 },
  { label: "العنوان", style: "shippingHeaderReq", width: 32 },
  { label: "خط الطول", style: "shippingHeaderOpt", width: 10 },
  { label: "خط العرض", style: "shippingHeaderOpt", width: 10 },
  { label: "وصف الطرد", style: "shippingHeaderOpt", width: 14 },
  { label: "عدد القطع", style: "shippingHeaderOpt", width: 11 },
  { label: "الوزن", style: "shippingHeaderOpt", width: 9 },
  { label: "السعر", style: "shippingHeaderReq", width: 11 },
  { label: "نوع السعر", style: "shippingHeaderOpt", width: 11 },
  { label: "نوع التحصيل", style: "shippingHeaderOpt", width: 12 },
  { label: "رقم المرجع", style: "shippingHeaderOpt", width: 13 },
  { label: "ملاحظات", style: "shippingHeaderOpt", width: 34 },
  { label: "رقم البوليصة", style: "shippingHeaderOpt", width: 14 },
  { label: "الراسل الفرعى", style: "shippingHeaderOpt", width: 15 },
  { label: "المحافظة", style: "shippingHeaderOpt", width: 11 },
  { label: "المنطقة", style: "shippingHeaderOpt", width: 11 },
  { label: "رقم الموبايل", style: "shippingHeaderOpt", width: 14 },
  { label: "رقم الهاتف", style: "shippingHeaderOpt", width: 14 },
  { label: "الرمز البريدي للراسل", style: "shippingHeaderOpt", width: 16 },
  { label: "العنوان", style: "shippingHeaderOpt", width: 18 },
  { label: "فتح الطرد", style: "shippingHeaderOpt", width: 11 },
];

/**
 * تصدير الأوردرات المحددة من صفحة المحاسب إلى ملف إكسل شركة الشحن (29 عموداً مطابقاً للقالب المعتمد)
 * مع تثبيت القيم الثابتة التي لا تدخلها الفتاة وربط «ملاحظات شحن» في عمود الملاحظات.
 */
export function exportShippingOrdersExcel(orders: FollowOrder[]) {
  const headerRow: XlsxRow = SHIPPING_COLUMNS.map((c) => ({ v: c.label, s: c.style }));

  const dataRows: XlsxRow[] = orders.map((o, idx) => {
    const customerName = o.customerName || (o.source === "MANUAL" ? o.closerName || "" : "");
    const [phone1, phone2] = splitOrderPhones(o.customerPhone || "");
    const totalDeposit = o.totalDeposit ?? Math.round(((o.deposit ?? 0) + (o.extraDeposit ?? 0)) * 100) / 100;
    const collectPrice =
      o.remainingTotal ??
      Math.max(0, Math.round(((o.sellPrice ?? 0) + (o.shippingPrice ?? 0) - totalDeposit) * 100) / 100);
    const pieces = o.totalQuantity > 0 ? o.totalQuantity : o.lines.reduce((s, l) => s + l.quantity, 0) || 1;
    const refNumber: string | number =
      o.waybill && /^\d+$/.test(o.waybill.trim()) ? Number(o.waybill.trim()) : o.waybill || "";
    const shippingNotes = (o.shippingNotes ?? "").trim();
    const detectedZone = !o.customerGovernorate || !o.customerArea ? detectGovernorateAndArea(o.customerAddress || "") : { governorate: "", area: "" };
    const addrGov = o.customerGovernorate?.trim() || detectedZone.governorate;
    const addrArea = o.customerArea?.trim() || detectedZone.area;
    const excelGov = addrGov || "الجيزة";
    const excelArea = addrArea || excelGov;
    const excelAddress = composeFullAddress(addrGov, addrArea, o.customerAddress || "");

    const vals: (string | number)[] = [
      idx + 1,
      "شحن عادى",
      "FDP",
      customerName,
      excelGov,
      excelArea,
      phone1,
      phone2,
      "",
      excelAddress,
      "",
      "",
      "",
      pieces,
      1,
      collectPrice,
      "INCLD",
      "COLC",
      refNumber,
      shippingNotes,
      "",
      "Best Gift",
      "",
      "",
      "",
      "",
      "",
      "",
      "Y",
    ];

    return vals.map((v) => ({ v, s: "shippingCell" as const }));
  });

  const sheet: XlsxSheet = {
    name: "الشحن",
    rtl: true,
    freezeRows: 1,
    hiddenCols: [9, 27],
    rowHeights: { 1: 24 },
    widths: SHIPPING_COLUMNS.map((c) => c.width),
    rows: [headerRow, ...dataRows],
  };

  const bytes = buildXlsx([sheet]);
  downloadBlob(bytes, `shipping-orders-${todayISO()}.xlsx`);
}
