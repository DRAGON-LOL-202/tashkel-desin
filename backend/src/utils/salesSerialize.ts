import type { Prisma } from "../generated/prisma/client.ts";
import { workDateOf } from "./attendance.js";
import { calcTotalValue, num2, num3 } from "./inventorySerialize.js";

export const itemSelect = { id: true, name: true, unit: true, unitPrice: true, sellPrice: true, quantity: true, isActive: true } as const;

export const salesProductInclude = {
  components: { include: { item: { select: itemSelect } }, orderBy: { id: "asc" } },
} satisfies Prisma.SalesProductInclude;

export const salesOrderInclude = {
  createdBy: { select: { id: true, name: true } },
  agentOrder: { select: { customerName: true, customerPhone: true, customerAddress: true, notes: true, exportedAt: true } },
  lines: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { components: { include: { item: { select: itemSelect } }, orderBy: { id: "asc" } } },
  },
} satisfies Prisma.SalesOrderInclude;

export type SalesProductRow = Prisma.SalesProductGetPayload<{ include: typeof salesProductInclude }>;
export type SalesOrderRow = Prisma.SalesOrderGetPayload<{ include: typeof salesOrderInclude }>;

const toCents = (n: number) => Math.round(n * 100);
const fromCents = (c: number) => Math.round(c) / 100;

interface ComponentLike {
  id: string;
  itemId: string | null;
  customName?: string | null;
  customPrice?: { toString(): string } | null;
  quantity: { toString(): string };
  unitCostSnapshot?: { toString(): string } | null;
  unitSellSnapshot?: { toString(): string } | null;
  damaged?: boolean;
  item: { name: string; unit: string; unitPrice: { toString(): string }; sellPrice: { toString(): string }; quantity: { toString(): string }; isActive: boolean } | null;
}

function serializeComponent(c: ComponentLike) {
  const quantity = num3(c.quantity);
  if (!c.itemId || !c.item) {
    const customPrice = c.customPrice != null ? num2(c.customPrice) : null;
    return {
      id: c.id,
      itemId: null as string | null,
      itemName: c.customName ?? "محتوى إضافي",
      unit: "قطعة",
      quantity,
      unitCost: 0,
      unitSell: customPrice ?? 0,
      customPrice,
      available: 0,
      itemActive: true,
      damaged: false,
      isCustom: true,
    };
  }
  // بعد التنفيذ تُثبَّت الأسعار؛ قبله تُقرأ حيّة من المخزون
  const unitCost = c.unitCostSnapshot != null ? num2(c.unitCostSnapshot) : num2(c.item.unitPrice);
  const unitSell = c.unitSellSnapshot != null ? num2(c.unitSellSnapshot) : num2(c.item.sellPrice);
  return {
    id: c.id,
    itemId: c.itemId as string | null,
    itemName: c.item.name,
    unit: c.item.unit,
    quantity,
    unitCost,
    unitSell,
    customPrice: null as number | null,
    available: num3(c.item.quantity),
    itemActive: c.item.isActive,
    damaged: c.damaged === true,
    isCustom: false,
  };
}

function sumUnits(components: ReturnType<typeof serializeComponent>[]) {
  let cost = 0;
  let sell = 0;
  for (const c of components) {
    cost += toCents(calcTotalValue(c.quantity, c.unitCost));
    sell += toCents(calcTotalValue(c.quantity, c.unitSell));
  }
  return { costCents: cost, sellCents: sell };
}

function stripComponentMoney<T extends { unitCost: number; unitSell: number; customPrice?: number | null }>(
  c: T
): Omit<T, "unitCost" | "unitSell" | "customPrice"> {
  const { unitCost: _uc, unitSell: _us, customPrice: _cp, ...rest } = c;
  return rest;
}

/** مجموع سعر بيع مكونات المخزون في الأوردر بالقروش (بدون المحتوى الإضافي خارج المخزون): حيّ من المخزون قبل التنفيذ، ومثبَّت بعده */
export function orderSellCents(lines: { quantity: number; components: ComponentLike[] }[]): number {
  let total = 0;
  for (const l of lines) {
    total += sumUnits(l.components.filter((c) => c.itemId !== null && c.item !== null).map(serializeComponent)).sellCents * l.quantity;
  }
  return total;
}

/** مجموع أسعار المحتويات الإضافية خارج المخزون (ذات السعر المحدد) بالقروش */
export function customComponentsCents(
  lines: { quantity: number; components: { itemId: string | null; quantity: { toString(): string } | number | string; customPrice?: { toString(): string } | number | string | null }[] }[]
): number {
  let total = 0;
  for (const l of lines) {
    let unitCustomCents = 0;
    for (const c of l.components) {
      if (c.itemId !== null || c.customPrice === null || c.customPrice === undefined) continue;
      const qtyMilli = Math.round(num3(c.quantity) * 1000);
      unitCustomCents += Math.round((qtyMilli * toCents(Number(c.customPrice.toString()))) / 1000);
    }
    total += unitCustomCents * l.quantity;
  }
  return total;
}

