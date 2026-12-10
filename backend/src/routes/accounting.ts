import { Router } from "express";
import type { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { badRequest, conflict, notFound } from "../utils/httpError.js";
import { centsToDecimalString, fromCents, generalAccounts, matchesBucket, summarize, toCents, BUCKETS, type AccountingRow, type Bucket } from "../utils/agentMath.js";
import { num2, num3 } from "../utils/inventorySerialize.js";
import { itemSelect, orderSellCents, customComponentsCents } from "../utils/salesSerialize.js";
import { accountantAgentShippingSchema, accountantStatusSchema, extraDepositSchema, returnFlagSchema, shippingPriceSchema } from "../validators/agent.js";

// متابعة أوردرات المبيعات + حسابات الفتيات. للمحاسب (SALES_ACCOUNTANT) والإدارة.
// المحاسب هنا لا يعدّل محتوى الأوردر ولا ينفّذ مرتجعاً مخزنياً ولا يخصم مخزوناً: يغيّر الحالة (تم التنفيذ/شحن/تسليم) وعلامة المرتجع وسعر الشحن فقط.
export const accountingRouter = Router();
accountingRouter.use(requireAuth, requireRole("ADMIN", "MANAGER", "SALES_ACCOUNTANT"));

type Tx = Prisma.TransactionClient;
const idOf = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : "");

