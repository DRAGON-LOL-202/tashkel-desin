import { useState } from "react";
import { Minus, Plus, Save, Trash2 } from "lucide-react";
import type { InventoryItem, SalesOrder, SalesOrderPatch, SalesProduct } from "../../types";
import { fmtMoney } from "../inventory/format";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Textarea } from "../ui/Field";
import { Modal } from "../ui/Modal";
import { OrderComponentsEditor } from "./OrderComponentsEditor";

interface OrderEditModalProps {
  open: boolean;
  onClose: () => void;
  /** يُمرَّر الأوردر الحيّ من الأب فتتحدّث الأرقام بعد كل تعديل */
  order: SalesOrder;
  products: SalesProduct[];
  items: InventoryItem[];
  busy: boolean;
  hideMoney?: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  onPatch: (order: SalesOrder, patch: SalesOrderPatch) => Promise<boolean>;
  onAddLine: (order: SalesOrder, productId: string) => Promise<void>;
  onSetLineQty: (order: SalesOrder, lineId: string, quantity: number) => Promise<void>;
  onRemoveLine: (order: SalesOrder, lineId: string) => Promise<void>;
  onAddComponent: (order: SalesOrder, lineId: string, itemId: string) => Promise<void>;
  onSetComponentQty: (order: SalesOrder, lineId: string, componentId: string, quantity: number) => Promise<void>;
  onRemoveComponent: (order: SalesOrder, lineId: string, componentId: string) => Promise<void>;
}

