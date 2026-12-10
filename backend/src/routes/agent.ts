import { Router } from "express";
import type { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../db.js";
import { requireAuth, requireRole, requireStaff } from "../middleware/auth.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { workDateOf } from "../utils/attendance.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/httpError.js";
import { BUCKETS, WAYBILL_PREFIX_MULTIPLIER, calcAdjustedBoxPriceCents, centsToDecimalString, fromCents, matchesBucket, summarize, toCents, waybillNumber, waybillUpperBound, type AccountingRow, type Bucket } from "../utils/agentMath.js";
import { customComponentsCents, itemSelect, orderSellCents } from "../utils/salesSerialize.js";
import { num2, num3 } from "../utils/inventorySerialize.js";
import { cancelFlagSchema, cancelOrderSchema, createAgentOrderSchema, createSalesPageSchema, editFlagSchema, exportOrdersSchema, postponeOrderSchema, returnFlagSchema, sendToAccountantSchema, setPrefixSchema, updateAgentOrderSchema, updateSalesPageSchema } from "../validators/agent.js";

// نظام أوردرات الفتيات — مساحة الفتاة. كل استعلام هنا مقيَّد بـ agentId = المستخدم الحالي من التوكن (لا يُقبل معرّف فتاة من الجسم/المسار)،
// فأي أوردر لفتاة أخرى يردّ 404 ولا يُكشف وجوده.
const requireAgent = requireRole("SALES_AGENT");

export const agentRouter = Router();
agentRouter.use(requireAuth, requireAgent);

type Tx = Prisma.TransactionClient;
const idOf = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : "");

const lineInclude = {
  // محتويات البوكس المعدَّلة لهذا الأوردر؛ ومحتويات المنتج الثابت كاحتياطي للأسطر القديمة التي لا صفوف لها
  components: { include: { item: { select: itemSelect } }, orderBy: { id: "asc" } },
  product: { select: { components: { include: { item: { select: itemSelect } }, orderBy: { id: "asc" } } } },
} satisfies Prisma.AgentOrderLineInclude;

const agentOrderInclude = {
  lines: { orderBy: { id: "asc" }, include: lineInclude },
  salesPage: { select: { id: true, name: true } },
  // الأسطر والمكونات لحساب سعر الخروج وسعر المخزون تلقائياً (ثابت بعد التنفيذ، وحيّ قبله)
  salesOrder: {
    select: {
      id: true,
      status: true,
      returnFlagged: true,
      stockDeducted: true,
      cancelledAt: true,
      sentToAccountantAt: true,
      editFlagged: true,
      editNote: true,
      editFlaggedAt: true,
      cancelFlagged: true,
      cancelFlagReason: true,
      cancelFlaggedAt: true,
      shippedAt: true,
      lines: {
        select: {
          quantity: true,
          boxPrice: true,
          components: { include: { item: { select: itemSelect } } },
        },
      },
    },
  },
} satisfies Prisma.AgentOrderInclude;
type AgentOrderRow = Prisma.AgentOrderGetPayload<{ include: typeof agentOrderInclude }>;

type SalesLineLike = {
  quantity: number;
  boxPrice: { toString(): string } | null;
  components: (Parameters<typeof orderSellCents>[0][number]["components"][number] & { customPrice?: { toString(): string } | null })[];
};

type AccountingSourceRow = {
  status: AgentOrderRow["status"];
  sellPrice: AgentOrderRow["sellPrice"];
  salesOrder: {
    status: string;
    returnFlagged: boolean;
    lines: SalesLineLike[];
  } | null;
};

/** سعر الخروج من المخزون بالقروش (من مكونات المخزون) */
const agentSellCents = (o: AccountingSourceRow) => (o.salesOrder ? orderSellCents(o.salesOrder.lines) : toCents(o.sellPrice));

function exitCentsOfSalesLines(lines: SalesLineLike[]) {
  if (lines.some((l) => l.boxPrice !== null)) {
    return lines.reduce(
      (acc, l) => acc + (l.boxPrice !== null ? l.quantity * toCents(l.boxPrice) : orderSellCents([l]) + customComponentsCents([l])),
      0
    );
  }
  return orderSellCents(lines) + customComponentsCents(lines);
}

/** سعر الخروج الفعلي للأوردر بالقروش: إن وُجد boxPrice على البنود يُحسب منه، وإلا يتبع سعر المخزون */
const agentExitCents = (o: AccountingSourceRow) => (o.salesOrder ? exitCentsOfSalesLines(o.salesOrder.lines) : toCents(o.sellPrice));

type LineRow = AgentOrderRow["lines"][number];
/** محتويات البند الفعلية: المعدَّلة إن وُجدت، وإلا محتويات المنتج الثابت (أسطر أُنشئت قبل ميزة التعديل) */
const effectiveComponents = (l: LineRow) => (l.components.length > 0 ? l.components : (l.product?.components ?? []));

const todayLocal = () => workDateOf(new Date());

function isOrderPostponed(
  o: {
    status: string;
    postponedTo: string | null;
    salesOrder?: { status: string; stockDeducted: boolean; cancelledAt?: Date | null; sentToAccountantAt?: Date | null } | null;
  },
  today: string = todayLocal()
): boolean {
  if (!o.postponedTo || o.postponedTo <= today || o.status === "CANCELLED") return false;
  if (o.status === "DRAFT") return true;
  if (o.status === "EXPORTED") {
    return (
      !o.salesOrder ||
      (!o.salesOrder.cancelledAt &&
        !o.salesOrder.sentToAccountantAt &&
        (o.salesOrder.status === "REGISTERED" || o.salesOrder.status === "EXECUTED"))
    );
  }
  return false;
}

/** الفتاة ترى بيانات الفاتورة وأسعار البوكسات/الشحن/العربون التي أدخلتها فقط؛ لا ترى أسعار مكونات المخزون ولا التكاليف */
export function serializeAgentOrder(o: AgentOrderRow, today: string = todayLocal()) {
  const exitCents = agentExitCents(o);
  const shipCents = toCents(o.shippingPrice);
  const depositCents = toCents(o.deposit);
  const postponed = isOrderPostponed(o, today);
  return {
    id: o.id,
    seq: o.seq,
    waybill: o.waybill,
    date: o.date,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    customerAddress: o.customerAddress,
    customerGovernorate: o.customerGovernorate,
    customerArea: o.customerArea,
    notes: o.notes,
    shippingNotes: o.shippingNotes,
    salesPageId: o.salesPageId ?? null,
    salesPageName: o.salesPage?.name ?? null,
    postponedTo: postponed ? o.postponedTo : null,
    isPostponed: postponed,
    sellPrice: fromCents(exitCents),
    ...(o.shippingPrice !== null
      ? {
          shippingPrice: Number(o.shippingPrice.toString()),
          totalWithShipping: fromCents(exitCents + shipCents),
        }
      : {}),
    deposit: num2(o.deposit),
    remainingTotal: fromCents(Math.max(0, exitCents + shipCents - depositCents)),
    status: o.status,
    salesStatus: o.salesOrder?.status ?? null,
    returnFlagged: o.salesOrder?.returnFlagged ?? false,
    sentToAccountantAt: o.salesOrder?.sentToAccountantAt?.toISOString() ?? null,
    editFlagged: o.salesOrder?.editFlagged ?? false,
    editNote: o.salesOrder?.editNote ?? null,
    editFlaggedAt: o.salesOrder?.editFlaggedAt?.toISOString() ?? null,
    cancelFlagged: o.salesOrder?.cancelFlagged ?? false,
    cancelFlagReason: o.salesOrder?.cancelFlagReason ?? null,
    cancelFlaggedAt: o.salesOrder?.cancelFlaggedAt?.toISOString() ?? null,
    exportedAt: o.exportedAt?.toISOString() ?? null,
    shippedAt: o.salesOrder?.shippedAt?.toISOString() ?? null,
    cancelledAt: o.cancelledAt?.toISOString() ?? null,
    cancelReason: o.cancelReason,
    createdAt: o.createdAt.toISOString(),
    lines: o.lines.map((l) => {
      const bp = l.boxPrice === null ? null : Number(l.boxPrice.toString());
      return {
        id: l.id,
        productId: l.productId,
        productName: l.productName,
        quantity: l.quantity,
        ...(bp !== null ? { boxPrice: bp, lineTotal: fromCents(l.quantity * toCents(bp)) } : {}),
        // محتويات الوحدة الواحدة من البوكس (اسم وكمية فقط لمكونات المخزون، واسم وكمية وسعر اختياري للمحتوى الإضافي خارج المخزون)
        components: effectiveComponents(l).map((c) => {
          if (!c.itemId || !c.item) {
            const cp = "customPrice" in c && c.customPrice !== null && c.customPrice !== undefined ? Number(c.customPrice.toString()) : null;
            return {
              id: c.id,
              itemId: null,
              itemName: ("customName" in c ? c.customName : null) ?? "محتوى إضافي",
              unit: "قطعة",
              quantity: num3(c.quantity),
              isCustom: true,
              customPrice: cp,
            };
          }
          return {
            itemId: c.itemId,
            itemName: c.item.name,
            unit: c.item.unit,
            quantity: num3(c.quantity),
          };
        }),
      };
    }),
  };
}

