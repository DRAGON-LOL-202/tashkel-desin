import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, Eye, Flag, PackageCheck, RotateCcw, Search, User } from "lucide-react";
import { AppLayout } from "../components/layout/AppLayout";
import { Header } from "../components/header/Header";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState } from "../components/ui/EmptyState";
import { Input } from "../components/ui/Field";
import { ErrorState, LoadingState } from "../components/ui/StatusViews";
import { useToast } from "../components/ui/ToastProvider";
import { fmtQty } from "../components/inventory/format";
import { ReturnOrderModal } from "../components/sales/ReturnOrderModal";
import { SalesOrderWaybillModal } from "../components/sales/SalesOrderWaybillModal";
import { SALES_STATUS_META } from "../components/sales/status";
import { usePermissions } from "../hooks/usePermissions";
import { useResource } from "../hooks/useResource";
import { useSafeAction } from "../hooks/useSafeAction";
import { formatArabicDate } from "../lib/date";
import type { SyncChannel } from "../lib/liveSync";
import { salesService } from "../services/salesService";
import type { SalesOrder } from "../types";

type QueueFilter = "all" | "return" | "cancel";

const NO_ORDERS: SalesOrder[] = [];
const SYNC_CHANNELS: SyncChannel[] = ["sales", "accounting", "inventory"];

