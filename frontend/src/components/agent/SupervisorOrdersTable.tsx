import { useState } from "react";
import { Ban, CalendarClock, CheckCircle2, Eye, Flag, Pencil, Phone, Send } from "lucide-react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { fmtMoney } from "../inventory/format";
import { formatArabicDate, formatArabicTime } from "../../lib/date";
import { waybillFromAgentOrder } from "../../lib/waybillPdf";
import { agentOrderBadge } from "./meta";
import { WaybillPreviewModal } from "./WaybillPreviewModal";
import type { SupervisorAgentOrder } from "../../types";

interface SupervisorOrdersTableProps {
  orders: SupervisorAgentOrder[];
  selectionMode?: "send" | "export" | "none";
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: (checked: boolean) => void;
  onEditOne: (o: SupervisorAgentOrder) => void;
  onExportOne: (o: SupervisorAgentOrder) => void;
  onSendOne: (o: SupervisorAgentOrder) => void;
  onEditFlagOne: (o: SupervisorAgentOrder, flagged: boolean) => void;
  onReturnFlagOne: (o: SupervisorAgentOrder, flagged: boolean) => void;
  onCancelFlagOne: (o: SupervisorAgentOrder, flagged: boolean) => void;
  onPostponeOne: (o: SupervisorAgentOrder) => void;
  onCancelOne: (o: SupervisorAgentOrder) => void;
}

function initialChar(name: string): string {
  const clean = name.trim();
  return clean ? clean[0] : "؟";
}

export function isSupervisorSelectable(o: SupervisorAgentOrder, selectionMode: "send" | "export" | "none"): boolean {
  if (selectionMode === "export") return o.status === "DRAFT" && !o.isPostponed;
  if (selectionMode === "send") {
    return (
      o.status === "EXPORTED" &&
      o.salesStatus === "EXECUTED" &&
      !o.sentToAccountantAt &&
      !o.cancelFlagged &&
      !o.isPostponed
    );
  }
  return false;
}