export const toAccountingRow = (o: AccountingSourceRow): AccountingRow => ({
  agentStatus: o.status,
  salesStatus: (o.salesOrder?.status ?? null) as AccountingRow["salesStatus"],
  returnFlagged: o.salesOrder?.returnFlagged ?? false,
  sellCents: agentSellCents(o),
  exitCents: agentExitCents(o),
  shippingCents: 0, // سعر شحن المحاسبة يُحسب من جدول المبيعات لا من مساحة الفتاة
});

const ACCESSORIES_GROUP_KEY = "ACCESSORIES_GIFTS";
const agentItemSelect = {
  ...itemSelect,
  addPrice: true,
  removePrice: true,
  category: { select: { group: { select: { key: true } } } },
} as const;

async function loadActiveProducts(db: Pick<Tx, "salesProduct">, rawProductIds: string[]) {
  const productIds = [...new Set(rawProductIds)]; // نفس البوكس قد يظهر في أكثر من بند بمحتويات مختلفة
  const products =
    productIds.length === 0
      ? []
      : await db.salesProduct.findMany({ where: { id: { in: productIds } }, include: { components: { include: { item: { select: agentItemSelect } } } } });
  if (products.length !== productIds.length) throw notFound("أحد المنتجات غير موجود");
  for (const p of products) {
    if (!p.isActive) throw badRequest(`«${p.name}» غير مفعّل`);
    if (p.components.length === 0) throw badRequest(`«${p.name}» بلا محتويات`);
  }
  return new Map(products.map((p) => [p.id, p]));
}

type LoadedProducts = Awaited<ReturnType<typeof loadActiveProducts>>;
type ItemRow = Prisma.InventoryItemGetPayload<{ select: typeof agentItemSelect }>;
type ResolvedComponent =
  | { itemId: string; quantity: number | string }
  | { itemId: null; customName: string; quantity: number | string; customPrice: number | null };

interface ResolvedLine {
  productId: string;
  productName: string;
  quantity: number;
  boxPrice: number | null;
  /** كمية الوحدة الواحدة من كل صنف أو محتوى إضافي في هذا البوكس */
  components: ResolvedComponent[];
}
type ComponentInput =
  | { itemId: string; quantity: number }
  | { itemId: null; customName: string; quantity: number; customPrice: number | null };

interface LineInput {
  productId: string;
  quantity: number;
  boxPrice?: number | null;
  components?: ComponentInput[];
}

/** سعر بيع البنود بالقروش (إذا وُجد boxPrice يُؤخذ عن كل بوكس، وإلا من مكونات المخزون + أسعار المحتويات الإضافية) */
const resolvedExitCents = (lines: { quantity: number; boxPrice: number | null; components: ResolvedComponent[] }[], items: Map<string, ItemRow>) =>
  lines.reduce(
    (acc, l) =>
      acc +
      (l.boxPrice !== null
        ? l.quantity * toCents(l.boxPrice)
        : orderSellCents([
            {
              quantity: l.quantity,
              components: l.components
                .filter((c): c is { itemId: string; quantity: number | string } => c.itemId !== null)
                .map((c) => ({ id: c.itemId, itemId: c.itemId, quantity: c.quantity, item: items.get(c.itemId)! })),
            },
          ]) + customComponentsCents([{ quantity: l.quantity, components: l.components }])),
    0
  );

/**
 * يحوّل بنود الطلب إلى بنود جاهزة للحفظ:
 * - المنتج الثابت: المحتويات المرسلة (بما فيها أي محتوى إضافي خارج المخزون) بعد التحقق من أصناف المخزون، وإلا نسخة من المنتج الثابت.
 */
async function resolveLines(tx: Tx, products: LoadedProducts, input: LineInput[]) {
  const wanted = new Set<string>();
  for (const l of input) {
    const p = products.get(l.productId)!;
    // تحميل مكونات المنتج الثابت الأصلية ومكونات السطر المختارة معاً حتى لا يُفقد removePrice عند حذف صنف
    for (const c of p.components) wanted.add(c.itemId);
    if (l.components) {
      for (const c of l.components) if (c.itemId) wanted.add(c.itemId);
    }
  }
  const rows = wanted.size > 0 ? await tx.inventoryItem.findMany({ where: { id: { in: [...wanted] } }, select: agentItemSelect }) : [];
  const items = new Map(rows.map((i) => [i.id, i]));
  const adjustPrices = new Map(
    rows.map((i) => [i.id, { addPriceCents: toCents(i.addPrice), removePriceCents: toCents(i.removePrice) }])
  );
  const lines: ResolvedLine[] = input.map((l) => {
    const p = products.get(l.productId)!;
    const defaultItemIds = new Set(p.components.map((c) => c.itemId));
    const components: ResolvedComponent[] = l.components
      ? l.components.map((c) =>
          c.itemId !== null
            ? { itemId: c.itemId, quantity: c.quantity }
            : { itemId: null, customName: c.customName, quantity: c.quantity, customPrice: c.customPrice }
        )
      : p.components.map((c) => ({ itemId: c.itemId, quantity: c.quantity.toString() }));
    for (const c of components) {
      if (c.itemId === null) continue;
      const item = items.get(c.itemId);
      if (!item) throw notFound(`أحد أصناف «${p.name}» غير موجود`);
      // الأصناف المؤرشفة تُرفض فقط إذا أضافتها الفتاة؛ نسخة المنتج الثابت الأصلية تمر كما كانت
      if (l.components && !item.isActive) throw badRequest(`الصنف «${item.name}» غير مفعّل`);
      // إضافة أصناف جديدة من قِبل الفتاة مقتصرة على مجموعة «اكسسوارات وهدايا» فقط
      if (l.components && !defaultItemIds.has(c.itemId) && item.category.group?.key !== ACCESSORIES_GROUP_KEY) {
        throw badRequest(`يمكن إضافة أصناف الإكسسوارات والهدايا فقط؛ الصنف «${item.name}» ليس من الإكسسوارات`);
      }
    }
    let boxPrice: number | null;
    if (p.fixedPrice !== null) {
      // السعر الثابت مفعّل: السيرفر هو المرجع الوحيد ويتجاهل أي سعر مرسل من العميل
      const calc = calcAdjustedBoxPriceCents(toCents(p.fixedPrice), p.components, components, adjustPrices);
      boxPrice = fromCents(calc.unitCents);
    } else {
      boxPrice = l.boxPrice ?? null;
    }
    return { productId: p.id, productName: p.name, quantity: l.quantity, boxPrice, components };
  });
  return { lines, items, sellCents: resolvedExitCents(lines, items) };
}

const linesCreate = (lines: ResolvedLine[]) =>
  lines.map((l) => ({
    productId: l.productId,
    productName: l.productName,
    quantity: l.quantity,
    boxPrice: l.boxPrice === null ? null : centsToDecimalString(toCents(l.boxPrice)),
    components: {
      create: l.components.map((c) =>
        c.itemId !== null
          ? { itemId: c.itemId, quantity: c.quantity }
          : {
              itemId: null,
              customName: c.customName,
              customPrice: c.customPrice === null ? null : centsToDecimalString(toCents(c.customPrice)),
              quantity: c.quantity,
            }
      ),
    },
  }));

/** سعر الخروج للأوردر المحفوظ حالياً بالقروش (يدعم سعر البوكس المخصص أو التقدير التلقائي من المكونات + المحتوى الإضافي) */
const storedLinesExitCents = (lines: LineRow[]) =>
  lines.reduce((acc, l) => {
    const comps = effectiveComponents(l);
    return (
      acc +
      (l.boxPrice !== null
        ? l.quantity * toCents(l.boxPrice)
        : orderSellCents([{ quantity: l.quantity, components: comps }]) +
          customComponentsCents([{ quantity: l.quantity, components: comps }]))
    );
  }, 0);

async function getOwnOrder(agentId: string, rawId: unknown) {
  const o = await prisma().agentOrder.findFirst({ where: { id: idOf(rawId), agentId }, include: agentOrderInclude });
  if (!o) throw notFound("الأوردر غير موجود");
  return o;
}

async function lockOwnOrder(tx: Tx, agentId: string, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null; salesPageId: string | null }[]>`
    SELECT "id","status"::text AS "status","salesOrderId","salesPageId" FROM "AgentOrder" WHERE "id" = ${orderId} AND "agentId" = ${agentId} FOR UPDATE
  `;
  if (rows.length === 0) throw notFound("الأوردر غير موجود");
  return rows[0];
}

/** التحقق من اسم الصفحة (مصدر الأوردر): إجباري بمجرد وجود صفحة نشطة واحدة على الأقل */
async function validateOrderPage(tx: Tx, rawPageId: string | null | undefined, currentPageId?: string | null): Promise<string | null> {
  const activeCount = await tx.salesPage.count({ where: { isActive: true } });
  if (typeof rawPageId === "string") {
    const page = await tx.salesPage.findUnique({ where: { id: rawPageId }, select: { id: true, isActive: true } });
    if (!page) throw badRequest("الصفحة المختارة غير موجودة");
    if (!page.isActive && page.id !== currentPageId) throw badRequest("هذه الصفحة موقوفة حالياً ولا يمكن اختيارها");
    return page.id;
  }
  if (activeCount > 0) throw badRequest("اختيار اسم الصفحة إجباري");
  return null;
}