export function serializeSalesProduct(p: SalesProductRow, opts?: { hideMoney?: boolean }) {
  const rawComponents = p.components.map(serializeComponent);
  if (opts?.hideMoney) {
    return {
      id: p.id,
      name: p.name,
      notes: p.notes,
      isActive: p.isActive,
      components: rawComponents.map(stripComponentMoney),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }
  const { costCents, sellCents } = sumUnits(rawComponents);
  return {
    id: p.id,
    name: p.name,
    fixedPrice: p.fixedPrice === null ? null : num2(p.fixedPrice),
    notes: p.notes,
    isActive: p.isActive,
    components: rawComponents,
    costPerUnit: fromCents(costCents),
    sellPerUnit: fromCents(sellCents),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

export function serializeSalesOrder(o: SalesOrderRow, opts?: { hideMoney?: boolean }) {
  const hideMoney = opts?.hideMoney === true;
  let costCents = 0;
  let sellCents = 0;
  let damagedCents = 0; // تكلفة المكونات التالفة (بسعر التكلفة المثبّت وقت التنفيذ)
  const needsMilli = new Map<string, { name: string; unit: string; available: number; active: boolean; milli: number }>();

  const lines = o.lines.map((l) => {
    const rawComponents = l.components.map(serializeComponent);
    const unit = sumUnits(rawComponents);
    costCents += unit.costCents * l.quantity;
    sellCents += unit.sellCents * l.quantity;
    for (const c of rawComponents) {
      if (!c.itemId) continue;
      if (c.damaged) damagedCents += toCents(calcTotalValue(c.quantity, c.unitCost)) * l.quantity;
      const cur = needsMilli.get(c.itemId) ?? { name: c.itemName, unit: c.unit, available: c.available, active: c.itemActive, milli: 0 };
      cur.milli += Math.round(c.quantity * 1000) * l.quantity;
      needsMilli.set(c.itemId, cur);
    }
    if (hideMoney) {
      return {
        id: l.id,
        productId: l.productId,
        productName: l.productName,
        quantity: l.quantity,
        components: rawComponents.map(stripComponentMoney),
      };
    }
    return {
      id: l.id,
      productId: l.productId,
      productName: l.productName,
      quantity: l.quantity,
      components: rawComponents,
      costPerUnit: fromCents(unit.costCents),
      sellPerUnit: fromCents(unit.sellCents),
      totalCost: fromCents(unit.costCents * l.quantity),
      totalSell: fromCents(unit.sellCents * l.quantity),
    };
  });

  // تنبيهات قبل التنفيذ فقط: نقص الرصيد أو مكوّن مؤرشف (التنفيذ سيرفض)
  const shortages: { itemId: string; itemName: string; unit: string; needed: number; available: number }[] = [];
  const archivedItems: string[] = [];
  if (!o.stockDeducted) {
    for (const [itemId, n] of needsMilli) {
      const needed = n.milli / 1000;
      if (!n.active) archivedItems.push(n.name);
      else if (needed > n.available) shortages.push({ itemId, itemName: n.name, unit: n.unit, needed, available: n.available });
    }
  }

  const today = workDateOf(new Date());
  const activePostponedTo =
    o.postponedTo && o.postponedTo > today && (o.status === "REGISTERED" || o.status === "EXECUTED") && !o.cancelledAt ? o.postponedTo : null;

  const base = {
    id: o.id,
    date: o.date,
    waybill: o.waybill,
    /** أوردر فتاة مصدَّر: بوليصته من تسلسلها ولا تُدخَل يدوياً */
    fromAgent: o.agentId != null,
    closerName: o.closerName,
    customerName: o.agentOrder?.customerName ?? "",
    customerPhone: o.agentOrder?.customerPhone ?? "",
    customerAddress: o.agentOrder?.customerAddress ?? "",
    customerNotes: o.agentOrder?.notes ?? "",
    status: o.status,
    stockDeducted: o.stockDeducted,
    notes: o.notes,
    createdById: o.createdById,
    createdByName: o.createdBy.name,
    createdAt: o.createdAt.toISOString(),
    exportedAt: o.agentOrder?.exportedAt ? o.agentOrder.exportedAt.toISOString() : null,
    updatedAt: o.updatedAt.toISOString(),
    lines,
    /** الشركة علّمت الأوردر «مرتجع» ليراجعه الموظف ويسجله (لا أثر على المخزون) */
    returnFlagged: o.returnFlagged,
    returnFlaggedAt: o.returnFlaggedAt ? o.returnFlaggedAt.toISOString() : null,
    sentToAccountantAt: o.sentToAccountantAt ? o.sentToAccountantAt.toISOString() : null,
    editFlagged: o.editFlagged,
    editNote: o.editNote ?? null,
    editFlaggedAt: o.editFlaggedAt ? o.editFlaggedAt.toISOString() : null,
    cancelFlagged: o.cancelFlagged,
    cancelFlagReason: o.cancelFlagReason ?? null,
    cancelFlaggedAt: o.cancelFlaggedAt ? o.cancelFlaggedAt.toISOString() : null,
    cancelled: o.cancelledAt != null,
    cancelledAt: o.cancelledAt ? o.cancelledAt.toISOString() : null,
    cancelReason: o.cancelReason ?? null,
    postponedTo: activePostponedTo,
    shortages,
    archivedItems,
  };

  if (hideMoney) return base;

  return {
    ...base,
    costTotal: fromCents(costCents),
    sellTotal: fromCents(sellCents),
    profit: fromCents(sellCents - costCents),
    /** تكلفة التالف في هذا الأوردر (يدخل في إجمالي التالف لليوم) */
    damagedTotal: fromCents(damagedCents),
  };
}

export type SerializedSalesOrder = ReturnType<typeof serializeSalesOrder>;