// صفحة «المرتجعات» لفريق الإنتاج (الإدارة + مشرف الإنتاج/المبيعات + منفّذ الأوردرات + التعبئة):
// تعرض كل الأوردرات المعلَّمة كمرتجع أو المعلَّمة كملغي بانتظار المراجعة وتأكيد إعادتها للمخزون (تختفي تلقائياً بعد الإرجاع).
export default function SalesReturnsPage() {
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [previewOrder, setPreviewOrder] = useState<SalesOrder | null>(null);
  const [modalAction, setModalAction] = useState<{ order: SalesOrder; mode: "return" | "cancel" } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const { show } = useToast();
  const run = useSafeAction();
  const { isStaff, canChangeSalesOrderStatus } = usePermissions();

  useEffect(() => {
    const t = setTimeout(() => setQ(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loader = useCallback(() => salesService.listReturnsQueue(q || undefined), [q]);
  const orders = useResource<SalesOrder[]>(loader, NO_ORDERS, SYNC_CHANNELS);

  const counts = useMemo(() => {
    let returnCount = 0;
    let cancelCount = 0;
    for (const o of orders.data) {
      if (o.returnFlagged) returnCount += 1;
      if (o.cancelFlagged) cancelCount += 1;
    }
    return { all: orders.data.length, return: returnCount, cancel: cancelCount };
  }, [orders.data]);

  const visible = useMemo(() => {
    if (filter === "return") return orders.data.filter((o) => o.returnFlagged);
    if (filter === "cancel") return orders.data.filter((o) => o.cancelFlagged);
    return orders.data;
  }, [orders.data, filter]);

  const confirmReturn = async (order: SalesOrder, damagedComponentIds: string[]): Promise<boolean> => {
    setBusyId(order.id);
    try {
      const r = await run(() =>
        salesService.updateOrder(order.id, {
          status: "RETURNED",
          ...(order.stockDeducted ? { damagedComponentIds } : {}),
        })
      );
      if (r.ok) {
        show(
          order.stockDeducted
            ? "تم تسجيل الأوردر كمرتجع وإعادة المكونات السليمة للمخزون"
            : "تم تسجيل الأوردر كمرتجع"
        );
        await orders.reload();
      }
      return r.ok;
    } finally {
      setBusyId(null);
    }
  };

  const confirmCancel = async (order: SalesOrder, damagedComponentIds: string[]): Promise<boolean> => {
    setBusyId(order.id);
    try {
      const r = await run(() => salesService.confirmCancelOrder(order.id, damagedComponentIds));
      if (r.ok) {
        show("تم تأكيد إلغاء الأوردر وإعادة المكونات السليمة للمخزون");
        await orders.reload();
      }
      return r.ok;
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppLayout
      headerSlot={(openMobileNav) => (
        <Header
          title="المرتجعات"
          description="الأوردرات المعلَّمة كمرتجع أو كملغي بانتظار المراجعة وتأكيد الإرجاع للمخزون"
          onOpenMobileNav={openMobileNav}
        />
      )}
    >
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="تصفية المرتجعات">
          {(
            [
              { key: "all", label: "الكل", count: counts.all },
              { key: "return", label: "معلَّم كمرتجع", count: counts.return },
              { key: "cancel", label: "معلَّم كملغي", count: counts.cancel },
            ] as const
          ).map((t) => {
            const active = filter === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(t.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "border-primary-deep bg-primary/15 text-primary-deep"
                    : "border-border bg-surface text-muted hover:text-text"
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums leading-none ${
                    active ? "bg-primary-deep text-background" : "bg-border/70 text-muted"
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative sm:w-72">
          <Search size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="بحث بالبوليصة، العميل أو المقفل..."
            aria-label="بحث في المرتجعات"
            className="!pr-9"
          />
        </div>
      </div>

      {orders.loading ? (
        <LoadingState variant="cards" />
      ) : orders.error ? (
        <ErrorState message={orders.error} onRetry={() => void orders.retry()} />
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            icon={<RotateCcw size={26} />}
            title={q || filter !== "all" ? "لا توجد أوردرات مطابقة" : "لا توجد مرتجعات أو طلبات إلغاء معلّقة"}
            description={
              q || filter !== "all"
                ? "جرّب تغيير البحث أو التبويب."
                : "تظهر هنا الأوردرات المعلَّمة كمرتجع أو كملغي حتى يتم تأكيد إرجاع مكوناتها للمخزون."
            }
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {visible.map((order) => {
            const meta = SALES_STATUS_META[order.status];
            const isBusy = busyId === order.id;
            return (
              <Card key={order.id} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-bold tabular-nums text-text">
                    {order.waybill ? `بوليصة ${order.waybill}` : `أوردر #${order.id.slice(-6)}`}
                  </span>
                  <Badge color={meta.color}>{meta.label}</Badge>
                  {order.returnFlagged && (
                    <Badge color="#D64545">معلَّم كمرتجع</Badge>
                  )}
                  {order.cancelFlagged && (
                    <Badge color="#C62828">معلَّم كملغي</Badge>
                  )}
                  {order.stockDeducted && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-primary-deep">
                      <PackageCheck size={14} /> مخصوم من المخزون
                    </span>
                  )}
                  <span className="ms-auto text-xs text-muted">{formatArabicDate(order.date, "EEEE، d MMMM yyyy")}</span>
                  <span className="inline-flex items-center gap-1 text-xs text-muted">
                    <User size={13} /> {order.closerName || order.createdByName}
                  </span>
                </div>

                {(order.customerName || order.customerPhone || order.customerAddress || order.customerNotes || order.notes) && (
                  <div className="mt-2.5 grid grid-cols-1 gap-1 text-xs text-muted sm:grid-cols-2">
                    {(order.customerName || order.customerPhone) && (
                      <p className="text-text">
                        {order.customerName || "—"}
                        {order.customerPhone && (
                          <span dir="ltr" className="ms-2 text-muted">
                            {order.customerPhone}
                          </span>
                        )}
                      </p>
                    )}
                    {order.customerAddress && <p>{order.customerAddress}</p>}
                    {(order.customerNotes || order.notes) && (
                      <p className="sm:col-span-2">ملاحظات: {order.customerNotes || order.notes}</p>
                    )}
                  </div>
                )}

                {order.cancelFlagged && order.cancelFlagReason && (
                  <div className="mt-2.5 flex items-start gap-2 rounded-control border border-problem/40 bg-problem/10 px-3 py-2 text-xs text-problem" role="status">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span className="font-semibold">سبب طلب الإلغاء: {order.cancelFlagReason}</span>
                  </div>
                )}

                {order.returnFlagged && (
                  <div className="mt-2 flex items-center gap-2 rounded-control border border-problem/35 bg-problem/5 px-3 py-1.5 text-xs text-problem" role="status">
                    <Flag size={13} className="shrink-0 fill-current" />
                    <span>معلَّم كمرتجع بانتظار المراجعة وتأكيد إرجاعه للمخزون.</span>
                  </div>
                )}

                {/* المحتويات المطلوب استردادها للمخزون — بدون أي أسعار */}
                <div className="mt-3 flex flex-col gap-2">
                  {order.lines.map((line) => (
                    <div key={line.id} className="rounded-control border border-border/70 bg-background/50 p-2.5">
                      <p className="mb-1.5 text-xs font-bold text-text">
                        {line.productName} <span dir="ltr" className="text-muted">× {line.quantity}</span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {line.components.map((c) => (
                          <span
                            key={c.id}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text"
                          >
                            <span>{c.itemName}</span>
                            {(c.isCustom || !c.itemId) && (
                              <span className="rounded bg-primary/15 px-1 text-[10px] font-semibold text-primary-deep">خارج المخزون</span>
                            )}
                            <span dir="ltr" className="font-bold text-primary-deep">
                              × {fmtQty(c.quantity * line.quantity)} {c.unit}
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  {!canChangeSalesOrderStatus && (
                    <span className="me-auto text-xs text-muted">
                      للمراجعة فقط — تأكيد الإرجاع للمخزون من صلاحية مشرف الإنتاج أو الإدارة
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Eye size={14} />}
                    onClick={() => setPreviewOrder(order)}
                  >
                    معاينة البوليصة
                  </Button>

                  {canChangeSalesOrderStatus && order.returnFlagged && (
                    <Button
                      size="sm"
                      disabled={isBusy}
                      icon={<CheckCircle2 size={14} />}
                      onClick={() => {
                        if (order.stockDeducted) setModalAction({ order, mode: "return" });
                        else void confirmReturn(order, []);
                      }}
                    >
                      تأكيد المرتجع وإعادة للمخزون
                    </Button>
                  )}

                  {canChangeSalesOrderStatus && order.cancelFlagged && (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={isBusy}
                      icon={<Ban size={14} />}
                      onClick={() => {
                        if (order.stockDeducted) setModalAction({ order, mode: "cancel" });
                        else void confirmCancel(order, []);
                      }}
                    >
                      تأكيد الإلغاء وإعادة للمخزون
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <SalesOrderWaybillModal
        open={!!previewOrder}
        order={previewOrder}
        onClose={() => setPreviewOrder(null)}
      />

      {modalAction && (
        <ReturnOrderModal
          open
          order={modalAction.order}
          mode={modalAction.mode}
          hideMoney={!isStaff}
          onClose={() => setModalAction(null)}
          onConfirm={(damagedIds) =>
            modalAction.mode === "cancel"
              ? confirmCancel(modalAction.order, damagedIds)
              : confirmReturn(modalAction.order, damagedIds)
          }
        />
      )}
    </AppLayout>
  );
}