/** حجز رقم بوليصة: قفل صف عداد الفتاة، فحص النطاق، تخطّي أرقام استُخدمت يدوياً، ثم زيادة العداد. العداد لا ينقص أبداً. */
export async function allocateWaybill(tx: Tx, agentId: string) {
  const rows = await tx.$queryRaw<{ prefix: number; nextSeq: number }[]>`SELECT "prefix","nextSeq" FROM "SalesAgentProfile" WHERE "userId" = ${agentId} FOR UPDATE`;
  const profile = rows[0];
  if (!profile) throw badRequest("لم تحدد الإدارة Prefix لحسابك بعد. تواصل مع الإدارة.");
  const higher = await tx.salesAgentProfile.findFirst({ where: { prefix: { gt: profile.prefix } }, orderBy: { prefix: "asc" }, select: { prefix: true } });
  const upper = waybillUpperBound(profile.prefix, higher?.prefix ?? null);
  let seq = profile.nextSeq;
  for (let tries = 0; tries < 50; tries++, seq++) {
    const n = waybillNumber(profile.prefix, seq);
    if (n > upper) throw conflict("انتهى نطاق أرقام البوليصات المخصص لحسابك. تواصل مع الإدارة.");
    const taken = await tx.salesOrder.findFirst({ where: { waybill: String(n) }, select: { id: true } });
    if (taken) continue; // رقم مستخدم في أوردر يدوي قديم: نتخطاه ولا نعيد استخدامه
    await tx.salesAgentProfile.update({ where: { userId: agentId }, data: { nextSeq: seq + 1 } });
    return { seq, waybill: String(n) };
  }
  throw conflict("تعذّر حجز رقم بوليصة. حاول مرة أخرى.");
}

agentRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    const profile = await prisma().salesAgentProfile.findUnique({ where: { userId: req.user!.id } });
    res.json({ profile: profile ? { prefix: profile.prefix, nextSeq: profile.nextSeq } : null });
  })
);

// صفحات البيع المفعّلة للاختيار الإجباري في أوردر الفتاة (معرّف واسم فقط بلا أي مبالغ)
agentRouter.get(
  "/pages",
  asyncHandler(async (_req, res) => {
    const pages = await prisma().salesPage.findMany({
      where: { isActive: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true },
    });
    res.json({ pages });
  })
);

async function listAgentProducts() {
  const products = await prisma().salesProduct.findMany({
    where: { isActive: true, components: { some: {} } },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      fixedPrice: true,
      components: {
        orderBy: { id: "asc" },
        select: { itemId: true, quantity: true, item: { select: { name: true, unit: true, addPrice: true, removePrice: true, quantity: true } } },
      },
    },
  });
  return products.map((p) => ({
    id: p.id,
    name: p.name,
    fixedPrice: p.fixedPrice === null ? null : num2(p.fixedPrice),
    components: p.components.map((c) => ({
      itemId: c.itemId,
      itemName: c.item.name,
      unit: c.item.unit,
      quantity: num3(c.quantity),
      addPrice: num2(c.item.addPrice),
      removePrice: num2(c.item.removePrice),
      availableQty: num3(c.item.quantity),
    })),
  }));
}

async function listAgentItems() {
  const items = await prisma().inventoryItem.findMany({
    where: { isActive: true, category: { group: { key: ACCESSORIES_GROUP_KEY } } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, unit: true, addPrice: true, removePrice: true, quantity: true },
  });
  return items.map((i) => ({
    id: i.id,
    name: i.name,
    unit: i.unit,
    addPrice: num2(i.addPrice),
    removePrice: num2(i.removePrice),
    availableQty: num3(i.quantity),
  }));
}

// البوكسات المتاحة للاختيار: الاسم والسعر الثابت ومحتوياته (صنف + كمية + أسعار الإضافة والحذف + الرصيد المتاح)؛ بلا تكلفة ولا سعر مخزون
agentRouter.get(
  "/products",
  asyncHandler(async (_req, res) => {
    res.json({ products: await listAgentProducts() });
  })
);

// أصناف الإكسسوارات والهدايا المفعّلة فقط لإضافتها إلى محتويات بوكس (بلا تكلفة ولا سعر مخزون؛ تشمل الرصيد المتاح)
agentRouter.get(
  "/items",
  asyncHandler(async (_req, res) => {
    res.json({ items: await listAgentItems() });
  })
);

const postponedWhere = (today: string): Prisma.AgentOrderWhereInput => ({
  status: { not: "CANCELLED" },
  postponedTo: { gt: today },
  OR: [
    { status: "DRAFT" },
    {
      status: "EXPORTED",
      salesOrder: {
        is: {
          cancelledAt: null,
          sentToAccountantAt: null,
          status: { in: ["REGISTERED", "EXECUTED"] },
        },
      },
    },
  ],
});

function bucketWhere(bucket: Bucket, today: string): Prisma.AgentOrderWhereInput {
  switch (bucket) {
    case "all":
      return {};
    case "draft":
      return { status: "DRAFT", OR: [{ postponedTo: null }, { postponedTo: { lte: today } }] };
    case "postponed":
      return postponedWhere(today);
    case "exported":
      return {
        status: "EXPORTED",
        OR: [{ postponedTo: null }, { postponedTo: { lte: today } }, { salesOrder: { is: { status: { not: "REGISTERED" } } } }],
      };
    case "cancelled":
      return { status: "CANCELLED" };
    case "returned":
      return { status: "EXPORTED", salesOrder: { is: { OR: [{ status: "RETURNED" }, { returnFlagged: true }] } } };
    case "delivered":
      return { status: "EXPORTED", salesOrder: { is: { status: "DELIVERED", returnFlagged: false } } };
    case "shipped":
      return { status: "EXPORTED", salesOrder: { is: { status: "SHIPPED", returnFlagged: false } } };
    case "executed":
      return { status: "EXPORTED", salesOrder: { is: { status: { in: ["EXECUTED", "SHIPPED", "DELIVERED"] }, returnFlagged: false } } };
  }
}

const agentMonthRe = /^(\d{4})-(0[1-9]|1[0-2])$/;

agentRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const today = todayLocal();
    const bucketRaw = typeof req.query.bucket === "string" ? req.query.bucket : "all";
    const bucket: Bucket = (BUCKETS as readonly string[]).includes(bucketRaw) ? (bucketRaw as Bucket) : "all";
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const monthRaw = typeof req.query.month === "string" ? req.query.month.trim() : "";
    const monthMatch = agentMonthRe.exec(monthRaw);
    let monthRange: { gte: string; lte: string } | undefined;
    if (monthMatch) {
      const y = Number(monthMatch[1]);
      const m = Number(monthMatch[2]);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      monthRange = { gte: `${monthMatch[1]}-${monthMatch[2]}-01`, lte: `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}` };
    }
    const rawLimit = Number(req.query.limit);
    const rawOffset = Number(req.query.offset);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 1000) : 500;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const baseWhere: Prisma.AgentOrderWhereInput = {
      agentId: req.user!.id,
      ...(monthRange ? { date: monthRange } : {}),
      ...(q
        ? { OR: [{ waybill: { contains: q } }, { customerName: { contains: q, mode: "insensitive" as const } }, { customerPhone: { contains: q } }] }
        : {}),
    };
    const where: Prisma.AgentOrderWhereInput = {
      ...baseWhere,
      ...bucketWhere(bucket, today),
    };
    const [rows, total, monthRows, summaryRows] = await Promise.all([
      prisma().agentOrder.findMany({
        where,
        include: agentOrderInclude,
        orderBy: [{ date: "desc" }, { seq: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      }),
      prisma().agentOrder.count({ where }),
      prisma().$queryRaw<{ m: string }[]>`
        SELECT DISTINCT SUBSTRING("date", 1, 7) AS m FROM "AgentOrder" WHERE "agentId" = ${req.user!.id} ORDER BY m DESC
      `,
      prisma().agentOrder.findMany({
        where: baseWhere,
        select: {
          status: true,
          postponedTo: true,
          salesOrder: { select: { status: true, returnFlagged: true, stockDeducted: true, cancelledAt: true, sentToAccountantAt: true } },
        },
      }),
    ]);

    const counts: Record<Bucket, number> = {
      all: 0,
      draft: 0,
      postponed: 0,
      exported: 0,
      executed: 0,
      shipped: 0,
      delivered: 0,
      returned: 0,
      cancelled: 0,
    };
    for (const r of summaryRows) {
      const accRow: AccountingRow = {
        agentStatus: r.status,
        salesStatus: (r.salesOrder?.status ?? null) as AccountingRow["salesStatus"],
        returnFlagged: r.salesOrder?.returnFlagged ?? false,
        postponed: isOrderPostponed(r, today),
        sellCents: 0,
        shippingCents: 0,
      };
      for (const b of BUCKETS) {
        if (matchesBucket(accRow, b)) counts[b]++;
      }
    }

    const orders = rows.map((r) => serializeAgentOrder(r, today));
    res.json({
      orders,
      total,
      hasMore: offset + orders.length < total,
      months: monthRows.map((x) => x.m),
      counts,
    });
  })
);

agentRouter.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    const rows = await prisma().agentOrder.findMany({
      where: { agentId: req.user!.id },
      select: {
        status: true,
        sellPrice: true,
        salesOrder: {
          select: {
            status: true,
            returnFlagged: true,
            lines: {
              select: {
                quantity: true,
                boxPrice: true,
                components: {
                  select: {
                    id: true,
                    itemId: true,
                    customName: true,
                    customPrice: true,
                    quantity: true,
                    unitCostSnapshot: true,
                    unitSellSnapshot: true,
                    damaged: true,
                    item: { select: itemSelect },
                  },
                },
              },
            },
          },
        },
      },
    });
    res.json({ summary: summarize(rows.map(toAccountingRow)) });
  })
);

