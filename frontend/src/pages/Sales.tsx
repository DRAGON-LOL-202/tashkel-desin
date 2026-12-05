import { useCallback, useEffect, useMemo, useState } from "react";
import { Boxes, Download, Pencil, Plus, Receipt, Search, ShoppingBag, Trash2 } from "lucide-react";
import { AppLayout } from "../components/layout/AppLayout";
import { Header } from "../components/header/Header";
import { DateNavigator } from "../components/tasks/DateNavigator";
import { SalesOrderCard } from "../components/sales/SalesOrderCard";
import { NewOrderModal } from "../components/sales/NewOrderModal";
import { ProductEditorModal } from "../components/sales/ProductEditorModal";
import { SalesOrderWaybillModal } from "../components/sales/SalesOrderWaybillModal";
import { SalesProductsModal } from "../components/sales/SalesProductsModal";
import { SALES_STATUS_META, SALES_STATUS_ORDER } from "../components/sales/status";
import { categoryMatchesWarehouse } from "../components/inventory/groupCategories";
import { fmtMoney } from "../components/inventory/format";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState, LoadingState } from "../components/ui/StatusViews";
import { useToast } from "../components/ui/ToastProvider";
import { usePermissions } from "../hooks/usePermissions";
import { useResource } from "../hooks/useResource";
import { useSafeAction } from "../hooks/useSafeAction";
import { downloadSalesDaily, downloadSalesMonthly } from "../lib/exportSales";
import { formatArabicDate, monthRange, todayISO } from "../lib/date";
import type { SyncChannel } from "../lib/liveSync";
import { EMPTY_INVENTORY_DATA, inventoryService } from "../services/inventoryService";
import { salesService } from "../services/salesService";
import type { InventoryData, SalesOrder, SalesOrderPatch, SalesOrderStatus, SalesProduct, SalesProductInput } from "../types";

interface OrdersPayload {
  /** مفتاح الطلب (يوم أو بحث) حتى لا تظهر أوردرات يوم سابق أثناء تحميل يوم آخر */
  key: string;
  orders: SalesOrder[];
}

const NO_ORDERS: SalesOrder[] = [];
const NO_PAYLOAD: OrdersPayload = { key: "", orders: NO_ORDERS };
const NO_PRODUCTS: SalesProduct[] = [];
const NO_STRINGS: string[] = [];
const loadNoProducts = async () => NO_PRODUCTS;
const loadNoClosers = async () => NO_STRINGS;
const loadNoStock = async () => EMPTY_INVENTORY_DATA;
const SALES_CHANNELS: SyncChannel[] = ["sales"];
const INVENTORY_CHANNELS: SyncChannel[] = ["inventory"];