const include = {
  agent: { select: { id: true, name: true } },
  salesPage: { select: { id: true, name: true } },
  agentOrder: {
    select: {
      id: true,
      seq: true,
      status: true,
      customerName: true,
      customerPhone: true,
      customerAddress: true,
      customerGovernorate: true,
      customerArea: true,
      notes: true,
      shippingNotes: true,
      shippingPrice: true,
      exportedAt: true,
      createdAt: true,
      cancelReason: true,
      cancelledAt: true,
    },
  },
  // المكونات لحساب سعر الخروج من المخزون؛ وبند البوكس لحساب سعر الخروج من الفتاة — بلا كشف أسعار المخزون أو تكاليفه للمحاسب
  lines: {
    select: {
      id: true,
      productName: true,
      quantity: true,
      boxPrice: true,
      components: { include: { item: { select: itemSelect } }, orderBy: { id: "asc" } },
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.SalesOrderInclude;
type Row = Prisma.SalesOrderGetPayload<{ include: typeof include }>;

const FOLLOW_STATUSES = ["EXECUTED", "SHIPPED", "DELIVERED", "RETURNED"] as const;

/** سعر الخروج للأوردر بالقروش: إن أدخلت الفتاة سعر البوكس يُحسب من سعرها، وإلا يتبع سعر الخروج من المخزون + المحتوى الإضافي */
function orderExitCents(o: Pick<Row, "lines">) {
  if (o.lines.some((l) => l.boxPrice !== null)) {
    return o.lines.reduce(
      (acc, l) => acc + (l.boxPrice !== null ? l.quantity * toCents(l.boxPrice) : orderSellCents([l]) + customComponentsCents([l])),
      0
    );
  }
  return orderSellCents(o.lines) + customComponentsCents(o.lines);
}

const rowOf = (o: Row): AccountingRow => ({
  agentStatus: (o.agentOrder?.status ?? "EXPORTED") as AccountingRow["agentStatus"],
  salesStatus: o.status,
  returnFlagged: o.returnFlagged,
  sellCents: orderSellCents(o.lines),
  exitCents: orderExitCents(o),
  shippingCents: toCents(o.shippingPrice),
});

function serialize(o: Row) {
  const invCents = orderSellCents(o.lines);
  const exitCents = orderExitCents(o);
  const shipCents = toCents(o.shippingPrice);
  const depositCents = toCents(o.deposit);
  const extraDepositCents = toCents(o.extraDeposit);
  const totalDepositCents = depositCents + extraDepositCents;
  return {
    id: o.id,
    waybill: o.waybill,
    boxName: o.lines.map((l) => (l.quantity > 1 ? `${l.productName} × ${l.quantity}` : l.productName)).join("، "),
    agentId: o.agentId,
    agentName: o.agent?.name ?? "",
    // أوردر يدوي من صفحة المبيعات (بلا فتاة) أم أوردر فتاة مصدَّر
    source: o.agentId ? ("AGENT" as const) : ("MANUAL" as const),
    closerName: o.closerName,
    date: o.date,
    salesPageId: o.salesPageId ?? null,
    salesPageName: o.salesPage?.name ?? null,
    customerName: o.agentOrder?.customerName ?? "",
    customerPhone: o.agentOrder?.customerPhone ?? "",
    customerAddress: o.agentOrder?.customerAddress ?? "",
    customerGovernorate: o.agentOrder?.customerGovernorate ?? "",
    customerArea: o.agentOrder?.customerArea ?? "",
    notes: o.agentOrder ? o.agentOrder.notes : o.notes || "",
    shippingNotes: o.agentOrder?.shippingNotes ?? "",
    lines: o.lines.map((l) => ({
      id: l.id,
      productName: l.productName,
      quantity: l.quantity,
      boxPrice: l.boxPrice === null ? null : Number(l.boxPrice.toString()),
      lineTotal: l.boxPrice === null ? null : fromCents(l.quantity * toCents(l.boxPrice)),
      components: l.components.map((c) => {
        if (!c.itemId || !c.item) {
          return {
            id: c.id,
            itemId: null,
            itemName: c.customName ?? "محتوى إضافي",
            unit: "قطعة",
            quantity: num3(c.quantity),
            isCustom: true,
            customPrice: c.customPrice === null ? null : Number(c.customPrice.toString()),
          };
        }
        return {
          id: c.id,
          itemId: c.itemId,
          itemName: c.item.name,
          unit: c.item.unit,
          quantity: num3(c.quantity),
          isCustom: false,
        };
      }),
    })),
    sellPrice: fromCents(exitCents),
    inventorySellPrice: fromCents(invCents),
    shippingPrice: o.shippingPrice === null ? null : Number(o.shippingPrice.toString()),
    agentShippingPrice: o.agentOrder?.shippingPrice == null ? null : Number(o.agentOrder.shippingPrice.toString()),
    deposit: num2(o.deposit),
    extraDeposit: num2(o.extraDeposit),
    totalDeposit: fromCents(totalDepositCents),
    remainingTotal: fromCents(Math.max(0, exitCents + shipCents - totalDepositCents)),
    totalQuantity: o.lines.reduce((acc, l) => acc + l.quantity, 0),
    status: o.status,
    returnFlagged: o.returnFlagged,
    returnFlaggedAt: o.returnFlaggedAt?.toISOString() ?? null,
    cancelled: o.agentOrder?.status === "CANCELLED" || o.cancelledAt != null,
    cancelReason: o.agentOrder?.cancelReason ?? o.cancelReason ?? null,
    createdAt: (o.agentOrder?.createdAt ?? o.createdAt).toISOString(),
    exportedAt: o.agentOrder?.exportedAt?.toISOString() ?? null,
    shippedAt: o.shippedAt?.toISOString() ?? null,
    deliveredAt: o.deliveredAt?.toISOString() ?? null,
    // هل يدخل في حساب المستحقات حالياً؟ (مسلَّم وغير مرتجع وغير ملغي)
    counted: o.agentId != null && matchesBucket(rowOf(o), "delivered"),
  };
}

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const dateFilter = (q: Record<string, unknown>) => {
  const from = typeof q.from === "string" && dateRe.test(q.from) ? q.from : undefined;
  const to = typeof q.to === "string" && dateRe.test(q.to) ? q.to : undefined;
  return from || to ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {};
};

/**
 * مسح كل أوردرات الفتيات المصدَّرة (بما فيها الملغاة) المطابقة للفلتر على دفعات (cursor)، بلا حدّ صامت.
 * الحسابات والعدّادات تُبنى على كل السجلات؛ لا نحتفظ إلا بما تحتاجه كل دالة (صفوف خفيفة).
 */
const SCAN_BATCH = 1000;
async function scanAgentRows(where: Prisma.SalesOrderWhereInput, visit: (o: Row) => void, scope: "agent" | "all" = "agent") {
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma().salesOrder.findMany({
      // الحسابات والعدّادات: أوردرات الفتيات فقط. صفحة المتابعة (scope = all): كل الأوردرات بما فيها اليدوية.
      where: scope === "agent" ? { agentId: { not: null }, agentOrder: { isNot: null }, ...where } : where,
      include,
      orderBy: [{ date: "desc" }, { waybill: "desc" }, { id: "desc" }],
      take: SCAN_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const o of batch) visit(o);
    if (batch.length < SCAN_BATCH) return;
    cursor = batch[batch.length - 1].id;
  }
}

/** صفوف الحساب الخفيفة لكل الأوردرات المطابقة (بدون حد) */
async function loadAccountingRows(where: Prisma.SalesOrderWhereInput) {
  const out: { agentId: string; row: AccountingRow }[] = [];
  await scanAgentRows(where, (o) => out.push({ agentId: o.agentId!, row: rowOf(o) }));
  return out;
}

/** الحد الأقصى للصفحة في قوائم المتابعة وتفاصيل الفتاة */
const LIST_LIMIT = 500;

// يعمل على أوردرات الفتيات المصدَّرة والمرسلة للمحاسب (أو المشحونة/المسلَّمة/المرتجعة) وعلى الأوردرات اليدوية؛ المرفوض: الملغي أو ما لم يُرسَل من مشرفة الفتيات.
async function lockAgentOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
  const o = await tx.salesOrder.findFirst({ where: { id }, include });
  if (!o) throw notFound("الأوردر غير موجود");
  if (o.cancelledAt || (o.agentOrder && o.agentOrder.status !== "EXPORTED")) throw conflict("هذا الأوردر ملغي ولا يمكن تعديل حالته");
  if (
    o.source === "AGENT" &&
    o.sentToAccountantAt === null &&
    o.status !== "SHIPPED" &&
    o.status !== "DELIVERED" &&
    o.status !== "RETURNED"
  ) {
    throw conflict("هذا الأوردر لم يُرسَل إلى المحاسب من مشرفة الفتيات بعد");
  }
  return o;
}

// ===== صفحة «متابعة أوردرات المبيعات» =====
accountingRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const agentId = typeof req.query.agentId === "string" ? idOf(req.query.agentId) : "";
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const statusQ = typeof req.query.status === "string" ? req.query.status : "";
    const salesPageQ = typeof req.query.salesPageId === "string" ? req.query.salesPageId.trim() : "";
    // الأوردرات اليدوية، أو أوردرات الفتيات المصدَّرة التي أرسلتها مشرفة الفتيات للمحاسب (أو دخلت الشحن/التسليم/المرتجع بالفعل)
    const and: Prisma.SalesOrderWhereInput[] = [
      { OR: [{ agentOrder: { is: null } }, { agentOrder: { is: { status: "EXPORTED" } } }] },
      {
        OR: [
          { source: "MANUAL" },
          { agentOrder: { is: null } },
          { sentToAccountantAt: { not: null } },
          { status: { in: ["SHIPPED", "DELIVERED", "RETURNED"] } },
        ],
      },
    ];
    if (q) {
      and.push({
        OR: [
          { waybill: { contains: q, mode: "insensitive" } },
          { closerName: { contains: q, mode: "insensitive" } },
          { agent: { name: { contains: q, mode: "insensitive" as const } } },
          { agentOrder: { is: { customerName: { contains: q, mode: "insensitive" as const } } } },
          { agentOrder: { is: { customerPhone: { contains: q, mode: "insensitive" as const } } } },
        ],
      });
    }
    const rawLimit = Number(req.query.limit);
    const rawOffset = Number(req.query.offset);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, LIST_LIMIT) : LIST_LIMIT;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const validStatus = (FOLLOW_STATUSES as readonly string[]).includes(statusQ)
      ? (statusQ as (typeof FOLLOW_STATUSES)[number])
      : null;
    const baseWhere: Prisma.SalesOrderWhereInput = {
      status: { in: [...FOLLOW_STATUSES] },
      cancelledAt: null,
      AND: and,
      ...(agentId ? { agentId } : {}),
      ...(salesPageQ === "unassigned" ? { salesPageId: null } : salesPageQ ? { salesPageId: idOf(salesPageQ) || "__none__" } : {}),
      ...dateFilter(req.query),
    };
    const filteredWhere: Prisma.SalesOrderWhereInput = {
      ...baseWhere,
      status: { in: validStatus ? [validStatus] : [...FOLLOW_STATUSES] },
    };
    const [rows, grouped] = await Promise.all([
      prisma().salesOrder.findMany({
        where: filteredWhere,
        include,
        orderBy: [{ date: "desc" }, { waybill: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      }),
      prisma().salesOrder.groupBy({ by: ["status"], where: baseWhere, _count: { _all: true } }),
    ]);
    const counts = { all: 0, EXECUTED: 0, SHIPPED: 0, DELIVERED: 0, RETURNED: 0 };
    for (const g of grouped) {
      if (g.status in counts) counts[g.status as (typeof FOLLOW_STATUSES)[number]] = g._count._all;
      counts.all += g._count._all;
    }
    const total = validStatus ? counts[validStatus] : counts.all;
    res.json({
      orders: rows.map(serialize),
      total,
      hasMore: offset + rows.length < total,
      counts,
    });
  })
);