agentRouter.post(
  "/orders",
  asyncHandler(async (req, res) => {
    const body = createAgentOrderSchema.parse(req.body);
    const agentId = req.user!.id;
    const created = await prisma().$transaction(async (tx) => {
      const salesPageId = await validateOrderPage(tx, body.salesPageId);
      const products = await loadActiveProducts(
        tx,
        body.lines.map((l) => l.productId).filter((v): v is string => typeof v === "string" && v.length > 0)
      );
      const resolved = await resolveLines(tx, products, body.lines);
      const { seq, waybill } = await allocateWaybill(tx, agentId);
      return tx.agentOrder.create({
        data: {
          agentId,
          seq,
          waybill,
          date: body.date,
          customerName: body.customerName,
          customerPhone: body.customerPhone,
          customerAddress: body.customerAddress,
          customerGovernorate: body.customerGovernorate,
          customerArea: body.customerArea,
          notes: body.notes,
          shippingNotes: body.shippingNotes,
          salesPageId,
          sellPrice: centsToDecimalString(resolved.sellCents),
          deposit: centsToDecimalString(body.deposit ? toCents(body.deposit) : 0),
          ...(body.shippingPrice !== undefined
            ? { shippingPrice: body.shippingPrice === null ? null : centsToDecimalString(toCents(body.shippingPrice)) }
            : {}),
          lines: { create: linesCreate(resolved.lines) },
        },
        include: agentOrderInclude,
      });
    });
    res.status(201).json({ order: serializeAgentOrder(created) });
  })
);

/**
 * تعديل أوردر: الفتاة تعدّل المسودة (DRAFT) فقط، أما مشرف الفتيات/الإدارة فيمكنه أيضاً تعديل الأوردر المصدَّر ما دام في مرحلة «مسجل» قبل التنفيذ (مع مزامنة أوردر المبيعات).
 */
async function updateDraftAgentOrder(
  actorId: string,
  orderId: string,
  body: ReturnType<typeof updateAgentOrderSchema.parse>,
  restrictToAgentId?: string
) {
  return prisma().$transaction(async (tx) => {
    let locked: { id: string; status: string; salesPageId: string | null; salesOrderId?: string | null };
    if (restrictToAgentId) {
      locked = await lockOwnOrder(tx, restrictToAgentId, orderId);
    } else {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesPageId: string | null; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesPageId","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      if (rows.length === 0) throw notFound("الأوردر غير موجود");
      locked = rows[0];
    }
    if (locked.status === "CANCELLED") throw conflict("الأوردر ملغي ولا يمكن تعديله.");
    if (locked.status === "EXPORTED") {
      if (restrictToAgentId || !locked.salesOrderId) {
        throw conflict("لا يمكن تعديل أوردر بعد تصديره. يمكنك إلغاؤه مع ذكر السبب.");
      }
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({
        where: { id: locked.salesOrderId },
        select: { status: true, stockDeducted: true, cancelledAt: true },
      });
      if (!so || so.cancelledAt) throw conflict("هذا الأوردر ملغي ولا يمكن تعديله.");
      if (so.stockDeducted || so.status !== "REGISTERED") {
        throw conflict("تم تنفيذ هذا الأوردر في الإنتاج بالفعل؛ أضف «ملاحظة تعديل» ليعدّله فريق الإنتاج.");
      }
    } else if (locked.status !== "DRAFT") {
      throw conflict("لا يمكن تعديل هذا الأوردر.");
    }
    const nextSalesPageId = body.salesPageId !== undefined ? await validateOrderPage(tx, body.salesPageId, locked.salesPageId) : undefined;
    if (body.lines) {
      const products = await loadActiveProducts(
        tx,
        body.lines.map((l) => l.productId).filter((v): v is string => typeof v === "string" && v.length > 0)
      );
      const resolved = await resolveLines(tx, products, body.lines);
      await tx.agentOrderLine.deleteMany({ where: { orderId: locked.id } }); // المحتويات تُحذف معها (cascade)
      for (const l of linesCreate(resolved.lines)) await tx.agentOrderLine.create({ data: { orderId: locked.id, ...l } });
    }
    const updatedAgent = await tx.agentOrder.update({
      where: { id: locked.id },
      data: {
        ...(body.date !== undefined ? { date: body.date } : {}),
        ...(body.customerName !== undefined ? { customerName: body.customerName } : {}),
        ...(body.customerPhone !== undefined ? { customerPhone: body.customerPhone } : {}),
        ...(body.customerAddress !== undefined ? { customerAddress: body.customerAddress } : {}),
        ...(body.customerGovernorate !== undefined ? { customerGovernorate: body.customerGovernorate } : {}),
        ...(body.customerArea !== undefined ? { customerArea: body.customerArea } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.shippingNotes !== undefined ? { shippingNotes: body.shippingNotes } : {}),
        ...(nextSalesPageId !== undefined ? { salesPageId: nextSalesPageId } : {}),
        ...(body.shippingPrice !== undefined
          ? { shippingPrice: body.shippingPrice === null ? null : centsToDecimalString(toCents(body.shippingPrice)) }
          : {}),
        ...(body.deposit !== undefined
          ? { deposit: centsToDecimalString(body.deposit ? toCents(body.deposit) : 0) }
          : {}),
      },
      include: {
        agent: { select: { name: true } },
        lines: { orderBy: { id: "asc" }, include: lineInclude },
      },
    });
    const exitCents = storedLinesExitCents(updatedAgent.lines);
    const sellPriceStr = centsToDecimalString(exitCents);
    await tx.agentOrder.update({ where: { id: locked.id }, data: { sellPrice: sellPriceStr } });

    // مزامنة أوردر المبيعات الرئيسي إذا كان الأوردر مصدَّراً وما زال في مرحلة «مسجل» قبل التنفيذ
    if (locked.status === "EXPORTED" && locked.salesOrderId) {
      const customer = [updatedAgent.customerName, updatedAgent.customerPhone, updatedAgent.customerAddress].filter(Boolean).join(" — ");
      if (body.lines) {
        await tx.salesOrderLine.deleteMany({ where: { orderId: locked.salesOrderId } });
        for (const l of updatedAgent.lines) {
          await tx.salesOrderLine.create({
            data: {
              orderId: locked.salesOrderId,
              productId: l.productId,
              productName: l.productName,
              quantity: l.quantity,
              boxPrice: l.boxPrice,
              components: {
                create: effectiveComponents(l).map((c) => ({
                  itemId: c.itemId,
                  customName: "customName" in c ? c.customName : null,
                  customPrice: "customPrice" in c ? c.customPrice : null,
                  quantity: c.quantity,
                })),
              },
            },
          });
        }
      }
      await tx.salesOrder.update({
        where: { id: locked.salesOrderId },
        data: {
          ...(body.date !== undefined ? { date: body.date } : {}),
          notes: [customer ? `العميل: ${customer}` : "", updatedAgent.notes].filter(Boolean).join("\n"),
          ...(nextSalesPageId !== undefined ? { salesPageId: nextSalesPageId } : {}),
          agentSellPrice: sellPriceStr,
          ...(body.deposit !== undefined ? { deposit: updatedAgent.deposit } : {}),
          ...(body.shippingPrice !== undefined ? { shippingPrice: updatedAgent.shippingPrice } : {}),
        },
      });
      await tx.salesOrderStatusLog.create({
        data: { orderId: locked.salesOrderId, event: "SUPERVISOR_EDIT", fromValue: null, toValue: updatedAgent.waybill, byId: actorId },
      });
    }
    return locked.id;
  });
}

agentRouter.patch(
  "/orders/:id",
  asyncHandler(async (req, res) => {
    const body = updateAgentOrderSchema.parse(req.body);
    const agentId = req.user!.id;
    const own = await getOwnOrder(agentId, req.params.id);
    await updateDraftAgentOrder(agentId, own.id, body, agentId);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: own.id }, include: agentOrderInclude });
    res.json({ order: serializeAgentOrder(updated) });
  })
);

// حذف الأوردر غير متاح من حساب الفتاة؛ تُستخدم خاصية «إلغاء الأوردر» (مع ذكر السبب) حتى قبل التصدير، ويبقى الرقم مسجلاً ولا يُعاد استخدامه.
agentRouter.delete(
  "/orders/:id",
  asyncHandler(async (_req, _res) => {
    throw forbidden("حذف الأوردر غير متاح للفتاة؛ يمكنك استخدام «إلغاء الأوردر» مع ذكر السبب.");
  })
);