// نافذة تعديل الأوردر للإنتاج: تشمل بيانات البوليصة والتعليق مباشرة + عدد كل منتج ومكوّناته، وتتزامن فوراً مع البوليصة.
export function OrderEditModal({
  open,
  onClose,
  order,
  products,
  items,
  busy,
  hideMoney,
  act,
  onPatch,
  onAddLine,
  onSetLineQty,
  onRemoveLine,
  onAddComponent,
  onSetComponentQty,
  onRemoveComponent,
}: OrderEditModalProps) {
  const activeProducts = products.filter((p) => p.isActive && p.components.length > 0);
  const shortItems = new Set(order.shortages.map((s) => s.itemId));

  const [customerName, setCustomerName] = useState(order.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(order.customerPhone ?? "");
  const [customerAddress, setCustomerAddress] = useState(order.customerAddress ?? "");
  const [comment, setComment] = useState((order.fromAgent ? order.customerNotes : order.notes) ?? "");
  const [savingMeta, setSavingMeta] = useState(false);

  const origName = order.customerName ?? "";
  const origPhone = order.customerPhone ?? "";
  const origAddress = order.customerAddress ?? "";
  const origComment = (order.fromAgent ? order.customerNotes : order.notes) ?? "";

  const isDirty = order.fromAgent
    ? customerName.trim() !== origName ||
      customerPhone.trim() !== origPhone ||
      customerAddress.trim() !== origAddress ||
      comment.trim() !== origComment
    : comment.trim() !== origComment;

  const saveWaybillMeta = async (): Promise<boolean> => {
    if (!isDirty) return true;
    const patch: SalesOrderPatch = order.fromAgent
      ? {
          ...(customerName.trim() ? { customerName: customerName.trim() } : {}),
          customerPhone: customerPhone.trim(),
          customerAddress: customerAddress.trim(),
          customerNotes: comment.trim(),
        }
      : { notes: comment.trim() };
    setSavingMeta(true);
    try {
      let ok = false;
      await act(async () => {
        ok = await onPatch(order, patch);
      });
      return ok;
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDone = async () => {
    if (isDirty) {
      const ok = await saveWaybillMeta();
      if (!ok) return;
    }
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="تعديل الأوردر والبوليصة" description="التعديل يخص هذا الأوردر فقط ويتزامن مباشرة مع البوليصة" size="lg">
      <div className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto pe-1">
        {/* بيانات البوليصة والتعليق */}
        <section className="rounded-control border border-primary-deep/30 bg-background/40 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-primary-deep">بيانات البوليصة والتعليق</h3>
            {isDirty && (
              <Button
                type="button"
                size="sm"
                icon={<Save size={13} />}
                disabled={busy || savingMeta || (order.fromAgent && !customerName.trim())}
                onClick={() => void saveWaybillMeta()}
              >
                {savingMeta ? "جارٍ الحفظ..." : "حفظ بيانات البوليصة"}
              </Button>
            )}
          </div>
          {order.fromAgent && (
            <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FieldWrap label="اسم العميل" htmlFor={`edit-cname-${order.id}`}>
                <Input
                  id={`edit-cname-${order.id}`}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  maxLength={120}
                  disabled={busy || savingMeta}
                />
              </FieldWrap>
              <FieldWrap label="التليفون" htmlFor={`edit-cphone-${order.id}`}>
                <Input
                  id={`edit-cphone-${order.id}`}
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  maxLength={60}
                  dir="ltr"
                  disabled={busy || savingMeta}
                />
              </FieldWrap>
              <div className="sm:col-span-2">
                <FieldWrap label="العنوان" htmlFor={`edit-caddr-${order.id}`}>
                  <Input
                    id={`edit-caddr-${order.id}`}
                    value={customerAddress}
                    onChange={(e) => setCustomerAddress(e.target.value)}
                    maxLength={300}
                    disabled={busy || savingMeta}
                  />
                </FieldWrap>
              </div>
            </div>
          )}
          <FieldWrap label="التعليق / الملاحظات في البوليصة" htmlFor={`edit-cnote-${order.id}`}>
            <Textarea
              id={`edit-cnote-${order.id}`}
              rows={2}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={1000}
              placeholder="اكتب التعليق أو الملاحظات التي تظهر في البوليصة..."
              disabled={busy || savingMeta}
            />
          </FieldWrap>
        </section>

        {order.lines.map((line) => (
          <section key={line.id} className="rounded-control border border-border/60 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-text">{line.productName}</span>
              <div className="task-stepper" role="group" aria-label={`عدد ${line.productName}`}>
                <button type="button" className="task-stepper-btn" disabled={busy || line.quantity <= 1} onClick={() => void act(() => onSetLineQty(order, line.id, line.quantity - 1))} aria-label="إنقاص">
                  <Minus size={14} />
                </button>
                <span dir="ltr" className="min-w-8 px-1 text-center font-mono text-sm font-bold tabular-nums text-text">
                  {line.quantity}
                </span>
                <button type="button" className="task-stepper-btn" disabled={busy || line.quantity >= 1000} onClick={() => void act(() => onSetLineQty(order, line.id, line.quantity + 1))} aria-label="زيادة">
                  <Plus size={14} />
                </button>
              </div>
              {hideMoney ? (
                <span className="mr-auto" />
              ) : (
                <span className="mr-auto text-xs text-muted">
                  {fmtMoney(line.totalCost ?? 0)} ← <strong className="text-text">{fmtMoney(line.totalSell ?? 0)}</strong>
                </span>
              )}
              {order.lines.length > 1 && (
                <button type="button" disabled={busy} onClick={() => void act(() => onRemoveLine(order, line.id))} aria-label={`إزالة ${line.productName}`} title="إزالة المنتج من الأوردر" className="task-icon-btn task-icon-btn--danger !h-7 !w-7">
                  <Trash2 size={13} />
                </button>
              )}
            </div>
            {line.isCustom || (line.productId === null && line.components.length === 0) ? (
              <p className="mt-2 rounded-control border border-dashed border-border/70 bg-background/40 px-2.5 py-1.5 text-xs text-muted">
                منتج إضافي (خارج المخزون) — لا يرتبط بمكوّنات مخزون
              </p>
            ) : (
              <OrderComponentsEditor
                line={line}
                items={items}
                busy={busy}
                shortItems={shortItems}
                onSetQty={(componentId, q) => act(() => onSetComponentQty(order, line.id, componentId, q))}
                onRemove={(componentId) => act(() => onRemoveComponent(order, line.id, componentId))}
                onAdd={(itemId) => act(() => onAddComponent(order, line.id, itemId))}
              />
            )}
          </section>
        ))}

        {activeProducts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted">أضف للأوردر:</span>
            {activeProducts.map((p) => (
              <button key={p.id} type="button" disabled={busy} onClick={() => void act(() => onAddLine(order, p.id))} className="task-btn task-btn--secondary !px-2.5 !py-1 !text-xs">
                <Plus size={12} /> {p.name}
              </button>
            ))}
          </div>
        )}

        {!hideMoney && (
        <div className="grid grid-cols-3 rounded-xl border border-border bg-background/50 py-1.5 text-center text-xs">
          <div><span className="text-muted">التكلفة</span><div className="text-sm font-extrabold text-text">{fmtMoney(order.costTotal ?? 0)}</div></div>
          <div className="border-s border-border"><span className="text-muted">سعر البيع</span><div className="text-sm font-extrabold text-[#1E8E5A]">{fmtMoney(order.sellTotal ?? 0)}</div></div>
          <div className="border-s border-border"><span className="text-muted">الربح</span><div className={`text-sm font-extrabold ${(order.profit ?? 0) < 0 ? "text-[#D64545]" : "text-[#1E8E5A]"}`}>{fmtMoney(order.profit ?? 0)}</div></div>
        </div>
        )}
      </div>
      <div className="mt-4 flex justify-end">
        <Button type="button" disabled={busy || savingMeta} onClick={() => void handleDone()}>
          {savingMeta ? "جارٍ الحفظ..." : "تم"}
        </Button>
      </div>
    </Modal>
  );
}