const monthRe = /^(\d{4})-(\d{2})$/;

// تصدير كل الأوردرات المسجلة/المصدَّرة خلال يوم أو شهر محدد لملف Excel (بجميع الحالات بما فيها مسجّل وملغي، باستثناء مسودات الفتيات غير المصدَّرة فقط)
accountingRouter.get(
  "/orders/export",
  asyncHandler(async (req, res) => {
    const mode = req.query.mode === "day" || req.query.mode === "month" ? req.query.mode : "";
    if (!mode) throw badRequest("حدّد نوع التصدير: يوم (day) أو شهر (month)");
    const rawDate = typeof req.query.date === "string" ? req.query.date.trim() : "";
    let from = "";
    let to = "";
    if (mode === "day") {
      if (!dateRe.test(rawDate)) throw badRequest("صيغة اليوم غير صالحة (YYYY-MM-DD)");
      from = rawDate;
      to = rawDate;
    } else {
      const m = monthRe.exec(rawDate);
      const monthNum = m ? Number(m[2]) : 0;
      if (!m || monthNum < 1 || monthNum > 12) throw badRequest("صيغة الشهر غير صالحة (YYYY-MM)");
      const lastDay = new Date(Date.UTC(Number(m[1]), monthNum, 0)).getUTCDate();
      from = `${m[1]}-${m[2]}-01`;
      to = `${m[1]}-${m[2]}-${String(lastDay).padStart(2, "0")}`;
    }

    const agentId = typeof req.query.agentId === "string" ? idOf(req.query.agentId) : "";
    const salesPageQ = typeof req.query.salesPageId === "string" ? req.query.salesPageId.trim() : "";
    const rawStatusQ = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const EXPORT_ALLOWED_STATUSES = ["REGISTERED", "EXECUTED", "SHIPPED", "DELIVERED", "RETURNED"] as const;
    const requestedStatuses =
      rawStatusQ && rawStatusQ.toUpperCase() !== "ALL"
        ? rawStatusQ
            .split(",")
            .map((s) => s.trim().toUpperCase())
            .filter((s): s is (typeof EXPORT_ALLOWED_STATUSES)[number] => (EXPORT_ALLOWED_STATUSES as readonly string[]).includes(s))
        : [];
    const where: Prisma.SalesOrderWhereInput = {
      date: { gte: from, lte: to },
      ...(agentId ? { agentId } : {}),
      ...(salesPageQ === "unassigned" ? { salesPageId: null } : salesPageQ ? { salesPageId: idOf(salesPageQ) || "__none__" } : {}),
      ...(requestedStatuses.length > 0 ? { status: { in: requestedStatuses }, cancelledAt: null } : {}),
    };

    const collected: ReturnType<typeof serialize>[] = [];
    let cursor: string | undefined;
    for (;;) {
      const batch = await prisma().salesOrder.findMany({
        where,
        include,
        orderBy: [{ date: "asc" }, { waybill: "asc" }, { id: "asc" }],
        take: SCAN_BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const o of batch) collected.push(serialize(o));
      if (batch.length < SCAN_BATCH) break;
      cursor = batch[batch.length - 1].id;
    }

    res.json({ orders: collected, total: collected.length, mode, from, to });
  })
);

accountingRouter.patch(
  "/orders/:id/status",
  asyncHandler(async (req, res) => {
    const { status } = accountantStatusSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    const updated = await prisma().$transaction(async (tx) => {
      const o = await lockAgentOrder(tx, orderId);
      // التغيير بعد «تم التنفيذ» فقط (الخصم تم بالفعل). يمكن إعادة الأوردر من شحن/تسليم إلى «تم التنفيذ» عند الخطأ؛ لا خصم ولا إرجاع هنا إطلاقاً.
      if (!o.stockDeducted || !["EXECUTED", "SHIPPED", "DELIVERED"].includes(o.status)) {
        throw conflict("لا يمكن تغيير الحالة قبل «تم التنفيذ» أو بعد المرتجع");
      }
      if (o.status === status) return o; // إعادة الإرسال لا تكرر السجل
      await tx.salesOrder.update({
        where: { id: o.id },
        data: {
          status,
          ...(status === "EXECUTED"
            ? {
                shippedAt: null,
                deliveredAt: null,
                ...(o.source === "AGENT" && o.sentToAccountantAt === null ? { sentToAccountantAt: new Date() } : {}),
              }
            : status === "SHIPPED"
              ? { shippedAt: o.shippedAt ?? new Date(), deliveredAt: null }
              : { deliveredAt: new Date(), shippedAt: o.shippedAt ?? new Date() }),
        },
      });
      await tx.salesOrderStatusLog.create({ data: { orderId: o.id, event: "STATUS", fromValue: o.status, toValue: status, byId: req.user!.id } });
      return tx.salesOrder.findUniqueOrThrow({ where: { id: o.id }, include });
    });
    res.json({ order: serialize(updated) });
  })
);

// علامة مرتجع للمتابعة والحسابات فقط: لا تمس الحالة ولا المخزون
accountingRouter.patch(
  "/orders/:id/return-flag",
  asyncHandler(async (req, res) => {
    const { flagged } = returnFlagSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    const updated = await prisma().$transaction(async (tx) => {
      const o = await lockAgentOrder(tx, orderId);
      if (o.status === "RETURNED") throw conflict("الأوردر مسجل كمرتجع بالفعل");
      if (o.status === "REGISTERED") throw conflict("الأوردر لم يُنفَّذ بعد");
      if (o.returnFlagged === flagged) return o;
      await tx.salesOrder.update({ where: { id: o.id }, data: { returnFlagged: flagged, returnFlaggedAt: flagged ? new Date() : null } });
      await tx.salesOrderStatusLog.create({ data: { orderId: o.id, event: "RETURN_FLAG", fromValue: String(o.returnFlagged), toValue: String(flagged), byId: req.user!.id } });
      return tx.salesOrder.findUniqueOrThrow({ where: { id: o.id }, include });
    });
    res.json({ order: serialize(updated) });
  })
);

// سعر الشحن: يدخله المحاسب يدوياً (لا قيمة تلقائية)، ويُحفظ ويُعدَّل، ولا يدخل في عمولة الفتاة
accountingRouter.put(
  "/orders/:id/shipping",
  asyncHandler(async (req, res) => {
    const { shippingPrice } = shippingPriceSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    const updated = await prisma().$transaction(async (tx) => {
      const o = await lockAgentOrder(tx, orderId);
      if (o.status === "REGISTERED") throw badRequest("أدخل سعر الشحن بعد «تم التنفيذ»");
      const next = shippingPrice === null ? null : centsToDecimalString(toCents(shippingPrice));
      const before = o.shippingPrice === null ? null : o.shippingPrice.toFixed(2);
      if (before === next) return o;
      await tx.salesOrder.update({ where: { id: o.id }, data: { shippingPrice: next } });
      await tx.salesOrderStatusLog.create({ data: { orderId: o.id, event: "SHIPPING_PRICE", fromValue: before, toValue: next, byId: req.user!.id } });
      return tx.salesOrder.findUniqueOrThrow({ where: { id: o.id }, include });
    });
    res.json({ order: serialize(updated) });
  })
);

// سعر الشحن الثابت (40 / 70 / 120): يختاره المحاسب لأوردر فتاة لم تختره الفتاة، دون تغيير سعر الشحن اليدوي أو عمولة الفتاة
accountingRouter.put(
  "/orders/:id/agent-shipping",
  asyncHandler(async (req, res) => {
    const { shippingPrice } = accountantAgentShippingSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    const updated = await prisma().$transaction(async (tx) => {
      const o = await lockAgentOrder(tx, orderId);
      if (!o.agentOrder) throw badRequest("هذا الأوردر يدوي وليس له سجل فتاة");
      if (o.status === "REGISTERED") throw badRequest("حدّد سعر الشحن الثابت بعد «تم التنفيذ»");
      if (o.agentOrder.shippingPrice !== null) {
        throw conflict("تم تحديد سعر الشحن الثابت لهذا الأوردر بالفعل");
      }
      const next = centsToDecimalString(toCents(shippingPrice));
      await tx.agentOrder.update({ where: { id: o.agentOrder.id }, data: { shippingPrice: next } });
      await tx.salesOrderStatusLog.create({
        data: { orderId: o.id, event: "AGENT_SHIPPING_PRICE", fromValue: null, toValue: next, byId: req.user!.id },
      });
      return tx.salesOrder.findUniqueOrThrow({ where: { id: o.id }, include });
    });
    res.json({ order: serialize(updated) });
  })
);

// عربون إضافي من المحاسب: يُضاف إلى عربون الفتاة ويُخصم من «المتبقي» في الفاتورة وExcel دون المساس بعمولات الفتاة أو الحسابات العامة
accountingRouter.put(
  "/orders/:id/deposit",
  asyncHandler(async (req, res) => {
    const { extraDeposit } = extraDepositSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    const updated = await prisma().$transaction(async (tx) => {
      const o = await lockAgentOrder(tx, orderId);
      if (o.status === "REGISTERED") throw badRequest("أدخل العربون الإضافي بعد «تم التنفيذ»");
      const next = extraDeposit === null ? "0.00" : centsToDecimalString(toCents(extraDeposit));
      const before = o.extraDeposit.toFixed(2);
      if (before === next) return o;
      await tx.salesOrder.update({ where: { id: o.id }, data: { extraDeposit: next } });
      await tx.salesOrderStatusLog.create({ data: { orderId: o.id, event: "EXTRA_DEPOSIT", fromValue: before, toValue: next, byId: req.user!.id } });
      return tx.salesOrder.findUniqueOrThrow({ where: { id: o.id }, include });
    });
    res.json({ order: serialize(updated) });
  })
);

accountingRouter.get(
  "/orders/:id/log",
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const exists = await prisma().salesOrder.findFirst({ where: { id }, select: { id: true } });
    if (!exists) throw notFound("الأوردر غير موجود");
    const logs = await prisma().salesOrderStatusLog.findMany({ where: { orderId: id }, orderBy: { createdAt: "asc" }, include: { by: { select: { name: true } } } });
    res.json({ logs: logs.map((l) => ({ id: l.id, event: l.event, from: l.fromValue, to: l.toValue, by: l.by.name, at: l.createdAt.toISOString() })) });
  })
);