/** تصدير أوردر واحد داخل معاملة واحدة: قفل صفه، ثم إنشاء أوردر المبيعات وربطه. إعادة المحاولة لا تنشئ نسخة ثانية. */
async function exportAgentOrder(actorId: string, orderId: string, restrictToAgentId?: string) {
  return prisma().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; agentId: string; status: string }[]>`
      SELECT "id","agentId","status"::text AS "status" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked || (restrictToAgentId && locked.agentId !== restrictToAgentId)) throw notFound("الأوردر غير موجود");
    if (locked.status === "EXPORTED") return { id: orderId, result: "ALREADY_EXPORTED" as const };
    if (locked.status === "CANCELLED") return { id: orderId, result: "CANCELLED" as const };
    const order = await tx.agentOrder.findUniqueOrThrow({
      where: { id: orderId },
      include: {
        agent: { select: { id: true, name: true } },
        lines: { orderBy: { id: "asc" }, include: lineInclude },
      },
    });
    if (order.lines.length === 0) throw badRequest(`الأوردر ${order.waybill} بلا منتجات`);
    if (order.postponedTo && order.postponedTo > todayLocal()) {
      throw conflict(`الأوردر مؤجَّل حتى ${order.postponedTo} — ألغِ التأجيل أولاً للتصدير`);
    }
    const products = await loadActiveProducts(
      tx,
      order.lines.map((l) => l.productId).filter((v): v is string => v !== null)
    );
    if (order.lines.some((l) => l.productId === null)) {
      throw badRequest(`الأوردر ${order.waybill} يحتوي منتجاً لم يعد موجوداً`);
    }
    const dup = await tx.salesOrder.findFirst({ where: { waybill: { equals: order.waybill, mode: "insensitive" } }, select: { id: true } });
    if (dup) throw conflict(`رقم البوليصة ${order.waybill} مستخدم في أوردر آخر`);
    const exitCents = storedLinesExitCents(order.lines);
    const customer = [order.customerName, order.customerPhone, order.customerAddress].filter(Boolean).join(" — ");
    // عند التصدير يظهر الأوردر في الإنتاج (والحسابات لاحقاً) بتاريخ يوم التصدير نفسه، مع احتفاظ أوردر الفتاة بتاريخ تسجيله الأصلي
    const exportDate = todayLocal();
    const salesOrder = await tx.salesOrder.create({
      data: {
        date: exportDate,
        waybill: order.waybill,
        closerName: order.agent.name,
        notes: [customer ? `العميل: ${customer}` : "", order.notes].filter(Boolean).join("\n"),
        createdById: order.agentId,
        agentId: order.agentId,
        source: "AGENT",
        salesPageId: order.salesPageId,
        agentSellPrice: centsToDecimalString(exitCents),
        deposit: order.deposit,
        ...(order.shippingPrice !== null ? { shippingPrice: order.shippingPrice } : {}),
        lines: {
          create: order.lines.map((l) => {
            const p = products.get(l.productId!)!;
            // تُنسخ محتويات البوكس كما عدّلتها الفتاة (بما في ذلك المحتويات الإضافية خارج المخزون)
            return {
              productId: p.id,
              productName: p.name,
              quantity: l.quantity,
              boxPrice: l.boxPrice,
              components: {
                create: effectiveComponents(l).map((c) => ({
                  itemId: c.itemId,
                  customName: "customName" in c ? c.customName : null,
                  customPrice: "customPrice" in c ? c.customPrice : null,
                  quantity: c.quantity,
                })),
              },
            };
          }),
        },
      },
    });
    await tx.agentOrder.update({
      where: { id: orderId },
      data: {
        status: "EXPORTED",
        exportedAt: new Date(),
        exportedById: actorId,
        salesOrderId: salesOrder.id,
        sellPrice: centsToDecimalString(exitCents),
        postponedTo: null,
        postponedAt: null,
        postponedById: null,
      },
    });
    await tx.salesOrderStatusLog.create({ data: { orderId: salesOrder.id, event: "EXPORT", fromValue: null, toValue: order.waybill, byId: actorId } });
    return { id: orderId, result: "EXPORTED" as const };
  });
}

// تصدير أوردرات الفتاة إلى الإنتاج (مسموح للفتاة لأوردراتها غير المؤجَّلة وكذلك لمشرفة الفتيات/الإدارة)
agentRouter.post(
  "/orders/export",
  asyncHandler(async (req, res) => {
    const body = exportOrdersSchema.parse(req.body);
    const ids = [...new Set(body.ids)];
    const agentId = req.user!.id;
    const results: { id: string; result: "EXPORTED" | "ALREADY_EXPORTED" | "CANCELLED" | "ERROR"; message?: string }[] = [];
    for (const id of ids) {
      try {
        results.push(await exportAgentOrder(agentId, id, agentId));
      } catch (e) {
        results.push({ id, result: "ERROR", message: e instanceof Error ? e.message : "تعذّر التصدير" });
      }
    }
    const fresh = await prisma().agentOrder.findMany({ where: { id: { in: ids }, agentId }, include: agentOrderInclude });
    res.json({ results, orders: fresh.map((r) => serializeAgentOrder(r)) });
  })
);

/**
 * إلغاء أوردر قبل التنفيذ (سواء كان غير مصدَّر `DRAFT` أو مصدَّراً في مرحلة `REGISTERED`) مع مزامنة أوردر المبيعات وسجل الحالات إن وُجد.
 * عند تمرير restrictToAgentId يُقفل الأوردر للفتاة صاحبته فقط.
 */
async function cancelAgentOrder(actorId: string, orderId: string, reason: string, restrictToAgentId?: string) {
  return prisma().$transaction(async (tx) => {
    let locked: { id: string; status: string; salesOrderId: string | null };
    if (restrictToAgentId) {
      locked = await lockOwnOrder(tx, restrictToAgentId, orderId);
    } else {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      if (rows.length === 0) throw notFound("الأوردر غير موجود");
      locked = rows[0];
    }
    if (locked.status === "CANCELLED") throw conflict("الأوردر ملغي بالفعل");
    const now = new Date();
    // مزامنة أوردر المبيعات الرئيسي في نفس المعاملة إذا كان الأوردر مصدَّراً بناءً على locked.salesOrderId المقروء بعد القفل
    if (locked.salesOrderId) {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({ where: { id: locked.salesOrderId }, select: { status: true, stockDeducted: true } });
      if (so && (so.stockDeducted || so.status !== "REGISTERED")) {
        throw conflict("لا يمكن إلغاء أوردر بعد تنفيذه أو شحنه أو تسليمه. تواصل مع المشرف أو الإدارة لتسجيل مرتجع.");
      }
      await tx.salesOrder.update({
        where: { id: locked.salesOrderId },
        data: { cancelledAt: now, cancelReason: reason, cancelledById: actorId, postponedTo: null, postponedAt: null, postponedById: null },
      });
      await tx.salesOrderStatusLog.create({ data: { orderId: locked.salesOrderId, event: "CANCEL", fromValue: null, toValue: reason.slice(0, 200), byId: actorId } });
    }
    await tx.agentOrder.update({
      where: { id: locked.id },
      data: { status: "CANCELLED", cancelledAt: now, cancelReason: reason, cancelledById: actorId, postponedTo: null, postponedAt: null, postponedById: null },
    });
    return locked.id;
  });
}

/** تأجيل أوردر (غير مصدَّر أو مصدَّر قبل التنفيذ فقط) أو إلغاء تأجيله. */
async function postponeAgentOrder(actorId: string, orderId: string, postponedTo: string | null, restrictToAgentId?: string) {
  const today = todayLocal();
  if (postponedTo !== null && postponedTo <= today) {
    throw badRequest("تاريخ التأجيل يجب أن يكون بعد تاريخ اليوم");
  }
  return prisma().$transaction(async (tx) => {
    let locked: { id: string; status: string; salesOrderId: string | null };
    if (restrictToAgentId) {
      locked = await lockOwnOrder(tx, restrictToAgentId, orderId);
    } else {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      if (rows.length === 0) throw notFound("الأوردر غير موجود");
      locked = rows[0];
    }
    if (locked.status === "CANCELLED") throw conflict("لا يمكن تأجيل أوردر ملغي");
    const now = new Date();
    const postponeData = {
      postponedTo,
      postponedAt: postponedTo ? now : null,
      postponedById: postponedTo ? actorId : null,
    };
    if (locked.salesOrderId) {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({
        where: { id: locked.salesOrderId },
        select: { status: true, stockDeducted: true, cancelledAt: true, postponedTo: true, sentToAccountantAt: true },
      });
      if (so?.cancelledAt) throw conflict("لا يمكن تأجيل أوردر ملغي");
      if (so) {
        if (restrictToAgentId && (so.stockDeducted || so.status !== "REGISTERED")) {
          throw conflict("لا يمكن تأجيل أوردر بعد تنفيذه أو شحنه أو تسليمه");
        }
        if (so.sentToAccountantAt !== null || so.status === "SHIPPED" || so.status === "DELIVERED" || so.status === "RETURNED") {
          throw conflict("لا يمكن تأجيل أوردر بعد إرساله للمحاسب أو شحنه أو تسليمه");
        }
      }
      await tx.salesOrder.update({ where: { id: locked.salesOrderId }, data: postponeData });
      await tx.salesOrderStatusLog.create({
        data: {
          orderId: locked.salesOrderId,
          event: postponedTo ? "POSTPONE" : "POSTPONE_CLEAR",
          fromValue: so?.postponedTo ?? null,
          toValue: postponedTo,
          byId: actorId,
        },
      });
    }
    await tx.agentOrder.update({ where: { id: locked.id }, data: postponeData });
    return locked.id;
  });
}

// تأجيل أوردر (أو إلغاء التأجيل بـ postponedTo: null) قبل التنفيذ: للفتاة على أوردراتها فقط
agentRouter.post(
  "/orders/:id/postpone",
  asyncHandler(async (req, res) => {
    const body = postponeOrderSchema.parse(req.body);
    const agentId = req.user!.id;
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const updatedId = await postponeAgentOrder(agentId, orderId, body.postponedTo, agentId);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: updatedId }, include: agentOrderInclude });
    res.json({ order: serializeAgentOrder(updated) });
  })
);

// إلغاء قبل التنفيذ (قبل التصدير أو بعده): سبب إلزامي + تأكيد، يُحفظ السجل ويبقى الأوردر ورقم بوليصته. بعد التنفيذ يُعالج عبر المرتجع من المشرف/الإدارة.
agentRouter.post(
  "/orders/:id/cancel",
  asyncHandler(async (req, res) => {
    const body = cancelOrderSchema.parse(req.body);
    const agentId = req.user!.id;
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const cancelledId = await cancelAgentOrder(agentId, orderId, body.reason, agentId);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: cancelledId }, include: agentOrderInclude });
    res.json({ order: serializeAgentOrder(updated) });
  })
);

// ===== إدارة Prefix الفتيات (الإدارة ومشرف الفتيات) =====
export const salesAgentsAdminRouter = Router();
salesAgentsAdminRouter.use(requireAuth, requireRole("ADMIN", "MANAGER", "SALES_AGENT_SUPERVISOR"));

salesAgentsAdminRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const users = await prisma().user.findMany({
      where: { role: "SALES_AGENT" },
      orderBy: { name: "asc" },
      select: { id: true, name: true, username: true, isActive: true, agentProfile: { select: { prefix: true, nextSeq: true } } },
    });
    const prefixes = (await prisma().salesAgentProfile.findMany({ select: { prefix: true }, orderBy: { prefix: "asc" } })).map((p) => p.prefix);
    const withOrders = new Set((await prisma().agentOrder.groupBy({ by: ["agentId"] })).map((g) => g.agentId));
    res.json({
      agents: users.map((u) => {
        const higher = u.agentProfile ? prefixes.find((p) => p > u.agentProfile!.prefix) ?? null : null;
        return {
          id: u.id,
          name: u.name,
          username: u.username,
          isActive: u.isActive,
          prefix: u.agentProfile?.prefix ?? null,
          nextSeq: u.agentProfile?.nextSeq ?? null,
          hasOrders: withOrders.has(u.id),
          nextWaybill: u.agentProfile ? waybillNumber(u.agentProfile.prefix, u.agentProfile.nextSeq) : null,
          maxWaybill: u.agentProfile ? (higher === null ? null : waybillUpperBound(u.agentProfile.prefix, higher)) : null,
        };
      }),
    });
  })
);

// تحديد/تعديل Prefix ورقم البدء. لا يتغيران بعد إنشاء أي أوردر بهذا الحساب (حتى لا تتأثر الأرقام القديمة)، ولا يتعارض النطاق مع فتاة أخرى.
salesAgentsAdminRouter.put(
  "/:userId/prefix",
  asyncHandler(async (req, res) => {
    const { prefix, startSeq } = setPrefixSchema.parse(req.body);
    const userId = idOf(req.params.userId);
    const profile = await prisma().$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
      if (!user || user.role !== "SALES_AGENT") throw notFound("حساب الفتاة غير موجود");
      // قفل جدول البروفايلات لمنع سباق إنشاء Prefixes متداخلة بالتزامن
      await tx.$executeRaw`LOCK TABLE "SalesAgentProfile" IN SHARE ROW EXCLUSIVE MODE`;
      const current = await tx.salesAgentProfile.findUnique({ where: { userId } });
      const prefixChanged = !current || current.prefix !== prefix;
      const startChanged = startSeq !== undefined && (!current || current.nextSeq !== startSeq);
      if (!prefixChanged && !startChanged) return current!;
      if (current && (await tx.agentOrder.count({ where: { agentId: userId } })) > 0) {
        throw conflict("لا يمكن تغيير Prefix أو رقم البدء بعد إنشاء أوردرات بهذا الحساب");
      }
      if (prefixChanged) {
        const same = await tx.salesAgentProfile.findFirst({ where: { prefix, NOT: { userId } }, select: { userId: true } });
        if (same) throw conflict("هذا الـ Prefix مستخدم لفتاة أخرى");
        const lower = await tx.salesAgentProfile.findFirst({ where: { prefix: { lt: prefix }, NOT: { userId } }, orderBy: { prefix: "desc" } });
        if (lower && waybillNumber(lower.prefix, lower.nextSeq - 1) >= prefix * WAYBILL_PREFIX_MULTIPLIER) {
          throw conflict(`النطاق يتعارض مع الفتاة ذات Prefix ${lower.prefix} (وصلت لرقم ${waybillNumber(lower.prefix, lower.nextSeq - 1)})`);
        }
      }
      const nextSeq = startSeq ?? current?.nextSeq ?? 1;
      // رقم البدء لا يتجاوز نطاق الفتاة (قبل Prefix التالي الأكبر)
      const higher = await tx.salesAgentProfile.findFirst({ where: { prefix: { gt: prefix }, NOT: { userId } }, orderBy: { prefix: "asc" }, select: { prefix: true } });
      const upper = waybillUpperBound(prefix, higher?.prefix ?? null);
      if (waybillNumber(prefix, nextSeq) > upper) throw conflict(`رقم البدء خارج نطاق هذا الحساب (الحد الأقصى للبوليصة ${upper})`);
      return current
        ? tx.salesAgentProfile.update({ where: { userId }, data: { prefix, nextSeq } })
        : tx.salesAgentProfile.create({ data: { userId, prefix, nextSeq } });
    });
    res.json({ profile: { userId: profile.userId, prefix: profile.prefix, nextSeq: profile.nextSeq } });
  })
);

// ===== إدارة أسماء صفحات البيع (الإدارة ومشرف الفتيات) =====
const isUniquePageViolation = (e: unknown) => (e as { code?: string })?.code === "P2002";

salesAgentsAdminRouter.get(
  "/pages",
  asyncHandler(async (_req, res) => {
    const pages = await prisma().salesPage.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        isActive: true,
        createdAt: true,
        _count: { select: { agentOrders: true, salesOrders: true } },
      },
    });
    res.json({
      pages: pages.map((p) => ({
        id: p.id,
        name: p.name,
        isActive: p.isActive,
        ordersCount: Math.max(p._count.agentOrders, p._count.salesOrders),
        createdAt: p.createdAt.toISOString(),
      })),
    });
  })
);

salesAgentsAdminRouter.post(
  "/pages",
  asyncHandler(async (req, res) => {
    const { name } = createSalesPageSchema.parse(req.body);
    const dup = await prisma().salesPage.findFirst({
      where: { name: { equals: name, mode: "insensitive" } },
      select: { id: true },
    });
    if (dup) throw conflict("اسم الصفحة موجود مسبقاً");
    try {
      const page = await prisma().salesPage.create({
        data: { name },
        select: { id: true, name: true, isActive: true, createdAt: true },
      });
      res.status(201).json({ page: { ...page, ordersCount: 0, createdAt: page.createdAt.toISOString() } });
    } catch (e) {
      if (isUniquePageViolation(e)) throw conflict("اسم الصفحة موجود مسبقاً");
      throw e;
    }
  })
);

salesAgentsAdminRouter.patch(
  "/pages/:id",
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const existing = await prisma().salesPage.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw notFound("الصفحة غير موجودة");
    const body = updateSalesPageSchema.parse(req.body);
    if (body.name !== undefined) {
      const dup = await prisma().salesPage.findFirst({
        where: { name: { equals: body.name, mode: "insensitive" }, id: { not: id } },
        select: { id: true },
      });
      if (dup) throw conflict("اسم الصفحة موجود مسبقاً");
    }
    try {
      const page = await prisma().salesPage.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
        select: {
          id: true,
          name: true,
          isActive: true,
          createdAt: true,
          _count: { select: { agentOrders: true, salesOrders: true } },
        },
      });
      res.json({
        page: {
          id: page.id,
          name: page.name,
          isActive: page.isActive,
          ordersCount: Math.max(page._count.agentOrders, page._count.salesOrders),
          createdAt: page.createdAt.toISOString(),
        },
      });
    } catch (e) {
      if (isUniquePageViolation(e)) throw conflict("اسم الصفحة موجود مسبقاً");
      throw e;
    }
  })
);

salesAgentsAdminRouter.delete(
  "/pages/:id",
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const existing = await prisma().salesPage.findUnique({
      where: { id },
      select: { id: true, _count: { select: { agentOrders: true, salesOrders: true } } },
    });
    if (!existing) throw notFound("الصفحة غير موجودة");
    if (existing._count.agentOrders > 0 || existing._count.salesOrders > 0) {
      throw conflict("لا يمكن حذف صفحة مرتبطة بأوردرات؛ يمكنك إيقافها بدلاً من حذفها");
    }
    try {
      await prisma().salesPage.delete({ where: { id } });
      res.json({ ok: true });
    } catch (e) {
      if ((e as { code?: string })?.code === "P2003") {
        throw conflict("لا يمكن حذف صفحة مرتبطة بأوردرات؛ يمكنك إيقافها بدلاً من حذفها");
      }
      throw e;
    }
  })
);

// ===== مساحة مشرف الفتيات (SALES_AGENT_SUPERVISOR) والإدارة =====
export const agentSupervisorRouter = Router();
agentSupervisorRouter.use(requireAuth, requireRole("ADMIN", "MANAGER", "SALES_AGENT_SUPERVISOR"));

const supervisorOrderInclude = {
  ...agentOrderInclude,
  agent: { select: { id: true, name: true } },
  exportedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
} satisfies Prisma.AgentOrderInclude;
type SupervisorOrderRow = Prisma.AgentOrderGetPayload<{ include: typeof supervisorOrderInclude }>;

function serializeSupervisorOrder(o: SupervisorOrderRow, today: string = todayLocal()) {
  return {
    ...serializeAgentOrder(o, today),
    agentId: o.agentId,
    agentName: o.agent.name,
    boxName: o.lines.map((l) => (l.quantity > 1 ? `${l.productName} × ${l.quantity}` : l.productName)).join("، "),
    exportedByName: o.exportedBy?.name ?? null,
    cancelledByName: o.cancelledBy?.name ?? null,
  };
}

const supervisorDateRe = /^\d{4}-\d{2}-\d{2}$/;

// خيارات التصفية (أسماء الفتيات وصفحات البيع فقط — بلا أي مبالغ أو تكاليف أو عمولات)
agentSupervisorRouter.get(
  "/filters",
  asyncHandler(async (_req, res) => {
    const [agents, pages] = await Promise.all([
      prisma().user.findMany({
        where: { OR: [{ role: "SALES_AGENT" }, { agentOrders: { some: {} } }] },
        orderBy: { name: "asc" },
        select: { id: true, name: true, isActive: true },
      }),
      prisma().salesPage.findMany({
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true, isActive: true },
      }),
    ]);
    res.json({ agents, pages });
  })
);

agentSupervisorRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const statusRaw = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const agentId = typeof req.query.agentId === "string" ? idOf(req.query.agentId) : "";
    const salesPageQ = typeof req.query.salesPageId === "string" ? req.query.salesPageId.trim() : "";
    const from = typeof req.query.from === "string" && supervisorDateRe.test(req.query.from) ? req.query.from : undefined;
    const to = typeof req.query.to === "string" && supervisorDateRe.test(req.query.to) ? req.query.to : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const rawLimit = Number(req.query.limit);
    const rawOffset = Number(req.query.offset);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 1000) : 500;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

    const baseAnd: Prisma.AgentOrderWhereInput[] = [];
    if (agentId) baseAnd.push({ agentId });
    if (salesPageQ === "__NONE__") baseAnd.push({ salesPageId: null });
    else if (salesPageQ && idOf(salesPageQ)) baseAnd.push({ salesPageId: idOf(salesPageQ) });
    if (from || to) baseAnd.push({ date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });
    if (q) {
      baseAnd.push({
        OR: [
          { waybill: { contains: q } },
          { customerName: { contains: q, mode: "insensitive" } },
          { customerPhone: { contains: q } },
          { agent: { is: { name: { contains: q, mode: "insensitive" } } } },
          { salesPage: { is: { name: { contains: q, mode: "insensitive" } } } },
        ],
      });
    }

    const today = todayLocal();
    const baseWhere: Prisma.AgentOrderWhereInput = baseAnd.length > 0 ? { AND: baseAnd } : {};
    const statusWhere: Prisma.AgentOrderWhereInput =
      statusRaw === "DRAFT"
        ? { status: "DRAFT", OR: [{ postponedTo: null }, { postponedTo: { lte: today } }] }
        : statusRaw === "POSTPONED"
          ? postponedWhere(today)
          : statusRaw === "READY"
            ? {
                status: "EXPORTED",
                OR: [{ postponedTo: null }, { postponedTo: { lte: today } }],
                salesOrder: {
                  is: {
                    cancelledAt: null,
                    status: "EXECUTED",
                    sentToAccountantAt: null,
                    editFlagged: false,
                    returnFlagged: false,
                    cancelFlagged: false,
                  },
                },
              }
            : statusRaw === "IN_PRODUCTION"
              ? {
                  status: "EXPORTED",
                  OR: [{ postponedTo: null }, { postponedTo: { lte: today } }],
                  salesOrder: { is: { cancelledAt: null, status: "REGISTERED" } },
                }
              : statusRaw === "FLAGGED"
                ? {
                    status: "EXPORTED",
                    salesOrder: {
                      is: {
                        cancelledAt: null,
                        status: { not: "RETURNED" },
                        OR: [{ editFlagged: true }, { returnFlagged: true }, { cancelFlagged: true }],
                      },
                    },
                  }
                : statusRaw === "SENT"
                  ? {
                      status: "EXPORTED",
                      salesOrder: {
                        is: {
                          cancelledAt: null,
                          OR: [{ sentToAccountantAt: { not: null } }, { status: { in: ["SHIPPED", "DELIVERED", "RETURNED"] } }],
                        },
                      },
                    }
                  : statusRaw === "EXPORTED"
                    ? {
                        status: "EXPORTED",
                        OR: [{ postponedTo: null }, { postponedTo: { lte: today } }, { salesOrder: { is: { status: { notIn: ["REGISTERED", "EXECUTED"] } } } }],
                      }
                    : statusRaw === "CANCELLED"
                      ? { status: "CANCELLED" }
                      : {};
    const where: Prisma.AgentOrderWhereInput = { ...baseWhere, ...statusWhere };

    const [rows, total, countRows] = await Promise.all([
      prisma().agentOrder.findMany({
        where,
        include: supervisorOrderInclude,
        orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      }),
      prisma().agentOrder.count({ where }),
      prisma().agentOrder.findMany({
        where: baseWhere,
        select: {
          status: true,
          postponedTo: true,
          salesOrder: {
            select: {
              status: true,
              stockDeducted: true,
              cancelledAt: true,
              sentToAccountantAt: true,
              editFlagged: true,
              returnFlagged: true,
              cancelFlagged: true,
            },
          },
        },
      }),
    ]);

    const counts = {
      all: countRows.length,
      DRAFT: 0,
      POSTPONED: 0,
      EXPORTED: 0,
      CANCELLED: 0,
      READY: 0,
      IN_PRODUCTION: 0,
      FLAGGED: 0,
      SENT: 0,
    };
    for (const r of countRows) {
      const isPostponed = isOrderPostponed(r, today);
      if (isPostponed) counts.POSTPONED++;
      if (r.status === "DRAFT" && !isPostponed) counts.DRAFT++;
      else if (r.status === "CANCELLED") counts.CANCELLED++;
      else if (r.status === "EXPORTED") {
        const so = r.salesOrder;
        const notPostponed = !r.postponedTo || r.postponedTo <= today;
        if (!isPostponed || (so && so.status !== "REGISTERED" && so.status !== "EXECUTED")) counts.EXPORTED++;
        if (so && !so.cancelledAt && so.status === "REGISTERED" && notPostponed) counts.IN_PRODUCTION++;
        if (
          so &&
          !so.cancelledAt &&
          so.status === "EXECUTED" &&
          !so.sentToAccountantAt &&
          !so.editFlagged &&
          !so.returnFlagged &&
          !so.cancelFlagged &&
          notPostponed
        ) {
          counts.READY++;
        }
        if (so && !so.cancelledAt && so.status !== "RETURNED" && (so.editFlagged || so.returnFlagged || so.cancelFlagged)) {
          counts.FLAGGED++;
        }
        if (so && !so.cancelledAt && (so.sentToAccountantAt !== null || so.status === "SHIPPED" || so.status === "DELIVERED" || so.status === "RETURNED")) {
          counts.SENT++;
        }
      }
    }

    const orders = rows.map((r) => serializeSupervisorOrder(r, today));
    res.json({ orders, total, hasMore: offset + orders.length < total, counts });
  })
);

// لا خصم مخزون هنا إطلاقاً: الخصم يحدث فقط عند «تم التنفيذ» في نظام المبيعات الحالي.
agentSupervisorRouter.post(
  "/orders/export",
  asyncHandler(async (req, res) => {
    const body = exportOrdersSchema.parse(req.body);
    const ids = [...new Set(body.ids)];
    const results: { id: string; result: "EXPORTED" | "ALREADY_EXPORTED" | "CANCELLED" | "ERROR"; message?: string }[] = [];
    for (const id of ids) {
      try {
        results.push(await exportAgentOrder(req.user!.id, id));
      } catch (e) {
        // كل أوردر معاملة مستقلة: فشل أحدها لا يُبقي سجلاً جزئياً ولا يمنع الباقي
        results.push({ id, result: "ERROR", message: e instanceof Error ? e.message : "تعذّر التصدير" });
      }
    }
    const fresh = await prisma().agentOrder.findMany({ where: { id: { in: ids } }, include: supervisorOrderInclude });
    res.json({ results, orders: fresh.map((r) => serializeSupervisorOrder(r)) });
  })
);

// البوكسات وأصناف الإكسسوارات للمشرف لتعديل المسودات قبل التصدير (بلا تكاليف أو أرصدة)
agentSupervisorRouter.get(
  "/products",
  asyncHandler(async (_req, res) => {
    res.json({ products: await listAgentProducts() });
  })
);

agentSupervisorRouter.get(
  "/items",
  asyncHandler(async (_req, res) => {
    res.json({ items: await listAgentItems() });
  })
);

// تعديل أوردر فتاة (مسودة قبل التصدير، أو مصدَّر في مرحلة «مسجل» قبل التنفيذ) من شاشة مشرف الفتيات (أو الإدارة)
agentSupervisorRouter.patch(
  "/orders/:id",
  asyncHandler(async (req, res) => {
    const body = updateAgentOrderSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const updatedId = await updateDraftAgentOrder(req.user!.id, orderId, body);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: updatedId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);

// إرسال أوردرات منفَّذة إلى المحاسب (فردي أو جماعي) بعد مراجعة مشرفة الفتيات
agentSupervisorRouter.post(
  "/orders/send-to-accountant",
  asyncHandler(async (req, res) => {
    const body = sendToAccountantSchema.parse(req.body);
    const ids = [...new Set(body.ids)];
    const actorId = req.user!.id;
    const results: { id: string; result: "SENT" | "ALREADY_SENT" | "ERROR"; message?: string }[] = [];
    for (const id of ids) {
      try {
        const itemResult = await prisma().$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
            SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${id} FOR UPDATE
          `;
          const locked = rows[0];
          if (!locked) throw notFound("الأوردر غير موجود");
          if (locked.status !== "EXPORTED" || !locked.salesOrderId) {
            return { id, result: "ERROR" as const, message: "الأوردر غير مصدَّر للإنتاج بعد" };
          }
          await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
          const so = await tx.salesOrder.findUnique({
            where: { id: locked.salesOrderId },
            select: { status: true, cancelledAt: true, sentToAccountantAt: true, cancelFlagged: true, waybill: true },
          });
          if (!so || so.cancelledAt) return { id, result: "ERROR" as const, message: "الأوردر ملغي" };
          if (so.sentToAccountantAt) return { id, result: "ALREADY_SENT" as const };
          if (so.status !== "EXECUTED") {
            return { id, result: "ERROR" as const, message: "يجب تنفيذ الأوردر في الإنتاج أولاً قبل إرساله للمحاسب" };
          }
          if (so.cancelFlagged) {
            return { id, result: "ERROR" as const, message: "الأوردر معلَّم بطلب إلغاء ويحتاج مراجعة الإنتاج أولاً" };
          }
          const now = new Date();
          await tx.salesOrder.update({
            where: { id: locked.salesOrderId },
            data: { sentToAccountantAt: now, sentToAccountantById: actorId, postponedTo: null, postponedAt: null, postponedById: null },
          });
          await tx.agentOrder.update({
            where: { id: locked.id },
            data: { postponedTo: null, postponedAt: null, postponedById: null },
          });
          await tx.salesOrderStatusLog.create({
            data: { orderId: locked.salesOrderId, event: "SEND_TO_ACCOUNTANT", fromValue: null, toValue: so.waybill, byId: actorId },
          });
          return { id, result: "SENT" as const };
        });
        results.push(itemResult);
      } catch (e) {
        results.push({ id, result: "ERROR", message: e instanceof Error ? e.message : "تعذّر الإرسال للمحاسب" });
      }
    }
    const fresh = await prisma().agentOrder.findMany({ where: { id: { in: ids } }, include: supervisorOrderInclude });
    res.json({ results, orders: fresh.map((r) => serializeSupervisorOrder(r)) });
  })
);