// المبيعات الإلكترونية: أوردرات يومية (بوليصة + مقفل + منتجات ثابتة بمحتوياتها من المخزون).
// التنفيذ يخصم المكونات من المخزون تلقائياً، والمرتجع يعيدها. التكلفة وسعر البيع يُحسبان من بيانات المخزون.
// ordersOnly = صفحة «أوردرات مبيعات إلكترونية»: نفس الأوردرات ونفس العمليات بدون أي حسابات أو مبالغ
// (لا تكلفة ولا بيع ولا ربح ولا تالف ولا تصدير Excel). إدارة المنتجات الثابتة متاحة فيها لكن بلا أسعار.
export function SalesView({ ordersOnly = false }: { ordersOnly?: boolean }) {
  const [date, setDate] = useState(todayISO());
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<SalesOrderStatus | "ALL" | "FLAGGED" | "EDIT_FLAGGED" | "CANCEL_FLAGGED">("ALL");
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [productsOpen, setProductsOpen] = useState(false);
  const [editor, setEditor] = useState<{ editing: SalesProduct | null } | null>(null);
  const [deletingOrder, setDeletingOrder] = useState<SalesOrder | null>(null);
  const [previewingOrderId, setPreviewingOrderId] = useState<string | null>(null);
  const [deletingProduct, setDeletingProduct] = useState<SalesProduct | null>(null);
  const [exporting, setExporting] = useState<"day" | "month" | null>(null);

  const { show } = useToast();
  const run = useSafeAction();
  const { isStaff, canFlagReturn, canEditSalesOrders, canDeleteSalesOrders, canChangeSalesOrderStatus, canShipDeliver, canManageSalesProducts } = usePermissions();

  useEffect(() => {
    const t = setTimeout(() => setQ(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const key = q ? `q:${q}` : `d:${date}`;
  const ordersLoader = useCallback(async (): Promise<OrdersPayload> => ({ key, orders: q ? await salesService.searchOrders(q) : await salesService.listOrders(date) }), [key, q, date]);
  const orders = useResource<OrdersPayload>(ordersLoader, NO_PAYLOAD, SALES_CHANNELS);
  const products = useResource<SalesProduct[]>(canEditSalesOrders ? salesService.listProducts : loadNoProducts, NO_PRODUCTS, SALES_CHANNELS);
  const closers = useResource<string[]>(canEditSalesOrders ? salesService.closers : loadNoClosers, NO_STRINGS, SALES_CHANNELS);
  const stockLoader = useMemo(
    () => (!canEditSalesOrders ? loadNoStock : isStaff ? () => inventoryService.list() : inventoryService.listForSalesPicker),
    [canEditSalesOrders, isStaff]
  );
  const stock = useResource<InventoryData>(stockLoader, EMPTY_INVENTORY_DATA, INVENTORY_CHANNELS);

  const refresh = useCallback(async () => {
    if (!canEditSalesOrders) {
      await orders.reload();
      return;
    }
    await Promise.all([orders.reload(), products.reload(), closers.reload(), stock.reload()]);
  }, [canEditSalesOrders, orders, products, closers, stock]);

  const stale = orders.data.key !== key;
  const dayOrders = useMemo(() => (stale ? NO_ORDERS : orders.data.orders), [stale, orders.data.orders]);
  const previewingOrder = useMemo(
    () => (previewingOrderId ? dayOrders.find((o) => o.id === previewingOrderId) ?? null : null),
    [previewingOrderId, dayOrders]
  );
  const visible = useMemo(
    () =>
      statusFilter === "ALL"
        ? dayOrders
        : statusFilter === "FLAGGED"
          ? dayOrders.filter((o) => o.returnFlagged && o.status !== "RETURNED")
          : statusFilter === "EDIT_FLAGGED"
            ? dayOrders.filter((o) => o.editFlagged && o.status !== "RETURNED")
            : statusFilter === "CANCEL_FLAGGED"
              ? dayOrders.filter((o) => o.cancelFlagged && o.status !== "RETURNED")
              : dayOrders.filter((o) => o.status === statusFilter),
    [dayOrders, statusFilter]
  );
  const activeProducts = useMemo(() => products.data.filter((p) => p.isActive && p.components.length > 0), [products.data]);
  const activeItems = useMemo(() => stock.data.items.filter((i) => i.isActive), [stock.data.items]);
  const accessoryCategoryIds = useMemo(
    () => new Set(stock.data.categories.filter((c) => categoryMatchesWarehouse(c, "ACCESSORIES_GIFTS")).map((c) => c.id)),
    [stock.data.categories]
  );
  const orderComponentItems = useMemo(
    () => activeItems.filter((i) => accessoryCategoryIds.has(i.categoryId)),
    [activeItems, accessoryCategoryIds]
  );

  // أرقام اليوم (بدون المرتجع) بدقة القروش
  const summary = useMemo(() => {
    let cost = 0;
    let sell = 0;
    let count = 0;
    for (const o of dayOrders) {
      if (o.status === "RETURNED") continue;
      count += 1;
      cost += Math.round((o.costTotal ?? 0) * 100);
      sell += Math.round((o.sellTotal ?? 0) * 100);
    }
    return { count, cost: cost / 100, sell: sell / 100, profit: (sell - cost) / 100 };
  }, [dayOrders]);

  // إجمالي تالف اليوم (من مرتجعات أوردرات هذا اليوم)
  const damaged = useMemo(() => {
    let cents = 0;
    let orders = 0;
    for (const o of dayOrders) {
      const dmg = o.damagedTotal ?? 0;
      if (o.status !== "RETURNED" || dmg <= 0) continue;
      orders += 1;
      cents += Math.round(dmg * 100);
    }
    return { total: cents / 100, orders };
  }, [dayOrders]);

  const flaggedCount = useMemo(() => dayOrders.filter((o) => o.returnFlagged && o.status !== "RETURNED").length, [dayOrders]);
  const editFlaggedCount = useMemo(() => dayOrders.filter((o) => o.editFlagged && o.status !== "RETURNED").length, [dayOrders]);
  const cancelFlaggedCount = useMemo(() => dayOrders.filter((o) => o.cancelFlagged && o.status !== "RETURNED").length, [dayOrders]);

  const countsByStatus = useMemo(() => {
    const m = new Map<SalesOrderStatus, number>();
    for (const o of dayOrders) m.set(o.status, (m.get(o.status) ?? 0) + 1);
    return m;
  }, [dayOrders]);

  // ===== الأوردرات =====
  const createOrder = async (input: Parameters<typeof salesService.createOrder>[0]) => {
    const r = await run(() => salesService.createOrder(input));
    if (r.ok) {
      setSearchInput("");
      setQ("");
      setStatusFilter("ALL");
      show("أُضيف الأوردر");
    }
    await refresh();
    return r.ok;
  };

  const quickAdd = (p: SalesProduct) => void createOrder({ date, lines: [{ productId: p.id, quantity: 1 }] });

  const patchOrder = async (o: SalesOrder, patch: SalesOrderPatch) => {
    const r = await run(() => salesService.updateOrder(o.id, patch));
    await refresh();
    return r.ok;
  };

  // نقل الأوردر إلى يوم آخر (تاريخه فقط؛ لا يمس الحالة ولا المخزون)
  const moveOrder = async (o: SalesOrder, newDate: string) => {
    const r = await run(() => salesService.updateOrder(o.id, { date: newDate }));
    await refresh();
    if (r.ok) show(`نُقل الأوردر إلى ${formatArabicDate(newDate, "d MMMM yyyy")}`);
    return r.ok;
  };

  const changeStatus = async (o: SalesOrder, status: SalesOrderStatus) => {
    const r = await run(() => salesService.updateOrder(o.id, { status }));
    await refresh();
    if (!r.ok) return;
    const was = o.stockDeducted;
    const now = r.value.stockDeducted;
    show(!was && now ? "تم التنفيذ وخُصمت المكونات من المخزون" : was && !now ? "أُعيدت المكونات إلى المخزون" : `تم تغيير الحالة إلى «${SALES_STATUS_META[status].label}»`);
  };

  // مرتجع مع تحديد التالف: التالف لا يعود للمخزون ويدخل في تالف اليوم
  const returnOrder = async (o: SalesOrder, damagedComponentIds: string[]) => {
    const r = await run(() => salesService.updateOrder(o.id, { status: "RETURNED", damagedComponentIds }));
    await refresh();
    if (r.ok) show(damagedComponentIds.length > 0 ? `تم المرتجع: ${damagedComponentIds.length} تالف، وأُعيد الباقي إلى المخزون` : "تم المرتجع وأُعيدت المكونات إلى المخزون");
    return r.ok;
  };

  // تصدير Excel: يومي (اليوم المختار) أو شهري (شهر اليوم المختار). يُجلب من الخادم وقت الضغط ليكون محدّثاً.
  const month = date.slice(0, 7);
  const exportExcel = async (kind: "day" | "month") => {
    if (exporting) return;
    setExporting(kind);
    try {
      const { from, to } = monthRange(month);
      const r = await run(() => (kind === "day" ? salesService.listOrders(date) : salesService.listOrdersRange(from, to)));
      if (!r.ok) return;
      if (r.value.length === 0) {
        show(kind === "day" ? "لا توجد أوردرات في هذا اليوم للتصدير" : "لا توجد أوردرات في هذا الشهر للتصدير");
        return;
      }
      if (kind === "day") downloadSalesDaily(date, r.value);
      else downloadSalesMonthly(month, r.value);
    } finally {
      setExporting(null);
    }
  };

  const confirmDeleteOrder = async () => {
    if (!deletingOrder) return;
    const target = deletingOrder;
    const r = await run(() => salesService.removeOrder(target.id));
    await refresh();
    if (r.ok) show(target.stockDeducted ? "حُذف الأوردر وأُعيدت مكوناته إلى المخزون" : "حُذف الأوردر");
  };

  const lineAction = (fn: (o: SalesOrder) => Promise<unknown>) => async (o: SalesOrder) => {
    await run(() => fn(o));
    await refresh();
  };
  const addLine = (o: SalesOrder, productId: string) => lineAction((x) => salesService.addLine(x.id, productId, 1))(o);
  const setLineQty = (o: SalesOrder, lineId: string, quantity: number) => lineAction((x) => salesService.setLineQuantity(x.id, lineId, quantity))(o);
  const removeLine = (o: SalesOrder, lineId: string) => lineAction((x) => salesService.removeLine(x.id, lineId))(o);
  // تعديل مكوّنات أوردر واحد (لا يغيّر المنتج الثابت ولا الأوردرات الأخرى)
  const addComponent = (o: SalesOrder, lineId: string, itemId: string) => lineAction((x) => salesService.addComponent(x.id, lineId, itemId, 1))(o);
  const setComponentQty = (o: SalesOrder, lineId: string, componentId: string, quantity: number) => lineAction((x) => salesService.setComponentQuantity(x.id, lineId, componentId, quantity))(o);
  const removeComponent = (o: SalesOrder, lineId: string, componentId: string) => lineAction((x) => salesService.removeComponent(x.id, lineId, componentId))(o);

  // ===== المنتجات الثابتة =====
  const submitProduct = async (input: SalesProductInput) => {
    const editing = editor?.editing ?? null;
    const r = await run(() => (editing ? salesService.updateProduct(editing.id, input) : salesService.createProduct(input)));
    await refresh();
    if (r.ok) show(editing ? "تم تحديث المنتج الثابت" : "أُضيف المنتج الثابت");
    return r.ok;
  };

  const toggleProduct = async (p: SalesProduct) => {
    const r = await run(() => salesService.updateProduct(p.id, { isActive: !p.isActive }));
    await refresh();
    if (r.ok) show(p.isActive ? "أُوقف المنتج" : "تم تفعيل المنتج");
  };

  const confirmDeleteProduct = async () => {
    if (!deletingProduct) return;
    const target = deletingProduct;
    const r = await run(() => salesService.removeProduct(target.id));
    await refresh();
    if (r.ok) show("حُذف المنتج الثابت");
  };

  const loading = (orders.loading || products.loading || stock.loading) && orders.data === NO_PAYLOAD;
  const error = orders.error ?? products.error;
  const searching = q !== "";

  return (
    <AppLayout
      headerSlot={(openMobileNav) => (
        <Header
          title={ordersOnly ? "أوردرات مبيعات إلكترونية" : "مبيعات إلكترونية"}
          description="أوردرات يومية من منتجات ثابتة، ويُخصم المخزون تلقائياً عند التنفيذ"
          onOpenMobileNav={openMobileNav}
          action={
            canEditSalesOrders ? (
              <Button size="sm" variant="secondary" icon={<Boxes size={15} />} onClick={() => setProductsOpen(true)}>
                <span className="hidden sm:inline">المنتجات الثابتة</span>
              </Button>
            ) : undefined
          }
        />
      )}
    >
      {loading ? (
        <LoadingState label="جارٍ تحميل المبيعات..." variant="cards" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void Promise.all([orders.retry(), products.retry()])} />
      ) : (
        <div className="flex flex-col gap-5">
          <DateNavigator value={date} onChange={(d) => { setDate(d); setSearchInput(""); setQ(""); }} />

          {/* تصدير Excel يومي وشهري */}
          {!ordersOnly && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="تصدير Excel">
            <Button variant="secondary" size="sm" icon={<Download size={15} />} disabled={exporting !== null} onClick={() => void exportExcel("day")}>
              {exporting === "day" ? "جارٍ التصدير..." : "Excel يومي"}
            </Button>
            <Button variant="secondary" size="sm" icon={<Download size={15} />} disabled={exporting !== null} onClick={() => void exportExcel("month")}>
              {exporting === "month" ? "جارٍ التصدير..." : `Excel شهري — ${formatArabicDate(`${month}-01`, "MMMM yyyy")}`}
            </Button>
          </div>
          )}

          {/* إضافة سريعة: اضغط على المنتج فيُضاف أوردر جديد بمحتوياته */}
          {canEditSalesOrders && (
          <section className="pp-panel flex flex-col gap-3 p-4" aria-label="إضافة أوردر">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-bold text-text">
                <ShoppingBag size={18} /> إضافة أوردر
              </h2>
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setNewOrderOpen(true)}>
                أوردر بعدة منتجات
              </Button>
            </div>
            {activeProducts.length === 0 ? (
              <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
                <span>لا توجد منتجات ثابتة بعد.</span>
                <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setEditor({ editing: null })}>
                  إنشاء أول منتج ثابت
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted">اضغط لإضافة أوردر لهذا اليوم:</span>
                {activeProducts.map((p) => (
                  <div key={p.id} className="inline-flex items-center gap-1">
                    <button type="button" onClick={() => quickAdd(p)} className="task-btn task-btn--secondary" title={p.components.map((c) => c.itemName).join("، ")}>
                      <Plus size={14} /> {p.name}
                    </button>
                    {canManageSalesProducts && (
                      <>
                        <button type="button" onClick={() => setEditor({ editing: p })} aria-label={`تعديل ${p.name}`} title="تعديل المنتج الثابت" className="task-icon-btn !h-8 !w-8">
                          <Pencil size={14} />
                        </button>
                        <button type="button" onClick={() => setDeletingProduct(p)} aria-label={`حذف ${p.name}`} title="حذف المنتج الثابت" className="task-icon-btn task-icon-btn--danger !h-8 !w-8">
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                ))}
                <button type="button" onClick={() => setEditor({ editing: null })} className="task-btn task-btn--ghost">
                  <Plus size={14} /> منتج ثابت جديد
                </button>
              </div>
            )}
          </section>
          )}

          {/* ملخص اليوم */}
          {!searching && (
            <div className={`grid grid-cols-2 gap-3 ${ordersOnly ? "lg:grid-cols-1" : "lg:grid-cols-5"}`} aria-label="ملخص اليوم">
              <div className="pp-card p-3.5">
                <p className="text-xs text-muted">عدد الأوردرات</p>
                <p className="mt-1 text-lg font-bold text-text">{summary.count}</p>
              </div>
              {!ordersOnly && (
                <>
              <div className="pp-card p-3.5">
                <p className="text-xs text-muted">إجمالي التكلفة</p>
                <p className="mt-1 text-lg font-bold text-text">{fmtMoney(summary.cost)}</p>
              </div>
              <div className="pp-card p-3.5">
                <p className="text-xs text-muted">إجمالي البيع</p>
                <p className="mt-1 text-lg font-bold text-primary-deep">{fmtMoney(summary.sell)}</p>
              </div>
              <div className="pp-card p-3.5">
                <p className="text-xs text-muted">الربح</p>
                <p className={`mt-1 text-lg font-bold ${summary.profit < 0 ? "text-problem" : "text-text"}`}>{fmtMoney(summary.profit)}</p>
              </div>
              <div className="pp-card p-3.5">
                <p className="text-xs text-muted">تالف اليوم{damaged.orders > 0 ? ` (${damaged.orders} أوردر)` : ""}</p>
                <p className={`mt-1 text-lg font-bold ${damaged.total > 0 ? "text-problem" : "text-text"}`}>{fmtMoney(damaged.total)}</p>
              </div>
                </>
              )}
            </div>
          )}

          {/* بحث وفلتر الحالة */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="فلتر الحالة">
              <button
                type="button"
                onClick={() => setStatusFilter("ALL")}
                aria-pressed={statusFilter === "ALL"}
                className={`task-btn !px-3 !py-1.5 !text-xs ${statusFilter === "ALL" ? "task-btn--primary" : "task-btn--secondary"}`}
              >
                الكل ({dayOrders.length})
              </button>
              {SALES_STATUS_ORDER.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatusFilter(s)}
                  aria-pressed={statusFilter === s}
                  className={`task-btn !px-3 !py-1.5 !text-xs ${statusFilter === s ? "task-btn--primary" : "task-btn--secondary"}`}
                >
                  {SALES_STATUS_META[s].label} ({countsByStatus.get(s) ?? 0})
                </button>
              ))}
              <button
                type="button"
                onClick={() => setStatusFilter("FLAGGED")}
                aria-pressed={statusFilter === "FLAGGED"}
                className={`task-btn !px-3 !py-1.5 !text-xs ${statusFilter === "FLAGGED" ? "task-btn--primary" : "task-btn--secondary"}`}
                title="أوردرات علّمتها الشركة مرتجع وتنتظر مراجعة الموظف"
              >
                بانتظار مراجعة المرتجع ({flaggedCount})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("EDIT_FLAGGED")}
                aria-pressed={statusFilter === "EDIT_FLAGGED"}
                className={`task-btn !px-3 !py-1.5 !text-xs ${statusFilter === "EDIT_FLAGGED" ? "task-btn--primary" : "task-btn--secondary"}`}
                title="أوردرات أرسلت مشرفة الفتيات ملاحظة تعديل عليها للإنتاج"
              >
                طلب تعديل ({editFlaggedCount})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("CANCEL_FLAGGED")}
                aria-pressed={statusFilter === "CANCEL_FLAGGED"}
                className={`task-btn !px-3 !py-1.5 !text-xs ${statusFilter === "CANCEL_FLAGGED" ? "task-btn--primary" : "task-btn--secondary"}`}
                title="أوردرات منفَّذة معلَّمة بطلب إلغاء بانتظار مراجعة الإنتاج"
              >
                طلب إلغاء ({cancelFlaggedCount})
              </button>
            </div>
            <div className="relative lg:w-72">
              <Search size={16} className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-muted" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ابحث برقم البوليصة أو المقفل (كل الأيام)"
                aria-label="بحث في الأوردرات"
                className="pp-input pp-input--icon"
              />
            </div>
          </div>

          {/* الأوردرات */}
          {stale ? (
            <LoadingState label="جارٍ التحميل..." />
          ) : visible.length === 0 ? (
            <div className="pp-panel">
              <EmptyState
                icon={<Receipt size={24} />}
                title={searching ? "لا توجد أوردرات مطابقة" : dayOrders.length === 0 ? "لا توجد أوردرات في هذا اليوم" : "لا توجد أوردرات بهذه الحالة"}
                description={searching ? "جرّب رقم بوليصة أو اسم مقفل آخر." : dayOrders.length === 0 ? "اضغط على أحد المنتجات أعلاه لإضافة أوردر." : undefined}
              />
            </div>
          ) : (
            <div className="grid items-start gap-3 xl:grid-cols-2 2xl:grid-cols-3">
              {visible.map((o) => (
                <SalesOrderCard
                  key={o.id}
                  order={o}
                  index={dayOrders.findIndex((x) => x.id === o.id) + 1}
                  showDate={searching}
                  products={products.data}
                  closers={closers.data}
                  onPatch={patchOrder}
                  onStatus={changeStatus}
                  onReturn={returnOrder}
                  onMove={moveOrder}
                  onDelete={setDeletingOrder}
                  onAddLine={addLine}
                  onSetLineQty={setLineQty}
                  onRemoveLine={removeLine}
                  items={orderComponentItems}
                  onAddComponent={addComponent}
                  onSetComponentQty={setComponentQty}
                  onRemoveComponent={removeComponent}
                  hideMoney={ordersOnly}
                  canFlagReturn={canFlagReturn}
                  canEditOrder={canEditSalesOrders}
                  canDeleteOrder={canDeleteSalesOrders}
                  canPreviewWaybill={ordersOnly}
                  onPreviewWaybill={ordersOnly ? (ord) => setPreviewingOrderId(ord.id) : undefined}
                  canChangeStatus={canChangeSalesOrderStatus}
                  canShipDeliver={canShipDeliver}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {ordersOnly && (
        <SalesOrderWaybillModal
          open={!!previewingOrder}
          order={previewingOrder}
          onClose={() => setPreviewingOrderId(null)}
        />
      )}

      {newOrderOpen && canEditSalesOrders && <NewOrderModal open onClose={() => setNewOrderOpen(false)} date={date} products={products.data} closers={closers.data} onSubmit={createOrder} hideMoney={ordersOnly} />}

      {canEditSalesOrders && (
        <SalesProductsModal
          hideMoney={ordersOnly}
          showFixedPrice={isStaff}
          canManageProducts={canManageSalesProducts}
          open={productsOpen}
          onClose={() => setProductsOpen(false)}
          products={products.data}
          onCreate={() => setEditor({ editing: null })}
          onEdit={(p) => setEditor({ editing: p })}
          onToggleActive={(p) => void toggleProduct(p)}
          onDelete={setDeletingProduct}
        />
      )}

      {editor && (
        <ProductEditorModal
          key={editor.editing?.id ?? "new"}
          open
          onClose={() => setEditor(null)}
          editing={editor.editing}
          items={activeItems}
          categories={stock.data.categories}
          onSubmit={submitProduct}
          hideMoney={ordersOnly}
          canEditFixedPrice={isStaff}
        />
      )}

      <ConfirmDialog
        open={!!deletingOrder}
        onClose={() => setDeletingOrder(null)}
        onConfirm={() => void confirmDeleteOrder()}
        title="حذف الأوردر؟"
        description={
          deletingOrder?.stockDeducted
            ? "الأوردر منفّذ؛ ستُعاد مكوناته المخصومة إلى المخزون ثم يُحذف نهائياً (ومعه سجل الفتاة إن وُجد)."
            : "سيُحذف الأوردر نهائياً (ومعه سجل الفتاة إن وُجد دون مساس بالمخزون)."
        }
        confirmLabel="حذف"
      />
      <ConfirmDialog
        open={!!deletingProduct}
        onClose={() => setDeletingProduct(null)}
        onConfirm={() => void confirmDeleteProduct()}
        title={deletingProduct ? `حذف «${deletingProduct.name}»؟` : "حذف المنتج؟"}
        description="لن تتأثر الأوردرات السابقة؛ ويمكنك إيقافه بدل حذفه."
        confirmLabel="حذف"
      />
    </AppLayout>
  );
}

export default function SalesPage() {
  return <SalesView />;
}
