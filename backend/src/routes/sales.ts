import { Router, type Request } from "express";
import type { Prisma, Role, SalesOrderStatus } from "../generated/prisma/client.ts";
import { prisma } from "../db.js";
import { isStaff, requireAdmin, requireAuth, requireRole, requireStaff } from "../middleware/auth.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { workDateOf } from "../utils/attendance.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/httpError.js";
import { isSalesRole, isSalesRouteAllowed } from "../utils/inventoryAccess.js";
import { num2, num3 } from "../utils/inventorySerialize.js";
import { handleLowStockTransition, type LowStockTransition } from "../utils/inventoryLowStock.js";
import { customComponentsCents, orderSellCents, salesOrderInclude, salesProductInclude, serializeSalesOrder, serializeSalesProduct } from "../utils/salesSerialize.js";
import { centsToDecimalString, toCents } from "../utils/agentMath.js";
import { lockItems, neededByItem, orderLabel, restoreOrderStock } from "../utils/salesStock.js";
import {
  addLineSchema,
  addOrderComponentSchema,
  confirmCancelOrderSchema,
  createOrderSchema,
  createProductSchema,
  updateLineSchema,
  updateOrderComponentSchema,
  updateOrderSchema,
  updateProductSchema,
} from "../validators/sales.js";
import { round3 } from "../validators/inventory.js";

// المبيعات الإلكترونية: للإدارة (ADMIN / MANAGER) فقط لأنها تعرض التكلفة وسعر البيع.
// - المنتج الثابت (بوكس) = اسم + محتويات من المخزون؛ تُنسخ محتوياته إلى الأوردر عند إضافته فلا يغيّر تعديل المنتج أوردرات سابقة.
// - الحالات: مسجل ← تم التنفيذ ← شحن ← تم التسليم / مرتجع.
// - «تم التنفيذ/شحن/تم التسليم» تخصم مكونات الأوردر من المخزون مرة واحدة فقط (stockDeducted)؛
//   والرجوع إلى «مسجل» أو «مرتجع» أو حذف الأوردر بعد الخصم يعيد الكميات للمخزون بحركة RETURN.
// - الخصم كله أو لا شيء داخل معاملة واحدة مع قفل صفوف الأصناف مرتبة بالمعرّف (يمنع الجمود وتجاوز الرصيد).
const requireSalesRead = requireRole("ADMIN", "MANAGER", "SALES_ACCOUNTANT", "SALES_EDITOR", "SALES_SUPERVISOR", "PACKER");
const requireSalesEdit = requireRole("ADMIN", "MANAGER", "SALES_EDITOR", "SALES_SUPERVISOR");
const requireSalesStatusChange = requireRole("ADMIN", "MANAGER", "SALES_SUPERVISOR");
const requireReturnsQueueRead = requireRole("ADMIN", "MANAGER", "SALES_SUPERVISOR", "SALES_EDITOR", "PACKER");

export const salesRouter = Router();
salesRouter.use(requireAuth, requireSalesRead, (req, _res, next) => {
  if (req.user!.role === "PACKER") {
    const p = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
    if (!(req.method === "GET" && p === "/returns-queue")) return next(forbidden());
    return next();
  }
  if (isSalesRole(req.user!) && !isSalesRouteAllowed(req.user!.role, req.method, req.path, req.body)) {
    return next(forbidden());
  }
  next();
});

const serializeOrderForUser = (req: Request, o: Parameters<typeof serializeSalesOrder>[0]) =>
  serializeSalesOrder(o, { hideMoney: !isStaff(req.user!) });

const serializeProductForUser = (req: Request, p: Parameters<typeof serializeSalesProduct>[0]) =>
  serializeSalesProduct(p, { hideMoney: !isStaff(req.user!) });

const DEDUCTING = new Set<SalesOrderStatus>(["EXECUTED", "SHIPPED", "DELIVERED"]);

const idOf = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : "");

type Tx = Prisma.TransactionClient;

// ===== أدوات مشتركة =====
async function getOrder(rawId: unknown) {
  const o = await prisma().salesOrder.findUnique({ where: { id: idOf(rawId) }, include: salesOrderInclude });
  if (!o) throw notFound("الأوردر غير موجود");
  return o;
}