// تعليم أو إلغاء تعليم أوردر بملاحظة تعديل ليظهر في شاشة الإنتاج بعد التنفيذ
agentSupervisorRouter.patch(
  "/orders/:id/edit-flag",
  asyncHandler(async (req, res) => {
    const body = editFlagSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const actorId = req.user!.id;
    await prisma().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) throw notFound("الأوردر غير موجود");
      if (locked.status !== "EXPORTED" || !locked.salesOrderId) {
        throw conflict("الأوردر لم يُصدَّر للإنتاج بعد؛ عدّله مباشرة.");
      }
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({
        where: { id: locked.salesOrderId },
        select: { status: true, cancelledAt: true, sentToAccountantAt: true, editFlagged: true },
      });
      if (!so || so.cancelledAt) throw conflict("الأوردر ملغي");
      if (body.flagged && (so.sentToAccountantAt !== null || so.status === "SHIPPED" || so.status === "DELIVERED" || so.status === "RETURNED")) {
        throw conflict("لا يمكن طلب تعديل أوردر بعد إرساله للمحاسب أو شحنه/تسليمه");
      }
      const now = new Date();
      await tx.salesOrder.update({
        where: { id: locked.salesOrderId },
        data: {
          editFlagged: body.flagged,
          editNote: body.flagged ? body.note!.trim() : null,
          editFlaggedAt: body.flagged ? now : null,
          editFlaggedById: body.flagged ? actorId : null,
        },
      });
      await tx.salesOrderStatusLog.create({
        data: {
          orderId: locked.salesOrderId,
          event: "EDIT_FLAG",
          fromValue: String(so.editFlagged),
          toValue: body.flagged ? body.note!.trim().slice(0, 200) : "false",
          byId: actorId,
        },
      });
    });
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: orderId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);

