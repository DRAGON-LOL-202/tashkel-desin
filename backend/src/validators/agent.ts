import { z } from "zod";

const id = z.string().trim().min(1, "معرّف غير صالح").max(64);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "تاريخ غير صالح");
const money = z
  .number({ message: "المبلغ يجب أن يكون رقماً" })
  .finite()
  .min(0, "المبلغ لا يقل عن صفر")
  .max(10_000_000, "المبلغ كبير جداً")
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "المبلغ بحد أقصى خانتين عشريتين");
const lineQty = z.number({ message: "العدد يجب أن يكون رقماً" }).int("العدد يجب أن يكون عدداً صحيحاً").min(1, "العدد لا يقل عن 1").max(1000, "العدد كبير جداً");

// كمية المكوّن للبوكس الواحد (تعديل الفتاة لمحتويات البوكس): > 0 وبحد أقصى 3 خانات عشرية مثل المخزون
const componentQty = z
  .number({ message: "كمية المحتوى يجب أن تكون رقماً" })
  .finite()
  .gt(0, "كمية المحتوى يجب أن تكون أكبر من صفر")
  .max(100_000, "كمية المحتوى كبيرة جداً")
  .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, "كمية المحتوى بحد أقصى 3 خانات عشرية");

const customCompName = z.string().trim().min(1, "اسم المحتوى الإضافي مطلوب").max(120, "اسم المحتوى طويل جداً");

const componentSchema = z
  .object({
    itemId: id.nullable().optional(),
    customName: customCompName.optional(),
    quantity: componentQty,
    // سعر اختياري للمحتوى الإضافي خارج المخزون (قد يُترك فارغاً عند الإضافة ويُعدَّل لاحقاً)
    customPrice: money.nullable().optional(),
  })
  .superRefine((c, ctx) => {
    const hasItem = typeof c.itemId === "string" && c.itemId.length > 0;
    const hasCustom = typeof c.customName === "string" && c.customName.length > 0;
    if (!hasItem && !hasCustom) {
      ctx.addIssue({ code: "custom", message: "اختر صنفاً من المخزون أو أدخل اسم المحتوى الإضافي" });
    }
    if (hasItem && hasCustom) {
      ctx.addIssue({ code: "custom", message: "لا يمكن الجمع بين صنف مخزون ومحتوى إضافي خارج المخزون في نفس السطر" });
    }
  });

export type NormalizedAgentComponentInput =
  | { itemId: string; quantity: number }
  | { itemId: null; customName: string; quantity: number; customPrice: number | null };

const lineSchema = z.object({
  productId: id,
  quantity: lineQty.default(1),
  // اختياري في السيرفر: عندما يملك المنتج سعراً ثابتاً يتجاهل السيرفر هذا الحقل تماماً ويحسب السعر من السعر الثابت وتعديلات الأصناف
  boxPrice: money.nullable().optional(),
  // اختياري: محتويات هذا البوكس بعد تعديل الفتاة. إن غابت تُنسخ محتويات المنتج الثابت كما هي.
  components: z
    .array(componentSchema, { message: "محتويات البوكس غير صالحة" })
    .min(1, "البوكس يحتاج محتوى واحداً على الأقل")
    .max(60, "محتويات البوكس كثيرة جداً")
    .optional(),
});