// ===== حسابات الفتيات (المحاسب والإدارة) =====
async function agentSummaries(range: Record<string, unknown>) {
  const [drafts, unexpCancelled] = await Promise.all([
    prisma().agentOrder.groupBy({ by: ["agentId"], where: { status: "DRAFT", ...dateFilter(range) }, _count: { _all: true } }),
    prisma().agentOrder.groupBy({ by: ["agentId"], where: { status: "CANCELLED", salesOrderId: null, ...dateFilter(range) }, _count: { _all: true } }),
  ]);
  const draftBy = new Map(drafts.map((d) => [d.agentId, d._count._all]));
  const unexpCancelledBy = new Map(unexpCancelled.map((d) => [d.agentId, d._count._all]));
  const rows = await loadAccountingRows(dateFilter(range));
  const byAgent = new Map<string, AccountingRow[]>();
  for (const r of rows) {
    const list = byAgent.get(r.agentId);
    if (list) list.push(r.row);
    else byAgent.set(r.agentId, [r.row]);
  }
  // يشمل كل فتيات المبيعات الحاليات + أي موظفة تغيّر دورها لاحقاً ولها أوردرات تاريخية حتى يبقى المجموع مطابقاً للحسابات العامة
  const historicalIds = [...new Set([...byAgent.keys(), ...draftBy.keys(), ...unexpCancelledBy.keys()])];
  const agents = await prisma().user.findMany({
    where: historicalIds.length > 0 ? { OR: [{ role: "SALES_AGENT" }, { id: { in: historicalIds } }] } : { role: "SALES_AGENT" },
    orderBy: { name: "asc" },
    select: { id: true, name: true, isActive: true, agentProfile: { select: { prefix: true } } },
  });
  const perAgent = agents.map((a) => {
    const s = summarize(byAgent.get(a.id) ?? []);
    const unexported = draftBy.get(a.id) ?? 0;
    const unexpCan = unexpCancelledBy.get(a.id) ?? 0;
    return {
      agentId: a.id,
      agentName: a.name,
      isActive: a.isActive,
      prefix: a.agentProfile?.prefix ?? null,
      ...s,
      cancelled: s.cancelled + unexpCan,
      unexported,
      total: s.total + unexported + unexpCan,
    };
  });
  return perAgent;
}