// جدول مشرفة الفتيات: يدعم المتابعة بعد التنفيذ والإرسال للمحاسب، التأجيلات، والأوردرات غير المصدَّرة
export function SupervisorOrdersTable({
  orders,
  selectionMode = "none",
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onEditOne,
  onExportOne,
  onSendOne,
  onEditFlagOne,
  onReturnFlagOne,
  onCancelFlagOne,
  onPostponeOne,
  onCancelOne,
}: SupervisorOrdersTableProps) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewOrder = previewId ? orders.find((x) => x.id === previewId) ?? null : null;
  const selectable = selectionMode === "none" ? [] : orders.filter((o) => isSupervisorSelectable(o, selectionMode));
  const allSelected = selectable.length > 0 && selectable.every((o) => selectedIds.has(o.id));
  const showSelection = selectionMode !== "none";

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-right text-sm">
          <thead>
            <tr className="border-b border-border bg-primary/10 text-xs font-semibold text-muted dark:bg-[#0c2720]">
              {showSelection && (
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    aria-label={selectionMode === "send" ? "تحديد كل الأوردرات الجاهزة للإرسال للمحاسب" : "تحديد كل الأوردرات غير المصدّرة المعروضة"}
                    disabled={selectable.length === 0}
                    checked={allSelected}
                    onChange={(e) => onToggleSelectAll(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-primary-deep disabled:cursor-not-allowed disabled:opacity-40"
                  />
                </th>
              )}
              <th className="whitespace-nowrap px-3 py-3">رقم البوليصة</th>
              <th className="whitespace-nowrap px-4 py-3">اسم العميل</th>
              <th className="whitespace-nowrap px-4 py-3">الأوردر والقيمة</th>
              <th className="whitespace-nowrap px-4 py-3">التاريخ</th>
              <th className="whitespace-nowrap px-4 py-3">الحالة</th>
              <th className="whitespace-nowrap px-4 py-3">الفتاة</th>
              <th className="whitespace-nowrap px-4 py-3">إجراء</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {orders.map((o) => {
              const isDraft = o.status === "DRAFT";
              const isRegistered = o.status === "EXPORTED" && (o.salesStatus === null || o.salesStatus === "REGISTERED");
              const isExecuted = o.status === "EXPORTED" && o.salesStatus === "EXECUTED";
              const isSentToAccountant = Boolean(o.sentToAccountantAt) || o.salesStatus === "SHIPPED" || o.salesStatus === "DELIVERED" || o.salesStatus === "RETURNED";
              const canEditOrder = isDraft || isRegistered;
              const canExport = isDraft && !o.isPostponed;
              const canSend = isExecuted && !o.sentToAccountantAt && !o.cancelFlagged && !o.isPostponed;
              const canPostpone = isDraft || isRegistered || (isExecuted && !o.sentToAccountantAt);
              const canFlagReturn = o.status === "EXPORTED" && o.salesStatus !== null && o.salesStatus !== "REGISTERED" && o.salesStatus !== "RETURNED";
              const canFlagEditOrCancel = isExecuted && !o.sentToAccountantAt;
              const canSelect = isSupervisorSelectable(o, selectionMode);
              const isChecked = canSelect && selectedIds.has(o.id);
              const badge = agentOrderBadge(o);
              const displayCustomer = o.customerName || "—";

              return (
                <tr
                  key={o.id}
                  style={{ contain: "layout style" }}
                  className={`transition-colors hover:bg-primary/5 dark:hover:bg-[#103027]/70 ${
                    isChecked ? "bg-primary/10 dark:bg-[#12372c]/70" : ""
                  }`}
                >
                  {showSelection && (
                    <td className="px-3 py-3 text-center align-middle">
                      <input
                        type="checkbox"
                        aria-label={`تحديد بوليصة ${o.waybill || o.id}`}
                        disabled={!canSelect}
                        checked={isChecked}
                        onChange={() => onToggleSelect(o.id)}
                        className="h-4 w-4 cursor-pointer accent-primary-deep disabled:cursor-not-allowed disabled:opacity-30"
                      />
                    </td>
                  )}

                  <td className="whitespace-nowrap px-3 py-3 align-middle">
                    <span className="font-bold tabular-nums text-primary-deep">{o.waybill || "—"}</span>
                  </td>

                  <td className="px-4 py-3 align-middle">
                    <div className="flex items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary-deep/25 bg-primary/15 text-xs font-bold text-primary-deep"
                      >
                        {initialChar(displayCustomer)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-text" title={displayCustomer}>
                          {displayCustomer}
                        </p>
                        {o.customerPhone && (
                          <p dir="ltr" className="mt-0.5 flex items-center justify-end gap-1 text-[11px] tabular-nums text-muted">
                            <Phone size={10} />
                            <span>{o.customerPhone}</span>
                          </p>
                        )}
                      </div>
                    </div>
                  </td>

                  <td className="max-w-[240px] px-4 py-3 align-middle">
                    <p className="truncate font-medium text-text" title={o.boxName}>
                      {o.boxName || "—"}
                    </p>
                    <p className="mt-0.5 text-xs font-semibold tabular-nums text-muted">
                      {fmtMoney(o.sellPrice)}
                      {o.shippingPrice != null && (
                        <span className="ms-1.5 font-normal">+ شحن {fmtMoney(o.shippingPrice)}</span>
                      )}
                      {(o.deposit ?? 0) > 0 && (
                        <span className="ms-1.5 text-accent">- عربون {fmtMoney(o.deposit ?? 0)}</span>
                      )}
                    </p>
                  </td>

                  <td className="whitespace-nowrap px-4 py-3 align-middle text-xs text-muted">
                    <div>{formatArabicDate(o.date, "EEEE، d MMMM yyyy")}</div>
                    {o.exportedAt && (
                      <div className="mt-0.5 text-[11px] tabular-nums text-muted/80">
                        تصدير: {formatArabicDate(o.exportedAt, "d MMM")} — {formatArabicTime(o.exportedAt)}
                      </div>
                    )}
                    {o.shippedAt && (
                      <div className="mt-0.5 text-[11px] tabular-nums text-primary-deep">
                        شحن: {formatArabicDate(o.shippedAt, "d MMM")} — {formatArabicTime(o.shippedAt)}
                      </div>
                    )}
                  </td>

                  <td className="max-w-[210px] px-4 py-3 align-middle">
                    <div className="flex flex-col items-start gap-1">
                      <Badge color={badge.color}>{badge.label}</Badge>
                      {o.editFlagged && o.editNote && (
                        <span className="max-w-full truncate text-[11px] font-medium text-[#D97706]" title={`تعديل: ${o.editNote}`}>
                          تعديل: {o.editNote}
                        </span>
                      )}
                      {o.cancelFlagged && o.cancelFlagReason && (
                        <span className="max-w-full truncate text-[11px] font-medium text-problem" title={`طلب إلغاء: ${o.cancelFlagReason}`}>
                          إلغاء: {o.cancelFlagReason}
                        </span>
                      )}
                      {o.status === "CANCELLED" && o.cancelReason && (
                        <span className="max-w-full truncate text-[11px] text-problem" title={o.cancelReason}>
                          {o.cancelReason}
                        </span>
                      )}
                      {o.status === "CANCELLED" && o.cancelledByName && (
                        <span className="max-w-full truncate text-[11px] text-muted" title={`ألغاه: ${o.cancelledByName}`}>
                          ألغاه: {o.cancelledByName}
                        </span>
                      )}
                      {o.status === "EXPORTED" && o.exportedByName && !isSentToAccountant && (
                        <span className="max-w-full truncate text-[11px] text-muted" title={`صدّره: ${o.exportedByName}`}>
                          بواسطة: {o.exportedByName}
                        </span>
                      )}
                      {o.isPostponed && o.postponedTo && (
                        <span className="max-w-full truncate text-[11px] font-medium text-[#7C3AED]">
                          حتى: {formatArabicDate(o.postponedTo, "d MMMM yyyy")}
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="whitespace-nowrap px-4 py-3 align-middle text-xs font-medium text-text">
                    <div>{o.agentName || "—"}</div>
                    {o.salesPageName && (
                      <div className="mt-0.5 text-[11px] font-normal text-primary-deep">{o.salesPageName}</div>
                    )}
                  </td>

                  <td className="whitespace-nowrap px-4 py-3 align-middle">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`معاينة بوليصة ${o.waybill || o.id}`}
                        title="معاينة البوليصة"
                        onClick={() => setPreviewId(o.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-control border border-border text-muted transition-colors hover:border-primary-deep/50 hover:bg-primary/10 hover:text-primary-deep"
                      >
                        <Eye size={15} />
                      </button>

                      {canSend && (
                        <Button
                          size="sm"
                          icon={<CheckCircle2 size={13} />}
                          onClick={() => onSendOne(o)}
                        >
                          إرسال للمحاسب
                        </Button>
                      )}

                      {canEditOrder && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil size={13} />}
                          onClick={() => onEditOne(o)}
                        >
                          تعديل
                        </Button>
                      )}

                      {canExport && (
                        <Button
                          size="sm"
                          icon={<Send size={13} />}
                          onClick={() => onExportOne(o)}
                        >
                          تصدير للإنتاج
                        </Button>
                      )}

                      {canFlagEditOrCancel && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil size={13} />}
                          onClick={() => onEditFlagOne(o, !o.editFlagged)}
                        >
                          {o.editFlagged ? "إلغاء التعديل" : "ملاحظة تعديل"}
                        </Button>
                      )}

                      {canFlagReturn && (
                        <Button
                          size="sm"
                          variant={o.returnFlagged ? "danger" : "secondary"}
                          icon={<Flag size={13} />}
                          onClick={() => onReturnFlagOne(o, !o.returnFlagged)}
                        >
                          {o.returnFlagged ? "إلغاء المرتجع" : "مرتجع"}
                        </Button>
                      )}

                      {canFlagEditOrCancel && (
                        <Button
                          size="sm"
                          variant={o.cancelFlagged ? "secondary" : "danger"}
                          icon={<Ban size={13} />}
                          onClick={() => onCancelFlagOne(o, !o.cancelFlagged)}
                        >
                          {o.cancelFlagged ? "إلغاء طلب الإلغاء" : "تعليم كـ ملغي"}
                        </Button>
                      )}

                      {canPostpone && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<CalendarClock size={13} />}
                          onClick={() => onPostponeOne(o)}
                        >
                          {o.isPostponed ? "تعديل التأجيل" : "تأجيل"}
                        </Button>
                      )}

                      {(isDraft || isRegistered) && (
                        <Button
                          size="sm"
                          variant="danger"
                          icon={<Ban size={13} />}
                          onClick={() => onCancelOne(o)}
                        >
                          إلغاء الأوردر
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {previewOrder && (
        <WaybillPreviewModal
          key={previewOrder.id}
          open
          waybill={waybillFromAgentOrder(previewOrder)}
          salesPageName={previewOrder.salesPageName}
          canPrint={false}
          canDownloadPdf={false}
          statusLabel={agentOrderBadge(previewOrder).label}
          statusColor={agentOrderBadge(previewOrder).color}
          onClose={() => setPreviewId(null)}
        />
      )}
    </>
  );
}