const lines = z
  .array(lineSchema, { message: "أضف منتجاً واحداً على الأقل" })
  .min(1, "أضف منتجاً واحداً على الأقل")
  .max(20, "عدد المنتجات كبير جداً")
  .transform((list) => {
    // نفس الصنف أو المحتوى الإضافي المكرر داخل بوكس واحد: تُجمع كمياته. ونفس البوكس بنفس المحتويات والسعر يُدمج في بند واحد.
    const merged = new Map<
      string,
      { productId: string; quantity: number; boxPrice?: number | null; components?: NormalizedAgentComponentInput[] }
    >();
    for (const l of list) {
      let components: NormalizedAgentComponentInput[] | undefined;
      if (l.components) {
        const byItem = new Map<string, number>();
        const byCustom = new Map<string, { customName: string; quantity: number; customPrice: number | null }>();
        for (const c of l.components) {
          if (typeof c.itemId === "string" && c.itemId.length > 0) {
            byItem.set(c.itemId, Math.round(((byItem.get(c.itemId) ?? 0) + c.quantity) * 1000) / 1000);
          } else {
            const cname = c.customName!.trim();
            const priceVal = c.customPrice ?? null;
            const priceKey = priceVal === null ? "null" : String(Math.round(priceVal * 100));
            const cKey = `${cname.toLowerCase()}|${priceKey}`;
            const curCustom = byCustom.get(cKey);
            if (curCustom) {
              curCustom.quantity = Math.round((curCustom.quantity + c.quantity) * 1000) / 1000;
            } else {
              byCustom.set(cKey, { customName: cname, quantity: c.quantity, customPrice: priceVal });
            }
          }
        }
        const invList: NormalizedAgentComponentInput[] = [...byItem]
          .map(([itemId, quantity]) => ({ itemId, quantity }))
          .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
        const customList: NormalizedAgentComponentInput[] = [...byCustom.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([, val]) => ({ itemId: null, customName: val.customName, quantity: val.quantity, customPrice: val.customPrice }));
        components = [...invList, ...customList];
      }
      const priceKey = l.boxPrice == null ? "auto" : String(Math.round(l.boxPrice * 100));
      const compSig = components
        ? components
            .map((c) =>
              c.itemId !== null
                ? `i:${c.itemId}:${c.quantity}`
                : `c:${c.customName.toLowerCase()}:${c.customPrice === null ? "null" : Math.round(c.customPrice * 100)}:${c.quantity}`
            )
            .join(",")
        : "default";
      const key = `${l.productId}|${priceKey}|${compSig}`;
      const cur = merged.get(key);
      if (cur) cur.quantity = Math.min(cur.quantity + l.quantity, 1000);
      else {
        merged.set(key, {
          productId: l.productId,
          quantity: l.quantity,
          ...(l.boxPrice != null ? { boxPrice: l.boxPrice } : {}),
          ...(components ? { components } : {}),
        });
      }
    }
    return [...merged.values()];
  });

const customer = {
  customerName: z.string().trim().min(1, "اسم العميل مطلوب").max(120, "اسم العميل طويل جداً"),
  customerPhone: z.string().trim().min(1, "رقم الهاتف مطلوب").max(60, "رقم الهاتف طويل جداً"),
  customerAddress: z.string().trim().max(300, "العنوان طويل جداً"),
  customerGovernorate: z.string().trim().max(80, "اسم المحافظة طويل جداً"),
  customerArea: z.string().trim().max(120, "اسم المنطقة طويل جداً"),
  notes: z.string().trim().max(1000, "الملاحظات طويلة جداً"),
  shippingNotes: z.string().trim().max(1000, "ملاحظات الشحن طويلة جداً"),
};

export const AGENT_SHIPPING_TIERS = [40, 70, 120] as const;
const agentShippingPrice = z
  .number({ message: "سعر الشحن يجب أن يكون رقماً" })
  .refine((v) => v === 40 || v === 70 || v === 120, "سعر الشحن للفتاة يجب أن يكون 40 أو 70 أو 120 ج.م");

export const createAgentOrderSchema = z.object({
  date: isoDate,
  customerName: customer.customerName,
  customerPhone: customer.customerPhone,
  customerAddress: customer.customerAddress.default(""),
  customerGovernorate: customer.customerGovernorate.default(""),
  customerArea: customer.customerArea.default(""),
  notes: customer.notes.default(""),
  shippingNotes: customer.shippingNotes.default(""),
  shippingPrice: agentShippingPrice.nullable().optional(),
  deposit: money.nullable().optional(),
  salesPageId: id.nullable().optional(),
  lines,
});

