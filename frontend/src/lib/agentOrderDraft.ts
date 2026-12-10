/**
 * حفظ تلقائي محلي لمسودة نموذج الأوردر (AgentOrderModal) لحماية البيانات عند الخروج إلى تطبيقات أخرى
 * على الهاتف (مثل نسخ العنوان من واتساب) أو إعادة تحميل التطبيق المثبّت (PWA).
 */
export interface StoredCompDraft {
  kind: "inventory" | "custom";
  itemId: string | null;
  itemName: string;
  unit: string;
  quantity: string;
  customPrice: string;
}

export interface StoredLineDraft {
  productId: string;
  quantity: string;
  legacyBoxPrice: number | null;
  components: StoredCompDraft[];
  open: boolean;
}

export interface StoredOrderDraft {
  targetId: string; // "new" أو معرّف الأوردر قيد التعديل
  targetWaybill?: string;
  date: string;
  salesPageId: string;
  customerName: string;
  customerPhone: string;
  customerPhone2: string;
  customerGovernorate: string;
  customerArea: string;
  customerAddress: string;
  shippingPrice: string;
  deposit: string;
  notes: string;
  shippingNotes: string;
  lines: StoredLineDraft[];
  updatedAt: number;
}

const MAX_DRAFT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const orderDraftKey = (userId: string, scope: "agent" | "supervisor") =>
  `tashkeel_order_form_draft_${scope}_${userId}`;

export function hasMeaningfulDraftData(d: StoredOrderDraft | null | undefined): boolean {
  if (!d) return false;
  if (
    d.customerName.trim() !== "" ||
    d.customerPhone.trim() !== "" ||
    (d.customerPhone2 ?? "").trim() !== "" ||
    (d.customerGovernorate ?? "").trim() !== "" ||
    (d.customerArea ?? "").trim() !== "" ||
    d.customerAddress.trim() !== "" ||
    d.shippingPrice.trim() !== "" ||
    d.deposit.trim() !== "" ||
    d.notes.trim() !== "" ||
    (d.shippingNotes ?? "").trim() !== "" ||
    d.salesPageId.trim() !== ""
  ) {
    return true;
  }
  return d.lines.some(
    (l) =>
      l.productId !== "" ||
      l.components.some((c) => c.kind === "custom" && (c.itemName.trim() !== "" || c.customPrice.trim() !== ""))
  );
}

export function loadOrderDraft(key: string | undefined): StoredOrderDraft | null {
  if (!key || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOrderDraft>;
    if (!parsed || typeof parsed.targetId !== "string" || !Array.isArray(parsed.lines)) return null;
    if (typeof parsed.updatedAt === "number" && Date.now() - parsed.updatedAt > MAX_DRAFT_AGE_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return {
      targetId: parsed.targetId,
      targetWaybill: typeof parsed.targetWaybill === "string" ? parsed.targetWaybill : undefined,
      date: typeof parsed.date === "string" ? parsed.date : "",
      salesPageId: typeof parsed.salesPageId === "string" ? parsed.salesPageId : "",
      customerName: typeof parsed.customerName === "string" ? parsed.customerName : "",
      customerPhone: typeof parsed.customerPhone === "string" ? parsed.customerPhone : "",
      customerPhone2: typeof parsed.customerPhone2 === "string" ? parsed.customerPhone2 : "",
      customerGovernorate: typeof parsed.customerGovernorate === "string" ? parsed.customerGovernorate : "",
      customerArea: typeof parsed.customerArea === "string" ? parsed.customerArea : "",
      customerAddress: typeof parsed.customerAddress === "string" ? parsed.customerAddress : "",
      shippingPrice: typeof parsed.shippingPrice === "string" ? parsed.shippingPrice : "",
      deposit: typeof parsed.deposit === "string" ? parsed.deposit : "",
      notes: typeof parsed.notes === "string" ? parsed.notes : "",
      shippingNotes: typeof parsed.shippingNotes === "string" ? parsed.shippingNotes : "",
      lines: parsed.lines.map((l) => ({
        productId: typeof l.productId === "string" ? l.productId : "",
        quantity: typeof l.quantity === "string" ? l.quantity : "1",
        legacyBoxPrice: typeof l.legacyBoxPrice === "number" ? l.legacyBoxPrice : null,
        components: Array.isArray(l.components)
          ? l.components.map((c) => {
              const isCustom = c.kind === "custom" || c.itemId === null;
              return {
                kind: isCustom ? "custom" : "inventory",
                itemId: isCustom ? null : typeof c.itemId === "string" ? c.itemId : "",
                itemName: typeof c.itemName === "string" ? c.itemName : "",
                unit: typeof c.unit === "string" ? c.unit : "قطعة",
                quantity: typeof c.quantity === "string" ? c.quantity : "1",
                customPrice: typeof c.customPrice === "string" ? c.customPrice : "",
              };
            })
          : [],
        open: Boolean(l.open),
      })),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveOrderDraft(key: string | undefined, draft: StoredOrderDraft): void {
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // تجاهل امتلاء التخزين أو الحجب الصامت في المتصفح
  }
}

export function clearOrderDraft(key: string | undefined): void {
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}