// تعليم أو إلغاء تعليم أوردر كمرتجع ليراجعه الإنتاج/المبيعات
agentSupervisorRouter.patch(
  "/orders/:id/return-flag",
  asyncHandler(async (req, res) => {
    const body = returnFlagSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const actorId = req.user!.id;
    await prisma().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) throw notFound("الأوردر غير موجود");
      if (locked.status !== "EXPORTED" || !locked.salesOrderId) {
        throw conflict("الأوردر لم يُصدَّر للإنتاج بعد.");
      }
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({
        where: { id: locked.salesOrderId },
        select: { status: true, stockDeducted: true, cancelledAt: true, returnFlagged: true },
      });
      if (!so || so.cancelledAt) throw conflict("الأوردر ملغي");
      if (body.flagged && so.status === "RETURNED") throw badRequest("الأوردر مسجل كمرتجع بالفعل");
      if (body.flagged && !so.stockDeducted) throw conflict("الأوردر لم يُنفَّذ بعد؛ يمكنك إلغاؤه مباشرة.");
      await tx.salesOrder.update({
        where: { id: locked.salesOrderId },
        data: { returnFlagged: body.flagged, returnFlaggedAt: body.flagged ? new Date() : null },
      });
      await tx.salesOrderStatusLog.create({
        data: { orderId: locked.salesOrderId, event: "RETURN_FLAG", fromValue: String(so.returnFlagged), toValue: String(body.flagged), byId: actorId },
      });
    });
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: orderId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);