export const updateAgentOrderSchema = z
  .object({
    date: isoDate.optional(),
    customerName: customer.customerName.optional(),
    customerPhone: customer.customerPhone.optional(),
    customerAddress: customer.customerAddress.optional(),
    customerGovernorate: customer.customerGovernorate.optional(),
    customerArea: customer.customerArea.optional(),
    notes: customer.notes.optional(),
    shippingNotes: customer.shippingNotes.optional(),
    shippingPrice: agentShippingPrice.nullable().optional(),
    deposit: money.nullable().optional(),
    salesPageId: id.nullable().optional(),
    lines: lines.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "لا توجد حقول للتعديل" });

// التأكيد الصريح مطلوب في الباكند أيضاً: التصدير والإلغاء لا يحدثان بطلب عابر
export const exportOrdersSchema = z.object({
  ids: z.array(id).min(1, "اختر أوردراً واحداً على الأقل").max(100, "عدد الأوردرات كبير جداً"),
  confirm: z.literal(true, { message: "يلزم تأكيد التصدير" }),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3, "سبب الإلغاء مطلوب (3 أحرف على الأقل)").max(500, "سبب الإلغاء طويل جداً"),
  confirm: z.literal(true, { message: "يلزم تأكيد الإلغاء" }),
});

export const postponeOrderSchema = z.object({
  postponedTo: isoDate.nullable(),
});

export const sendToAccountantSchema = z.object({
  ids: z.array(id).min(1, "اختر أوردراً واحداً على الأقل").max(100, "عدد الأوردرات كبير جداً"),
  confirm: z.literal(true, { message: "يلزم تأكيد الإرسال للمحاسب" }),
});

export const editFlagSchema = z
  .object({
    flagged: z.boolean({ message: "قيمة غير صالحة" }),
    note: z.string().trim().max(500, "ملاحظة التعديل طويلة جداً").optional(),
  })
  .refine((v) => !v.flagged || (typeof v.note === "string" && v.note.length >= 3), {
    message: "ملاحظة التعديل مطلوبة (3 أحرف على الأقل)",
  });

export const cancelFlagSchema = z
  .object({
    flagged: z.boolean({ message: "قيمة غير صالحة" }),
    reason: z.string().trim().max(500, "سبب طلب الإلغاء طويل جداً").optional(),
  })
  .refine((v) => !v.flagged || (typeof v.reason === "string" && v.reason.length >= 3), {
    message: "سبب طلب الإلغاء مطلوب (3 أحرف على الأقل)",
  });

export const setPrefixSchema = z.object({
  prefix: z.number({ message: "Prefix يجب أن يكون رقماً" }).int("Prefix يجب أن يكون عدداً صحيحاً").min(1, "Prefix لا يقل عن 1").max(9_999_999, "Prefix كبير جداً"),
  // رقم البدء: أول رقم تسلسلي (رقم البوليصة = Prefix × 1000 + رقم البدء). اختياري؛ يُضبط قبل إنشاء أي أوردر فقط
  startSeq: z.number({ message: "رقم البدء يجب أن يكون رقماً" }).int("رقم البدء يجب أن يكون عدداً صحيحاً").min(1, "رقم البدء لا يقل عن 1").max(9_999_999, "رقم البدء كبير جداً").optional(),
});

export const accountantStatusSchema = z.object({ status: z.enum(["EXECUTED", "SHIPPED", "DELIVERED"], { message: "الحالة المسموحة: تم التنفيذ أو شحن أو تم التسليم" }) });
export const returnFlagSchema = z.object({ flagged: z.boolean({ message: "قيمة غير صالحة" }) });
export const shippingPriceSchema = z.object({ shippingPrice: money.nullable() });
export const accountantAgentShippingSchema = z.object({ shippingPrice: agentShippingPrice });
export const extraDepositSchema = z.object({ extraDeposit: money.nullable() });

const pageName = z.string().trim().min(1, "اسم الصفحة مطلوب").max(80, "اسم الصفحة طويل جداً");
export const createSalesPageSchema = z.object({ name: pageName });
export const updateSalesPageSchema = z
  .object({
    name: pageName.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "لا توجد حقول للتعديل" });