accountingRouter.get(
  "/agents",
  asyncHandler(async (req, res) => {
    const rows = await agentSummaries(req.query);
    const cents = (k: "deliveredSales" | "fixedFee" | "commission" | "totalDue") => fromCents(rows.reduce((a, r) => a + toCents(r[k]), 0));
    const totals = {
      total: rows.reduce((a, r) => a + r.total, 0),
      delivered: rows.reduce((a, r) => a + r.delivered, 0),
      shipped: rows.reduce((a, r) => a + r.shipped, 0),
      returned: rows.reduce((a, r) => a + r.returned, 0),
      cancelled: rows.reduce((a, r) => a + r.cancelled, 0),
      deliveredSales: cents("deliveredSales"),
      fixedFee: cents("fixedFee"),
      commission: cents("commission"),
      totalDue: cents("totalDue"),
    };
    res.json({ agents: rows, totals });
  })
);

accountingRouter.get(
  "/agents/:id",
  asyncHandler(async (req, res) => {
    const agentId = idOf(req.params.id);
    const agent = await prisma().user.findFirst({
      where: {
        id: agentId,
        OR: [{ role: "SALES_AGENT" }, { agentOrders: { some: {} } }, { salesOrdersOfAgent: { some: {} } }],
      },
      select: { id: true, name: true },
    });
    if (!agent) throw notFound("الفتاة غير موجودة");
    const bucketRaw = typeof req.query.bucket === "string" ? req.query.bucket : "all";
    const bucket: Bucket = (BUCKETS as readonly string[]).includes(bucketRaw) ? (bucketRaw as Bucket) : "all";
    const range = dateFilter(req.query);
    // المسودات والملغاة قبل التصدير تخضع لنفس فلتر الفترة الزمنية مثل بقية الحالات
    const [drafts, unexpCancelled] = await Promise.all([
      prisma().agentOrder.count({ where: { agentId, status: "DRAFT", ...range } }),
      prisma().agentOrder.count({ where: { agentId, status: "CANCELLED", salesOrderId: null, ...range } }),
    ]);
    // مسح واحد فقط يبني صفوف الملخص وقائمة الفئة المطلوبة معاً
    const rows: AccountingRow[] = [];
    const orders: ReturnType<typeof serialize>[] = [];
    let ordersTotal = 0;
    await scanAgentRows({ agentId, ...range }, (o) => {
      const r = rowOf(o);
      rows.push(r);
      if (bucket !== "draft" && matchesBucket(r, bucket)) {
        ordersTotal += 1;
        if (orders.length < LIST_LIMIT) orders.push(serialize(o));
      }
    });
    const summary = summarize(rows);
    res.json({
      agent,
      summary: { ...summary, unexported: drafts, cancelled: summary.cancelled + unexpCancelled, total: summary.total + drafts + unexpCancelled },
      orders: bucket === "draft" ? [] : orders,
      ordersTotal: bucket === "draft" ? drafts : ordersTotal,
      hasMore: bucket === "draft" ? false : ordersTotal > orders.length,
    });
  })
);