// تعليم أو إلغاء تعليم أوردر منفَّذ بطلب إلغاء ليراجعه الإنتاج قبل إرسال المحاسب
agentSupervisorRouter.patch(
  "/orders/:id/cancel-flag",
  asyncHandler(async (req, res) => {
    const body = cancelFlagSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const actorId = req.user!.id;
    await prisma().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: string; salesOrderId: string | null }[]>`
        SELECT "id","status"::text AS "status","salesOrderId" FROM "AgentOrder" WHERE "id" = ${orderId} FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) throw notFound("الأوردر غير موجود");
      if (locked.status !== "EXPORTED" || !locked.salesOrderId) {
        throw conflict("الأوردر لم يُصدَّر للإنتاج بعد.");
      }
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${locked.salesOrderId} FOR UPDATE`;
      const so = await tx.salesOrder.findUnique({
        where: { id: locked.salesOrderId },
        select: { status: true, stockDeducted: true, cancelledAt: true, sentToAccountantAt: true, cancelFlagged: true },
      });
      if (!so || so.cancelledAt) throw conflict("الأوردر ملغي");
      if (body.flagged) {
        if (so.sentToAccountantAt !== null || so.status === "SHIPPED" || so.status === "DELIVERED" || so.status === "RETURNED") {
          throw conflict("لا يمكن طلب إلغاء أوردر بعد إرساله للمحاسب أو شحنه/تسليمه؛ علّمه كمرتجع.");
        }
        if (!so.stockDeducted) {
          throw conflict("الأوردر لم يُنفَّذ بعد؛ استخدم زر «إلغاء الأوردر» المباشر.");
        }
      }
      const now = new Date();
      await tx.salesOrder.update({
        where: { id: locked.salesOrderId },
        data: {
          cancelFlagged: body.flagged,
          cancelFlagReason: body.flagged ? body.reason!.trim() : null,
          cancelFlaggedAt: body.flagged ? now : null,
          cancelFlaggedById: body.flagged ? actorId : null,
        },
      });
      await tx.salesOrderStatusLog.create({
        data: {
          orderId: locked.salesOrderId,
          event: "CANCEL_FLAG",
          fromValue: String(so.cancelFlagged),
          toValue: body.flagged ? body.reason!.trim().slice(0, 200) : "false",
          byId: actorId,
        },
      });
    });
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: orderId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);

// إلغاء أوردر قبل التنفيذ (مسودة أو مصدَّر قبل التنفيذ) عبر مشرف الفتيات (أو الإدارة): سبب إلزامي + تأكيد مع حفظ السجل وبوليصة الفتاة.
agentSupervisorRouter.post(
  "/orders/:id/cancel",
  asyncHandler(async (req, res) => {
    const body = cancelOrderSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const cancelledId = await cancelAgentOrder(req.user!.id, orderId, body.reason);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: cancelledId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);

// تأجيل أوردر (أو إلغاء تأجيله بـ postponedTo: null) عبر مشرف الفتيات أو الإدارة
agentSupervisorRouter.post(
  "/orders/:id/postpone",
  asyncHandler(async (req, res) => {
    const body = postponeOrderSchema.parse(req.body);
    const orderId = idOf(req.params.id);
    if (!orderId) throw notFound("الأوردر غير موجود");
    const updatedId = await postponeAgentOrder(req.user!.id, orderId, body.postponedTo);
    const updated = await prisma().agentOrder.findUniqueOrThrow({ where: { id: updatedId }, include: supervisorOrderInclude });
    res.json({ order: serializeSupervisorOrder(updated) });
  })
);