async function lockOrder(tx: Tx, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "SalesOrder" WHERE "id" = ${orderId} FOR UPDATE`;
  if (rows.length === 0) throw notFound("الأوردر غير موجود");
}

async function assertWaybillFree(waybill: string, exceptId?: string, db: Pick<Tx, "salesOrder" | "salesAgentProfile"> = prisma()) {
  if (!waybill) return;
  const dup = await db.salesOrder.findFirst({
    where: { waybill: { equals: waybill, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { date: true },
  });
  if (dup) throw conflict(`رقم البوليصة «${waybill}» مستخدم في أوردر آخر بتاريخ ${dup.date}`);
  // رقم سبق تخصيصه لفتاة (حتى لو حُذفت مسودته أو أُلغي أوردره) لا يُعاد استخدامه يدوياً
  if (/^\d{1,18}$/.test(waybill)) {
    const n = BigInt(waybill);
    const profiles = await db.salesAgentProfile.findMany({ select: { prefix: true, nextSeq: true } });
    for (const p of profiles) {
      const base = BigInt(p.prefix) * 1000n;
      if (n > base && n < base + BigInt(p.nextSeq)) throw conflict(`رقم البوليصة «${waybill}» محجوز لحساب إحدى الفتيات`);
    }
  }
}

/** القيد الفريد في قاعدة البيانات هو الضمان النهائي (يغطي التزامن)؛ نحوّل مخالفته إلى 409 مفهوم */
function mapWaybillViolation(e: unknown): never {
  if ((e as { code?: string })?.code === "P2002") throw conflict("رقم البوليصة مستخدم في أوردر آخر");
  throw e;
}

/** خصم مكونات الأوردر من المخزون (كله أو لا شيء) وتثبيت الأسعار */
async function deductStock(tx: Tx, order: Awaited<ReturnType<typeof getOrder>>, userId: string): Promise<LowStockTransition[]> {
  const needs = neededByItem(order);
  const ids = [...needs.keys()].sort();
  const byId = new Map((await lockItems(tx, ids)).map((i) => [i.id, i]));

  const problems: string[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    const need = (needs.get(id) ?? 0) / 1000;
    if (!item) problems.push("أحد مكونات الأوردر لم يعد موجوداً في المخزون");
    else if (!item.isActive) problems.push(`«${item.name}» مؤرشف في المخزون`);
    else if (num3(item.quantity) < need) problems.push(`«${item.name}»: المطلوب ${need} والمتاح ${num3(item.quantity)} ${item.unit}`);
  }
  if (problems.length > 0) throw conflict(`لا يمكن تنفيذ الأوردر — ${problems.join(" | ")}`);

  const transitions: LowStockTransition[] = [];
  for (const id of ids) {
    const item = byId.get(id)!;
    const need = (needs.get(id) ?? 0) / 1000;
    const before = num3(item.quantity);
    const after = round3(before - need);
    await tx.inventoryItem.update({ where: { id }, data: { quantity: after } });
    await tx.inventoryMovement.create({
      data: {
        itemId: id,
        type: "OUT",
        previousBalance: before,
        delta: -need,
        balanceAfter: after,
        unitPriceSnapshot: num2(item.unitPrice),
        reason: `مبيعات — ${orderLabel(order)}`,
        referenceId: `sales:${order.id}`,
        note: "خصم تلقائي عند تنفيذ الأوردر",
        createdById: userId,
      },
    });
    transitions.push({
      id,
      name: item.name,
      unit: item.unit,
      beforeQty: before,
      afterQty: after,
      minQty: num3(item.minQuantity),
      wasAlertSent: item.lowAlertSent,
      isActive: item.isActive,
    });
  }

  // تثبيت التكلفة وسعر البيع وقت التنفيذ حتى لا تتغير الأرقام لو تغيّرت أسعار المخزون لاحقاً
  for (const line of order.lines) {
    for (const c of line.components) {
      if (!c.itemId) continue;
      const item = byId.get(c.itemId)!;
      await tx.salesOrderComponent.update({
        where: { id: c.id },
        data: { unitCostSnapshot: num2(item.unitPrice), unitSellSnapshot: num2(item.sellPrice) },
      });
    }
  }
  return transitions;
}

/** تغيير حالة الأوردر مع ما يلزم من خصم/إعادة. يُستدعى داخل معاملة والأوردر مقفول. */
async function applyStatus(tx: Tx, orderId: string, target: SalesOrderStatus, userId: string, damagedIds: string[] = []): Promise<LowStockTransition[]> {
  const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: salesOrderInclude });
  const wantDeducted = DEDUCTING.has(target);
  let transitions: LowStockTransition[] = [];

  // التالف: يُحدَّد عند مرتجع أوردر خُصمت مكوناته فقط، ولا يعود للمخزون (ولا يشمل المحتويات الإضافية خارج المخزون)
  const damaged = new Set(damagedIds);
  if (damaged.size > 0) {
    const own = new Set(order.lines.flatMap((l) => l.components.filter((c) => c.itemId !== null).map((c) => c.id)));
    if ([...damaged].some((id) => !own.has(id))) throw badRequest("أحد المكونات التالفة لا يخص هذا الأوردر");
    if (target !== "RETURNED" || !order.stockDeducted) throw badRequest("تحديد التالف متاح عند إرجاع أوردر تم تنفيذه فقط");
  }
  if (wantDeducted && !order.stockDeducted) {
    transitions = await deductStock(tx, order, userId);
  } else if (!wantDeducted && order.stockDeducted) {
    transitions = await restoreOrderStock(tx, order, userId, target === "RETURNED" ? "مرتجع مبيعات" : "إلغاء تنفيذ أوردر", target === "REGISTERED", damaged);
  } else if (target === "REGISTERED") {
    await tx.salesOrderComponent.updateMany({ where: { line: { orderId } }, data: { unitCostSnapshot: null, unitSellSnapshot: null } });
  }
  // علامات التالف تخص واقعة المرتجع: تُحفظ معها، وتُمسح عند الخروج من «مرتجع»
  if (damaged.size > 0) {
    await tx.salesOrderComponent.updateMany({ where: { id: { in: [...damaged] }, line: { orderId } }, data: { damaged: true } });
  } else if (order.status === "RETURNED" && target !== "RETURNED") {
    await tx.salesOrderComponent.updateMany({ where: { line: { orderId } }, data: { damaged: false } });
  }
  await tx.salesOrder.update({ where: { id: orderId }, data: { status: target, stockDeducted: wantDeducted } });
  return transitions;
}

async function loadActiveProducts(productIds: string[]) {
  const products = await prisma().salesProduct.findMany({ where: { id: { in: productIds } }, include: salesProductInclude });
  if (products.length !== productIds.length) throw notFound("أحد المنتجات غير موجود");
  for (const p of products) {
    if (!p.isActive) throw badRequest(`«${p.name}» غير مفعّل`);
    if (p.components.length === 0) throw badRequest(`«${p.name}» بلا محتويات`);
  }
  return new Map(products.map((p) => [p.id, p]));
}

const lineCreateData = (p: Awaited<ReturnType<typeof loadActiveProducts>> extends Map<string, infer V> ? V : never, quantity: number) => ({
  productId: p.id,
  productName: p.name,
  quantity,
  components: { create: p.components.map((c) => ({ itemId: c.itemId, quantity: c.quantity })) },
});

async function assertItemsUsable(componentList: { itemId: string }[], opts?: { accessoriesOnly?: boolean }) {
  const ids = [...new Set(componentList.map((c) => c.itemId))];
  const items = await prisma().inventoryItem.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      isActive: true,
      category: { select: { group: { select: { key: true } } } },
    },
  });
  if (items.length !== ids.length) throw badRequest("أحد المكونات غير موجود في المخزون");
  const archived = items.find((i) => !i.isActive);
  if (archived) throw badRequest(`«${archived.name}» مؤرشف ولا يصلح مكوّناً`);
  if (opts?.accessoriesOnly) {
    const nonAccessory = items.find((i) => i.category?.group?.key !== "ACCESSORIES_GIFTS");
    if (nonAccessory) throw badRequest("يمكن إضافة أصناف الإكسسوارات والهدايا فقط إلى الأوردر");
  }
}

async function assertProductNameFree(name: string, exceptId?: string) {
  const dup = await prisma().salesProduct.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (dup) throw conflict("يوجد منتج مبيعات بنفس الاسم");
}

// ===== المنتجات الثابتة =====
salesRouter.get(
  "/products",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const rows = await prisma().salesProduct.findMany({ include: salesProductInclude, orderBy: [{ name: "asc" }, { id: "asc" }] });
    res.json({ products: rows.map((p) => serializeProductForUser(req, p)) });
  })
);

salesRouter.post(
  "/products",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = createProductSchema.parse(req.body);
    if (!isStaff(req.user!) && body.fixedPrice !== undefined) {
      throw forbidden("تحديد سعر البوكس الثابت متاح للإدارة فقط");
    }
    await assertProductNameFree(body.name);
    await assertItemsUsable(body.components);
    const created = await prisma().salesProduct.create({
      data: {
        name: body.name,
        notes: body.notes,
        ...(isStaff(req.user!) && body.fixedPrice !== undefined ? { fixedPrice: body.fixedPrice } : {}),
        components: { create: body.components },
      },
      include: salesProductInclude,
    });
    res.status(201).json({ product: serializeProductForUser(req, created) });
  })
);

salesRouter.patch(
  "/products/:id",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const existing = await prisma().salesProduct.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw notFound("المنتج غير موجود");
    const body = updateProductSchema.parse(req.body);
    if (!isStaff(req.user!) && body.fixedPrice !== undefined) {
      throw forbidden("تحديد سعر البوكس الثابت متاح للإدارة فقط");
    }
    if (body.name !== undefined) await assertProductNameFree(body.name, id);
    if (body.components !== undefined) await assertItemsUsable(body.components);
    const updated = await prisma().$transaction(async (tx) => {
      if (body.components !== undefined) {
        await tx.salesProductComponent.deleteMany({ where: { productId: id } });
        await tx.salesProductComponent.createMany({ data: body.components.map((c) => ({ productId: id, itemId: c.itemId, quantity: c.quantity })) });
      }
      return tx.salesProduct.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(isStaff(req.user!) && body.fixedPrice !== undefined ? { fixedPrice: body.fixedPrice } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
        include: salesProductInclude,
      });
    });
    res.json({ product: serializeProductForUser(req, updated) });
  })
);

// حذف المنتج الثابت لا يمس الأوردرات المصدّرة أو اليدوية (محتوياتها منسوخة)، لكنه ممنوع إن كانت هناك مسودات غير مصدّرة تستخدمه
salesRouter.delete(
  "/products/:id",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const existing = await prisma().salesProduct.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw notFound("المنتج غير موجود");
    const activeDraftRefs = await prisma().agentOrderLine.count({ where: { productId: id, order: { status: "DRAFT" } } });
    if (activeDraftRefs > 0) {
      throw conflict("لا يمكن حذف هذا المنتج لوجود مسودات أوردرات تستخدمه حالياً؛ يمكنك إيقاف تفعيله بدلاً من حذفه");
    }
    await prisma().salesProduct.delete({ where: { id } });
    res.json({ ok: true });
  })
);

// ===== الأوردرات =====
// ?date=YYYY-MM-DD أوردرات يوم، أو ?from=&to= أوردرات فترة (للتصدير الشهري، حتى 366 يوماً)، أو ?q= بحث برقم البوليصة/اسم المقفل في كل الأيام
salesRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const date = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : "";
    const isoDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
    const from = isoDay(req.query.from);
    const to = isoDay(req.query.to);
    const ranged = !q && !date && from !== "" && to !== "";
    if (!q && !date && !ranged) throw badRequest("حدّد التاريخ أو كلمة البحث");
    if (ranged) {
      const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (!(span >= 0)) throw badRequest("تاريخ البداية بعد تاريخ النهاية");
      if (span > 366) throw badRequest("الفترة أطول من سنة");
    }
    const rows = await prisma().salesOrder.findMany({
      where: q
        ? { OR: [{ waybill: { contains: q, mode: "insensitive" } }, { closerName: { contains: q, mode: "insensitive" } }] }
        : ranged
          ? { date: { gte: from, lte: to } }
          : { date },
      include: salesOrderInclude,
      orderBy: q ? [{ date: "desc" }, { createdAt: "desc" }] : ranged ? [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }] : [{ createdAt: "asc" }, { id: "asc" }],
      take: q ? 100 : ranged ? 5000 : 500,
    });
    res.json({ orders: rows.map((o) => serializeOrderForUser(req, o)) });
  })
);

// قائمة الأوردرات المعلَّمة كمرتجع أو المعلَّمة كملغي (بانتظار مراجعة الإنتاج وإعادتها للمخزون)
salesRouter.get(
  "/returns-queue",
  requireReturnsQueueRead,
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const where: Prisma.SalesOrderWhereInput = {
      cancelledAt: null,
      status: { not: "RETURNED" },
      AND: [
        { OR: [{ returnFlagged: true }, { cancelFlagged: true }] },
        ...(q
          ? [
              {
                OR: [
                  { waybill: { contains: q, mode: "insensitive" as const } },
                  { closerName: { contains: q, mode: "insensitive" as const } },
                  { agentOrder: { is: { customerName: { contains: q, mode: "insensitive" as const } } } },
                  { agentOrder: { is: { customerPhone: { contains: q, mode: "insensitive" as const } } } },
                ],
              },
            ]
          : []),
      ],
    };
    const rows = await prisma().salesOrder.findMany({
      where,
      include: salesOrderInclude,
      orderBy: [{ updatedAt: "desc" }, { date: "desc" }, { id: "desc" }],
      take: 500,
    });
    res.json({ orders: rows.map((o) => serializeOrderForUser(req, o)) });
  })
);

// أسماء المقفلين السابقة (لاقتراحها عند الكتابة)
salesRouter.get(
  "/closers",
  requireSalesEdit,
  asyncHandler(async (_req, res) => {
    const rows = await prisma().salesOrder.findMany({
      where: { closerName: { not: "" } },
      select: { closerName: true },
      distinct: ["closerName"],
      orderBy: { closerName: "asc" },
      take: 100,
    });
    res.json({ closers: rows.map((r) => r.closerName) });
  })
);

salesRouter.post(
  "/orders",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = createOrderSchema.parse(req.body);
    const products = await loadActiveProducts(body.lines.map((l) => l.productId));
    const created = await prisma()
      .$transaction(async (tx) => {
        if (body.waybill) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waybill:${body.waybill.toLowerCase()}`}))`;
          await assertWaybillFree(body.waybill, undefined, tx);
        }
        return tx.salesOrder.create({
          data: {
            date: body.date,
            waybill: body.waybill,
            closerName: body.closerName,
            notes: body.notes,
            createdById: req.user!.id,
            lines: { create: body.lines.map((l) => lineCreateData(products.get(l.productId)!, l.quantity)) },
          },
          include: salesOrderInclude,
        });
      })
      .catch(mapWaybillViolation);
    res.status(201).json({ order: serializeOrderForUser(req, created) });
  })
);

salesRouter.patch(
  "/orders/:id",
  asyncHandler(async (req, res) => {
    const role = req.user!.role;
    if (role === "SALES_ACCOUNTANT") {
      if (typeof req.body !== "object" || req.body === null || Array.isArray(req.body)) throw forbidden();
      const keys = Object.keys(req.body as Record<string, unknown>);
      if (keys.length !== 1 || keys[0] !== "returnFlagged") throw forbidden();
    } else if (role === "SALES_EDITOR") {
      if (
        typeof req.body === "object" &&
        req.body !== null &&
        ("status" in req.body || "damagedComponentIds" in req.body || "editFlagged" in req.body || "cancelFlagged" in req.body)
      ) {
        throw forbidden();
      }
    }
    const existing = await getOrder(req.params.id);
    const body = updateOrderSchema.parse(req.body);
    // تغيير الحالة (تنفيذ/شحن/تسليم/مرتجع) ومسح علامات المراجعة مسموح للإدارة ومشرف المبيعات فقط
    if (
      !isStaff(req.user!) &&
      role !== "SALES_SUPERVISOR" &&
      (body.status !== undefined || body.damagedComponentIds !== undefined || body.editFlagged !== undefined || body.cancelFlagged !== undefined)
    ) {
      throw forbidden();
    }
    // الشحن والتسليم صار لمحاسب المبيعات (عبر /api/accounting) والإدارة فقط؛ يُفرض هنا في الباكند لا في الواجهة وحدها
    if (role === "SALES_SUPERVISOR" && (body.status === "SHIPPED" || body.status === "DELIVERED")) {
      throw forbidden("الشحن والتسليم من صلاحيات محاسب المبيعات");
    }

    const { order, transitions } = await prisma().$transaction(async (tx) => {
      await lockOrder(tx, existing.id);
      const locked = await tx.salesOrder.findUniqueOrThrow({
        where: { id: existing.id },
        select: {
          status: true,
          stockDeducted: true,
          returnFlagged: true,
          editFlagged: true,
          cancelFlagged: true,
          cancelledAt: true,
          shippedAt: true,
          deliveredAt: true,
          agentId: true,
          waybill: true,
          postponedTo: true,
        },
      });
      if (locked.cancelledAt) throw conflict("هذا الأوردر ملغي ولا يمكن تعديله أو تنفيذه");
      const hasWaybillFields =
        body.customerName !== undefined ||
        body.customerPhone !== undefined ||
        body.customerAddress !== undefined ||
        body.customerNotes !== undefined;
      if (hasWaybillFields) {
        if (role === "SALES_EDITOR" && (locked.stockDeducted || locked.status !== "REGISTERED")) {
          throw conflict("تعديل بيانات البوليصة بعد التنفيذ متاح لمشرف الإنتاج والإدارة فقط");
        }
        if (locked.status !== "REGISTERED" && locked.status !== "EXECUTED") {
          throw conflict("لا يمكن تعديل بيانات البوليصة بعد شحن الأوردر أو تسليمه أو إرجاعه");
        }
      }
      if (body.status !== undefined) {
        const link = await tx.agentOrder.findFirst({ where: { salesOrderId: existing.id }, select: { status: true } });
        if (link?.status === "CANCELLED") throw conflict("هذا الأوردر ملغي ولا يمكن تغيير حالته");
        if (DEDUCTING.has(body.status) && locked.postponedTo && locked.postponedTo > workDateOf(new Date())) {
          throw conflict(`هذا الأوردر مؤجَّل حتى ${locked.postponedTo}؛ ألغِ التأجيل أولاً قبل التنفيذ`);
        }
        if (link && (body.status === "SHIPPED" || body.status === "DELIVERED") && !locked.stockDeducted) {
          throw conflict("لا يمكن شحن أو تسليم أوردر لم يُنفَّذ بعد. اضغط «تم التنفيذ» أولاً.");
        }
      }
      if (body.waybill !== undefined && body.waybill !== locked.waybill) {
        if (locked.agentId) throw conflict("رقم بوليصة أوردر الفتاة مخصَّص بتسلسلها ولا يمكن تعديله");
        if (body.waybill) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waybill:${body.waybill.toLowerCase()}`}))`;
          await assertWaybillFree(body.waybill, existing.id, tx);
        }
      }
      if (body.returnFlagged === true && (locked.status === "RETURNED" || body.status === "RETURNED")) {
        throw badRequest("الأوردر مسجل كمرتجع بالفعل");
      }

      let moved: LowStockTransition[] = [];
      const statusTimestamps: { shippedAt?: Date | null; deliveredAt?: Date | null; postponedTo?: string | null; postponedAt?: Date | null; postponedById?: string | null } = {};
      if (body.status !== undefined) {
        moved = await applyStatus(tx, existing.id, body.status, req.user!.id, body.damagedComponentIds);
        if (DEDUCTING.has(body.status) && locked.postponedTo) {
          statusTimestamps.postponedTo = null;
          statusTimestamps.postponedAt = null;
          statusTimestamps.postponedById = null;
          await tx.agentOrder.updateMany({
            where: { salesOrderId: existing.id },
            data: { postponedTo: null, postponedAt: null, postponedById: null },
          });
        }
        if (body.status !== locked.status) {
          await tx.salesOrderStatusLog.create({
            data: { orderId: existing.id, event: "STATUS", fromValue: locked.status, toValue: body.status, byId: req.user!.id },
          });
          if (body.status === "SHIPPED") {
            statusTimestamps.shippedAt = locked.shippedAt ?? new Date();
            statusTimestamps.deliveredAt = null;
          } else if (body.status === "DELIVERED") {
            statusTimestamps.shippedAt = locked.shippedAt ?? new Date();
            statusTimestamps.deliveredAt = new Date();
          } else if (body.status === "REGISTERED" || body.status === "EXECUTED") {
            statusTimestamps.shippedAt = null;
            statusTimestamps.deliveredAt = null;
          }
        }
      }

      const nextFlagged =
        body.status === "RETURNED" || body.returnFlagged === false
          ? false
          : body.returnFlagged === true
            ? true
            : locked.returnFlagged;
      if (nextFlagged !== locked.returnFlagged) {
        await tx.salesOrderStatusLog.create({
          data: { orderId: existing.id, event: "RETURN_FLAG", fromValue: String(locked.returnFlagged), toValue: String(nextFlagged), byId: req.user!.id },
        });
      }

      const nextEditFlagged =
        body.status === "RETURNED" || body.status === "REGISTERED" || body.editFlagged === false
          ? false
          : body.editFlagged === true
            ? true
            : locked.editFlagged;
      if (nextEditFlagged !== locked.editFlagged) {
        await tx.salesOrderStatusLog.create({
          data: { orderId: existing.id, event: "EDIT_FLAG", fromValue: String(locked.editFlagged), toValue: String(nextEditFlagged), byId: req.user!.id },
        });
      }

      const nextCancelFlagged =
        body.status === "RETURNED" || body.status === "REGISTERED" || body.cancelFlagged === false
          ? false
          : body.cancelFlagged === true
            ? true
            : locked.cancelFlagged;
      if (nextCancelFlagged !== locked.cancelFlagged) {
        await tx.salesOrderStatusLog.create({
          data: { orderId: existing.id, event: "CANCEL_FLAG", fromValue: String(locked.cancelFlagged), toValue: String(nextCancelFlagged), byId: req.user!.id },
        });
      }

      let syncedNotes: string | undefined;
      if (hasWaybillFields) {
        const linkedAgent = await tx.agentOrder.findFirst({ where: { salesOrderId: existing.id } });
        if (linkedAgent) {
          await tx.$queryRaw`SELECT "id" FROM "AgentOrder" WHERE "id" = ${linkedAgent.id} FOR UPDATE`;
          const nextCustomerName = body.customerName ?? linkedAgent.customerName;
          const nextCustomerPhone = body.customerPhone ?? linkedAgent.customerPhone;
          const nextCustomerAddress = body.customerAddress ?? linkedAgent.customerAddress;
          const nextCustomerNotes = body.customerNotes ?? linkedAgent.notes;
          await tx.agentOrder.update({
            where: { id: linkedAgent.id },
            data: {
              customerName: nextCustomerName,
              customerPhone: nextCustomerPhone,
              customerAddress: nextCustomerAddress,
              notes: nextCustomerNotes,
            },
          });
          const customerLine = [nextCustomerName, nextCustomerPhone, nextCustomerAddress].filter(Boolean).join(" — ");
          syncedNotes = [customerLine ? `العميل: ${customerLine}` : "", nextCustomerNotes].filter(Boolean).join("\n");
          await tx.salesOrderStatusLog.create({
            data: { orderId: existing.id, event: "PRODUCTION_EDIT", fromValue: null, toValue: "تعديل بيانات/تعليق البوليصة", byId: req.user!.id },
          });
        } else if (body.customerNotes !== undefined && body.notes === undefined) {
          syncedNotes = body.customerNotes;
        }
      }

      await tx.salesOrder.update({
        where: { id: existing.id },
        data: {
          ...(body.date !== undefined ? { date: body.date } : {}),
          ...(body.waybill !== undefined ? { waybill: body.waybill } : {}),
          ...(body.closerName !== undefined ? { closerName: body.closerName } : {}),
          ...(syncedNotes !== undefined ? { notes: syncedNotes } : body.notes !== undefined ? { notes: body.notes } : {}),
          ...statusTimestamps,
          ...(nextFlagged !== locked.returnFlagged
            ? { returnFlagged: nextFlagged, returnFlaggedAt: nextFlagged ? new Date() : null }
            : {}),
          ...(nextEditFlagged !== locked.editFlagged
            ? {
                editFlagged: nextEditFlagged,
                editFlaggedAt: nextEditFlagged ? new Date() : null,
                ...(nextEditFlagged ? {} : { editNote: null, editFlaggedById: null }),
              }
            : {}),
          ...(nextCancelFlagged !== locked.cancelFlagged
            ? {
                cancelFlagged: nextCancelFlagged,
                cancelFlaggedAt: nextCancelFlagged ? new Date() : null,
                ...(nextCancelFlagged ? {} : { cancelFlagReason: null, cancelFlaggedById: null }),
              }
            : {}),
        },
      });
      const fresh = await tx.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, include: salesOrderInclude });
      return { order: fresh, transitions: moved };
    }).catch(mapWaybillViolation);
    await handleLowStockTransition(transitions);
    res.json({ order: serializeOrderForUser(req, order) });
  })
);

// تأكيد إلغاء أوردر معلَّم بطلب إلغاء بعد التنفيذ: يعيد المكونات السليمة للمخزون ويسجّل الأوردر كـ «ملغي» ليختفي من شاشة المرتجعات
salesRouter.post(
  "/orders/:id/confirm-cancel",
  requireSalesStatusChange,
  asyncHandler(async (req, res) => {
    const body = confirmCancelOrderSchema.parse(req.body ?? {});
    const existing = await getOrder(req.params.id);
    const { order, transitions } = await prisma().$transaction(async (tx) => {
      await lockOrder(tx, existing.id);
      const cur = await tx.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, include: salesOrderInclude });
      if (cur.cancelledAt) throw conflict("هذا الأوردر ملغي بالفعل");
      if (cur.status === "RETURNED") throw conflict("الأوردر مسجل كمرتجع بالفعل");
      if (!cur.cancelFlagged) throw conflict("هذا الأوردر غير معلَّم بطلب إلغاء");

      const damaged = new Set(body.damagedComponentIds);
      if (damaged.size > 0) {
        const own = new Set(cur.lines.flatMap((l) => l.components.filter((c) => c.itemId !== null).map((c) => c.id)));
        if ([...damaged].some((id) => !own.has(id))) throw badRequest("أحد المكونات التالفة لا يخص هذا الأوردر");
        if (!cur.stockDeducted) throw badRequest("تحديد التالف متاح عند إلغاء أوردر تم تنفيذه فقط");
      }

      const moved = cur.stockDeducted
        ? await restoreOrderStock(tx, cur, req.user!.id, "إلغاء أوردر بعد التنفيذ", false, damaged)
        : [];
      if (damaged.size > 0) {
        await tx.salesOrderComponent.updateMany({ where: { id: { in: [...damaged] }, line: { orderId: cur.id } }, data: { damaged: true } });
      }

      const now = new Date();
      const reason = cur.cancelFlagReason?.trim() || "إلغاء بعد التنفيذ (تمت مراجعته في الإنتاج)";
      await tx.salesOrder.update({
        where: { id: cur.id },
        data: {
          stockDeducted: false,
          cancelledAt: now,
          cancelReason: reason,
          cancelledById: req.user!.id,
          cancelFlagged: false,
          cancelFlagReason: null,
          cancelFlaggedAt: null,
          cancelFlaggedById: null,
          returnFlagged: false,
          returnFlaggedAt: null,
          editFlagged: false,
          editNote: null,
          editFlaggedAt: null,
          editFlaggedById: null,
          postponedTo: null,
          postponedAt: null,
          postponedById: null,
        },
      });
      const linkedAgent = await tx.agentOrder.findFirst({ where: { salesOrderId: cur.id }, select: { id: true } });
      if (linkedAgent) {
        await tx.$queryRaw`SELECT "id" FROM "AgentOrder" WHERE "id" = ${linkedAgent.id} FOR UPDATE`;
        await tx.agentOrder.update({
          where: { id: linkedAgent.id },
          data: {
            status: "CANCELLED",
            cancelledAt: now,
            cancelReason: reason,
            cancelledById: req.user!.id,
            postponedTo: null,
            postponedAt: null,
            postponedById: null,
          },
        });
      }
      await tx.salesOrderStatusLog.create({
        data: { orderId: cur.id, event: "CANCEL", fromValue: cur.status, toValue: reason.slice(0, 200), byId: req.user!.id },
      });

      const fresh = await tx.salesOrder.findUniqueOrThrow({ where: { id: cur.id }, include: salesOrderInclude });
      return { order: fresh, transitions: moved };
    });
    await handleLowStockTransition(transitions);
    res.json({ order: serializeOrderForUser(req, order) });
  })
);

// حذف الأوردرات (بما فيها المنفّذة وأوردرات الفتيات المصدَّرة) يقتصر على مدير النظام فقط، مع إعادة المخزون المخصوم وتنظيف سجل الفتاة
salesRouter.delete(
  "/orders/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await getOrder(req.params.id);
    const transitions = await prisma().$transaction(async (tx) => {
      await lockOrder(tx, existing.id);
      const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, include: salesOrderInclude });
      const moved = order.stockDeducted ? await restoreOrderStock(tx, order, req.user!.id, "حذف أوردر", false) : [];
      await tx.agentOrder.deleteMany({ where: { salesOrderId: order.id } });
      await tx.salesOrder.delete({ where: { id: order.id } });
      return moved;
    });
    await handleLowStockTransition(transitions);
    res.json({ ok: true });
  })
);

// ===== بنود الأوردر (قبل التنفيذ، أو في مرحلة «تم التنفيذ» لمشرف الإنتاج/الإدارة مع تسوية فرق المخزون) =====
async function reconcileExecutedOrderStock(
  tx: Tx,
  beforeOrder: Awaited<ReturnType<typeof getOrder>>,
  userId: string,
  actionLabel: string
): Promise<{ order: Awaited<ReturnType<typeof getOrder>>; transitions: LowStockTransition[] }> {
  const beforeNeeds = neededByItem(beforeOrder);
  const afterOrder = await tx.salesOrder.findUniqueOrThrow({ where: { id: beforeOrder.id }, include: salesOrderInclude });
  const afterNeeds = neededByItem(afterOrder);
  const ids = [...new Set([...beforeNeeds.keys(), ...afterNeeds.keys()])].sort();
  const byId = new Map((await lockItems(tx, ids)).map((i) => [i.id, i]));

  const problems: string[] = [];
  for (const id of ids) {
    const diffMilli = (afterNeeds.get(id) ?? 0) - (beforeNeeds.get(id) ?? 0);
    if (diffMilli <= 0) continue;
    const item = byId.get(id);
    const needMore = diffMilli / 1000;
    if (!item) problems.push("أحد مكونات الأوردر لم يعد موجوداً في المخزون");
    else if (!item.isActive) problems.push(`«${item.name}» مؤرشف في المخزون`);
    else if (num3(item.quantity) < needMore) {
      problems.push(`«${item.name}»: المطلوب إضافياً ${needMore} والمتاح ${num3(item.quantity)} ${item.unit}`);
    }
  }
  if (problems.length > 0) throw conflict(`لا يمكن تعديل الأوردر المنفّذ — ${problems.join(" | ")}`);

  const transitions: LowStockTransition[] = [];
  for (const id of ids) {
    const diffMilli = (afterNeeds.get(id) ?? 0) - (beforeNeeds.get(id) ?? 0);
    if (diffMilli === 0) continue;
    const item = byId.get(id);
    if (!item) continue;
    const before = num3(item.quantity);
    if (diffMilli > 0) {
      const qty = diffMilli / 1000;
      const after = round3(before - qty);
      await tx.inventoryItem.update({ where: { id }, data: { quantity: after } });
      await tx.inventoryMovement.create({
        data: {
          itemId: id,
          type: "OUT",
          previousBalance: before,
          delta: -qty,
          balanceAfter: after,
          unitPriceSnapshot: num2(item.unitPrice),
          reason: `تعديل إنتاج — ${orderLabel(beforeOrder)}`,
          referenceId: `sales:${beforeOrder.id}`,
          note: `خصم تلقائي عند تعديل أوردر منفّذ (${actionLabel})`,
          createdById: userId,
        },
      });
      transitions.push({
        id,
        name: item.name,
        unit: item.unit,
        beforeQty: before,
        afterQty: after,
        minQty: num3(item.minQuantity),
        wasAlertSent: item.lowAlertSent,
        isActive: item.isActive,
      });
    } else {
      const back = -diffMilli / 1000;
      const after = round3(before + back);
      await tx.inventoryItem.update({ where: { id }, data: { quantity: after } });
      await tx.inventoryMovement.create({
        data: {
          itemId: id,
          type: "RETURN",
          previousBalance: before,
          delta: back,
          balanceAfter: after,
          unitPriceSnapshot: num2(item.unitPrice),
          reason: `تعديل إنتاج — ${orderLabel(beforeOrder)}`,
          referenceId: `sales:${beforeOrder.id}`,
          note: `إعادة تلقائية عند تعديل أوردر منفّذ (${actionLabel})`,
          createdById: userId,
        },
      });
      transitions.push({
        id,
        name: item.name,
        unit: item.unit,
        beforeQty: before,
        afterQty: after,
        minQty: num3(item.minQuantity),
        wasAlertSent: item.lowAlertSent,
        isActive: item.isActive,
      });
    }
  }

  for (const line of afterOrder.lines) {
    for (const c of line.components) {
      if (!c.itemId || (c.unitCostSnapshot !== null && c.unitSellSnapshot !== null)) continue;
      const item = byId.get(c.itemId);
      if (!item) continue;
      await tx.salesOrderComponent.update({
        where: { id: c.id },
        data: { unitCostSnapshot: num2(item.unitPrice), unitSellSnapshot: num2(item.sellPrice) },
      });
    }
  }

  await tx.salesOrderStatusLog.create({
    data: { orderId: beforeOrder.id, event: "PRODUCTION_EDIT", fromValue: null, toValue: actionLabel.slice(0, 200), byId: userId },
  });

  const refreshed = await tx.salesOrder.findUniqueOrThrow({ where: { id: beforeOrder.id }, include: salesOrderInclude });
  return { order: refreshed, transitions };
}

async function syncLinkedAgentOrderLines(tx: Tx, salesOrderId: string) {
  const linked = await tx.agentOrder.findFirst({ where: { salesOrderId }, select: { id: true } });
  if (!linked) return;
  await tx.$queryRaw`SELECT "id" FROM "AgentOrder" WHERE "id" = ${linked.id} FOR UPDATE`;
  const so = await tx.salesOrder.findUniqueOrThrow({ where: { id: salesOrderId }, include: salesOrderInclude });
  await tx.agentOrderLine.deleteMany({ where: { orderId: linked.id } });
  for (const sl of so.lines) {
    await tx.agentOrderLine.create({
      data: {
        orderId: linked.id,
        productId: sl.productId,
        productName: sl.productName,
        quantity: sl.quantity,
        boxPrice: sl.boxPrice,
        components: {
          create: sl.components.map((c) => ({
            itemId: c.itemId,
            customName: c.customName,
            customPrice: c.customPrice,
            quantity: c.quantity,
          })),
        },
      },
    });
  }
  const exitCents = so.lines.reduce(
    (acc, l) => acc + (l.boxPrice !== null ? l.quantity * toCents(l.boxPrice) : orderSellCents([l]) + customComponentsCents([l])),
    0
  );
  const sellPriceStr = centsToDecimalString(exitCents);
  await tx.agentOrder.update({ where: { id: linked.id }, data: { sellPrice: sellPriceStr } });
  await tx.salesOrder.update({ where: { id: salesOrderId }, data: { agentSellPrice: sellPriceStr } });
}

async function withEditableOrder<T>(
  rawId: unknown,
  user: { id: string; role: Role },
  actionLabel: string,
  fn: (tx: Tx, orderId: string, cur: Awaited<ReturnType<typeof getOrder>>) => Promise<T>
) {
  const existing = await getOrder(rawId);
  const res = await prisma().$transaction(async (tx) => {
    await lockOrder(tx, existing.id);
    const cur = await tx.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, include: salesOrderInclude });
    if (cur.cancelledAt) throw conflict("هذا الأوردر ملغي ولا يمكن تعديله");
    const canEditExecuted = user.role === "ADMIN" || user.role === "MANAGER" || user.role === "SALES_SUPERVISOR";
    if (cur.status !== "REGISTERED") {
      if (cur.status === "EXECUTED" && cur.stockDeducted) {
        if (!canEditExecuted) throw conflict("تعديل الأوردر المنفّذ متاح لمشرف الإنتاج والإدارة فقط");
      } else {
        throw conflict("لا يمكن تعديل منتجات أوردر بعد تنفيذه أو شحنه أو تسليمه.");
      }
    }
    await fn(tx, existing.id, cur);
    let transitions: LowStockTransition[] = [];
    if (cur.status === "EXECUTED" && cur.stockDeducted) {
      const rec = await reconcileExecutedOrderStock(tx, cur, user.id, actionLabel);
      transitions = rec.transitions;
    }
    await syncLinkedAgentOrderLines(tx, existing.id);
    const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, include: salesOrderInclude });
    return { order, transitions };
  });
  await handleLowStockTransition(res.transitions);
  return res.order;
}

const compSignature = (list: { itemId: string | null; customName?: string | null; customPrice?: { toString(): string } | number | null; quantity: { toString(): string } | number }[]) =>
  list
    .map((c) =>
      c.itemId
        ? `i:${c.itemId}:${num3(c.quantity)}`
        : `c:${(c.customName ?? "").trim().toLowerCase()}:${c.customPrice ?? "null"}:${num3(c.quantity)}`
    )
    .sort()
    .join(",");

salesRouter.post(
  "/orders/:id/lines",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = addLineSchema.parse(req.body);
    const products = await loadActiveProducts([body.productId]);
    const product = products.get(body.productId)!;
    const stdSig = compSignature(product.components);
    const order = await withEditableOrder(req.params.id, req.user!, `إضافة منتج ${product.name}`, async (tx, orderId, cur) => {
      const candidates = await tx.salesOrderLine.findMany({
        where: { orderId, productId: product.id },
        select: { id: true, quantity: true, components: { select: { itemId: true, customName: true, customPrice: true, quantity: true } } },
      });
      // لا ندمج بنداً قياسياً مع بند عُدِّلت محتوياته (سواء من الفتاة أو منفّذ الأوردرات)
      const sameLine = candidates.find((l) => compSignature(l.components) === stdSig);
      if (sameLine) {
        await tx.salesOrderLine.update({ where: { id: sameLine.id }, data: { quantity: Math.min(sameLine.quantity + body.quantity, 1000) } });
      } else {
        await tx.salesOrderLine.create({
          data: {
            orderId,
            ...lineCreateData(product, body.quantity),
            ...(cur.agentId !== null && product.fixedPrice !== null ? { boxPrice: product.fixedPrice } : {}),
          },
        });
      }
    });
    res.status(201).json({ order: serializeOrderForUser(req, order) });
  })
);

salesRouter.patch(
  "/orders/:id/lines/:lineId",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = updateLineSchema.parse(req.body);
    const lineId = idOf(req.params.lineId);
    const order = await withEditableOrder(req.params.id, req.user!, `تعديل كمية منتج (${body.quantity})`, async (tx, orderId) => {
      const line = await tx.salesOrderLine.findFirst({ where: { id: lineId, orderId }, select: { id: true } });
      if (!line) throw notFound("البند غير موجود");
      await tx.salesOrderLine.update({ where: { id: line.id }, data: { quantity: body.quantity } });
    });
    res.json({ order: serializeOrderForUser(req, order) });
  })
);

salesRouter.delete(
  "/orders/:id/lines/:lineId",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const lineId = idOf(req.params.lineId);
    const order = await withEditableOrder(req.params.id, req.user!, "حذف منتج من الأوردر", async (tx, orderId) => {
      const lines = await tx.salesOrderLine.findMany({ where: { orderId }, select: { id: true } });
      if (!lines.some((l) => l.id === lineId)) throw notFound("البند غير موجود");
      if (lines.length === 1) throw badRequest("يجب أن يحتوي الأوردر على منتج واحد على الأقل. احذف الأوردر نفسه بدلاً من ذلك.");
      await tx.salesOrderLine.delete({ where: { id: lineId } });
    });
    res.json({ order: serializeOrderForUser(req, order) });
  })
);

// ===== مكوّنات بند داخل أوردر واحد =====
// المكوّنات منسوخة من المنتج الثابت، فتعديلها هنا يخص هذا الأوردر وحده ولا يغيّر المنتج ولا الأوردرات الأخرى.
// الكمية = كمية الوحدة الواحدة من المنتج (تُضرب في عدد المنتج في البند).
salesRouter.post(
  "/orders/:id/lines/:lineId/components",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = addOrderComponentSchema.parse(req.body);
    const lineId = idOf(req.params.lineId);
    await assertItemsUsable([{ itemId: body.itemId }], {
      accessoriesOnly: req.user!.role === "SALES_SUPERVISOR" || req.user!.role === "SALES_EDITOR",
    });
    const order = await withEditableOrder(req.params.id, req.user!, "إضافة مكوّن للأوردر", async (tx, orderId) => {
      const line = await tx.salesOrderLine.findFirst({
        where: { id: lineId, orderId },
        select: { id: true },
      });
      if (!line) throw notFound("البند غير موجود");
      const same = await tx.salesOrderComponent.findFirst({ where: { lineId: line.id, itemId: body.itemId } });
      if (same) {
        const merged = round3(num3(same.quantity) + body.quantity);
        if (merged > 1_000_000) throw badRequest("الكمية كبيرة جداً");
        await tx.salesOrderComponent.update({ where: { id: same.id }, data: { quantity: merged } });
      } else {
        const count = await tx.salesOrderComponent.count({ where: { lineId: line.id } });
        if (count >= 50) throw badRequest("عدد المكونات كبير جداً");
        await tx.salesOrderComponent.create({ data: { lineId: line.id, itemId: body.itemId, quantity: body.quantity } });
      }
    });
    res.status(201).json({ order: serializeOrderForUser(req, order) });
  })
);

salesRouter.patch(
  "/orders/:id/lines/:lineId/components/:componentId",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const body = updateOrderComponentSchema.parse(req.body);
    const lineId = idOf(req.params.lineId);
    const componentId = idOf(req.params.componentId);
    const order = await withEditableOrder(req.params.id, req.user!, `تعديل كمية مكوّن (${body.quantity})`, async (tx, orderId) => {
      const comp = await tx.salesOrderComponent.findFirst({ where: { id: componentId, lineId, line: { orderId } }, select: { id: true } });
      if (!comp) throw notFound("المكوّن غير موجود");
      await tx.salesOrderComponent.update({ where: { id: comp.id }, data: { quantity: body.quantity } });
    });
    res.json({ order: serializeOrderForUser(req, order) });
  })
);

salesRouter.delete(
  "/orders/:id/lines/:lineId/components/:componentId",
  requireSalesEdit,
  asyncHandler(async (req, res) => {
    const lineId = idOf(req.params.lineId);
    const componentId = idOf(req.params.componentId);
    const order = await withEditableOrder(req.params.id, req.user!, "حذف مكوّن من الأوردر", async (tx, orderId) => {
      const comps = await tx.salesOrderComponent.findMany({ where: { lineId, line: { orderId } }, select: { id: true } });
      if (!comps.some((c) => c.id === componentId)) throw notFound("المكوّن غير موجود");
      if (comps.length === 1) throw badRequest("يجب أن يحتوي المنتج على مكوّن واحد على الأقل. أزل المنتج من الأوردر بدلاً من ذلك.");
      await tx.salesOrderComponent.delete({ where: { id: componentId } });
    });
    res.json({ order: serializeOrderForUser(req, order) });
  })
);