accountingRouter.get(
  "/pages",
  asyncHandler(async (_req, res) => {
    const pages = await prisma().salesPage.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, isActive: true },
    });
    res.json({ pages });
  })
);

accountingRouter.get(
  "/general",
  asyncHandler(async (req, res) => {
    const range = dateFilter(req.query);
    const salesPageParam = typeof req.query.salesPageId === "string" ? req.query.salesPageId.trim() : "";
    const [allPages, draftGroups, unexpCancelGroups] = await Promise.all([
      prisma().salesPage.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, isActive: true } }),
      prisma().agentOrder.groupBy({ by: ["salesPageId"], where: { status: "DRAFT", ...range }, _count: { _all: true } }),
      prisma().agentOrder.groupBy({ by: ["salesPageId"], where: { status: "CANCELLED", salesOrderId: null, ...range }, _count: { _all: true } }),
    ]);

    const allRows: AccountingRow[] = [];
    const rowsByPage = new Map<string | null, AccountingRow[]>();
    await scanAgentRows(range, (o) => {
      const row = rowOf(o);
      allRows.push(row);
      const key = o.salesPageId ?? null;
      const list = rowsByPage.get(key);
      if (list) list.push(row);
      else rowsByPage.set(key, [row]);
    });

    const draftsByPage = new Map<string | null, number>();
    let totalDrafts = 0;
    for (const d of draftGroups) {
      const k = d.salesPageId ?? null;
      draftsByPage.set(k, (draftsByPage.get(k) ?? 0) + d._count._all);
      totalDrafts += d._count._all;
    }

    const cancelledByPage = new Map<string | null, number>();
    let totalUnexpCancelled = 0;
    for (const c of unexpCancelGroups) {
      const k = c.salesPageId ?? null;
      cancelledByPage.set(k, (cancelledByPage.get(k) ?? 0) + c._count._all);
      totalUnexpCancelled += c._count._all;
    }

    const byPage: Array<{ pageId: string | null; pageName: string; isActive: boolean } & ReturnType<typeof generalAccounts>> = allPages.map((p) => ({
      pageId: p.id,
      pageName: p.name,
      isActive: p.isActive,
      ...generalAccounts(rowsByPage.get(p.id) ?? [], draftsByPage.get(p.id) ?? 0, cancelledByPage.get(p.id) ?? 0),
    }));

    const unassignedRows = rowsByPage.get(null) ?? [];
    const unassignedDrafts = draftsByPage.get(null) ?? 0;
    const unassignedCancelled = cancelledByPage.get(null) ?? 0;
    if (unassignedRows.length > 0 || unassignedDrafts > 0 || unassignedCancelled > 0) {
      byPage.push({
        pageId: null,
        pageName: "غير محددة",
        isActive: true,
        ...generalAccounts(unassignedRows, unassignedDrafts, unassignedCancelled),
      });
    }

    let general: ReturnType<typeof generalAccounts>;
    if (salesPageParam === "unassigned") {
      general = generalAccounts(unassignedRows, unassignedDrafts, unassignedCancelled);
    } else if (salesPageParam) {
      const pid = idOf(salesPageParam);
      general = pid ? generalAccounts(rowsByPage.get(pid) ?? [], draftsByPage.get(pid) ?? 0, cancelledByPage.get(pid) ?? 0) : generalAccounts([], 0, 0);
    } else {
      // «إجمالي الأوردرات» يشمل المسودات والملغاة قبل التصدير في كل الشاشات
      general = generalAccounts(allRows, totalDrafts, totalUnexpCancelled);
    }

    res.json({ general, byPage });
  })
);
