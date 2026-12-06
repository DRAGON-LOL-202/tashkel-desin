import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Minus, PackagePlus, Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Select, Textarea } from "../ui/Field";
import { fmtMoney, fmtQty } from "../inventory/format";
import { calcAdjustedBoxPrice } from "../../lib/boxPricing";
import {
  clearOrderDraft,
  hasMeaningfulDraftData,
  saveOrderDraft,
  type StoredCompDraft,
  type StoredOrderDraft,
} from "../../lib/agentOrderDraft";
import { todayISO } from "../../lib/date";
import type { AgentComponent, AgentItem, AgentOrder, AgentOrderInput, AgentOrderLineInput, AgentProduct, AgentSalesPage } from "../../types";

interface AgentOrderModalProps {
  open: boolean;
  onClose: () => void;
  products: AgentProduct[];
  /** أصناف المخزون المتاحة لإضافتها إلى محتويات البوكس (الاسم والوحدة وأسعار الإضافة/الحذف فقط) */
  items: AgentItem[];
  /** صفحات البيع المفعّلة للاختيار الإجباري لمصدر الأوردر */
  pages: AgentSalesPage[];
  /** عند وجوده: تعديل مسودة */
  editing?: AgentOrder;
  /** رقم البوليصة المتوقع للعرض الإرشادي */
  nextWaybill?: number | null;
  /** مفتاح التخزين المحلي للحفظ التلقائي أثناء الكتابة والخروج على الهاتف */
  draftKey?: string;
  /** مسودة محلية مستعادة عند فتح النموذج */
  initialDraft?: StoredOrderDraft | null;
  onDraftChange?: (draft: StoredOrderDraft | null) => void;
  /** تُرجع true عند النجاح لإغلاق النافذة */
  onSubmit: (input: AgentOrderInput) => Promise<boolean>;
}

interface CompDraft {
  itemId: string;
  itemName: string;
  unit: string;
  quantity: string;
}

interface LineDraft {
  key: number;
  kind: "product" | "custom";
  productId: string;
  customName: string;
  customPrice: string;
  quantity: string;
  /** محفوظ فقط عند تعديل مسودة قديمة لبوكس بلا سعر ثابت */
  legacyBoxPrice: number | null;
  /** محتويات البوكس القابلة للتعديل (للوحدة الواحدة) */
  components: CompDraft[];
  open: boolean;
  itemQuery: string;
}

const toDraft = (c: AgentComponent): CompDraft => ({ itemId: c.itemId, itemName: c.itemName, unit: c.unit, quantity: String(c.quantity) });
const sig = (cs: { itemId: string; quantity: string | number }[]) =>
  cs
    .map((c) => `${c.itemId}:${Number(c.quantity)}`)
    .sort()
    .join(",");

const validMoney = (s: string) => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 10_000_000 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
};

let lineKey = 0;
const nextLineKey = () => ++lineKey;

const newProductLine = (
  productId = "",
  quantity = "1",
  legacyBoxPrice: number | null = null,
  components: CompDraft[] = [],
  open = false
): LineDraft => ({
  key: nextLineKey(),
  kind: "product",
  productId,
  customName: "",
  customPrice: "",
  quantity,
  legacyBoxPrice,
  components,
  open,
  itemQuery: "",
});

const newCustomLine = (customName = "", quantity = "1", customPrice = ""): LineDraft => ({
  key: nextLineKey(),
  kind: "custom",
  productId: "",
  customName,
  customPrice,
  quantity,
  legacyBoxPrice: null,
  components: [],
  open: false,
  itemQuery: "",
});

function buildInitialLines(editing: AgentOrder | undefined, restored: StoredOrderDraft | null): LineDraft[] {
  if (restored && restored.lines.length > 0) {
    return restored.lines.map((l) =>
      l.kind === "custom"
        ? newCustomLine(l.customName, l.quantity, l.customPrice)
        : newProductLine(
            l.productId,
            l.quantity,
            l.legacyBoxPrice,
            l.components.map((c: StoredCompDraft) => ({ ...c })),
            l.open
          )
    );
  }
  if (editing && editing.lines.length > 0) {
    return editing.lines.map((l) => {
      const isExtra = l.isCustom || (l.productId === null && l.components.length === 0);
      if (isExtra) {
        return newCustomLine(l.productName, String(l.quantity), l.boxPrice != null ? String(l.boxPrice) : "");
      }
      return newProductLine(l.productId ?? "", String(l.quantity), l.boxPrice ?? null, l.components.map(toDraft));
    });
  }
  return [newProductLine()];
}

// نموذج الفاتورة للفتاة والمشرفة: يدعم البوكسات الثابتة + منتجات إضافية خارج المخزون، مع حفظ تلقائي محلي يمنع ضياع البيانات عند تبديل التطبيقات على الهاتف.
export function AgentOrderModal({
  open,
  onClose,
  products,
  items,
  pages,
  editing,
  nextWaybill,
  draftKey,
  initialDraft,
  onDraftChange,
  onSubmit,
}: AgentOrderModalProps) {
  const targetId = editing?.id ?? "new";
  const matchingDraft = initialDraft && initialDraft.targetId === targetId && hasMeaningfulDraftData(initialDraft) ? initialDraft : null;

  const [date, setDate] = useState(() => matchingDraft?.date || editing?.date || todayISO());
  const [salesPageId, setSalesPageId] = useState(() => matchingDraft?.salesPageId ?? editing?.salesPageId ?? "");
  const [customerName, setCustomerName] = useState(() => matchingDraft?.customerName ?? editing?.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(() => matchingDraft?.customerPhone ?? editing?.customerPhone ?? "");
  const [customerAddress, setCustomerAddress] = useState(() => matchingDraft?.customerAddress ?? editing?.customerAddress ?? "");
  const [shippingPrice, setShippingPrice] = useState(
    () => matchingDraft?.shippingPrice ?? (editing?.shippingPrice != null ? String(editing.shippingPrice) : "")
  );
  const [deposit, setDeposit] = useState(
    () => matchingDraft?.deposit ?? (editing?.deposit && editing.deposit > 0 ? String(editing.deposit) : "")
  );
  const [notes, setNotes] = useState(() => matchingDraft?.notes ?? editing?.notes ?? "");
  const [lines, setLines] = useState<LineDraft[]>(() => buildInitialLines(editing, matchingDraft));
  const [restoredNotice, setRestoredNotice] = useState(() => Boolean(matchingDraft));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const skipPersistRef = useRef(false);

  const draftSnapshot: StoredOrderDraft = useMemo(
    () => ({
      targetId,
      targetWaybill: editing?.waybill,
      date,
      salesPageId,
      customerName,
      customerPhone,
      customerAddress,
      shippingPrice,
      deposit,
      notes,
      lines: lines.map((l) => ({
        kind: l.kind,
        productId: l.productId,
        customName: l.customName,
        customPrice: l.customPrice,
        quantity: l.quantity,
        legacyBoxPrice: l.legacyBoxPrice,
        components: l.components,
        open: l.open,
      })),
      updatedAt: 0,
    }),
    [targetId, editing?.waybill, date, salesPageId, customerName, customerPhone, customerAddress, shippingPrice, deposit, notes, lines]
  );

  useEffect(() => {
    if (!open || !draftKey) return;
    const persist = () => {
      if (skipPersistRef.current) return;
      if (hasMeaningfulDraftData(draftSnapshot)) {
        saveOrderDraft(draftKey, { ...draftSnapshot, updatedAt: Date.now() });
      } else {
        clearOrderDraft(draftKey);
      }
    };
    persist();
    const onHide = () => persist();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
    };
  }, [open, draftKey, draftSnapshot]);

  const itemPrices = useMemo(() => {
    const map = new Map<string, { addPrice: number; removePrice: number }>();
    for (const p of products) {
      for (const c of p.components) map.set(c.itemId, { addPrice: c.addPrice, removePrice: c.removePrice });
    }
    for (const it of items) {
      map.set(it.id, { addPrice: it.addPrice, removePrice: it.removePrice });
    }
    return map;
  }, [products, items]);

  const itemStock = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      for (const c of p.components) if (c.availableQty !== undefined) map.set(c.itemId, c.availableQty);
    }
    for (const it of items) {
      if (it.availableQty !== undefined) map.set(it.id, it.availableQty);
    }
    return map;
  }, [products, items]);

  const selectablePages = useMemo(() => {
    if (editing?.salesPageId && editing.salesPageName && !pages.some((p) => p.id === editing.salesPageId)) {
      return [{ id: editing.salesPageId, name: `${editing.salesPageName} (موقوفة)` }, ...pages];
    }
    return pages;
  }, [pages, editing]);

  const setLine = (key: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const defaultsOf = (productId: string): CompDraft[] => (products.find((p) => p.id === productId)?.components ?? []).map(toDraft);
  const isCustomComponents = (l: LineDraft) => l.kind === "product" && l.productId !== "" && sig(l.components) !== sig(defaultsOf(l.productId));
  const pickProduct = (key: number, productId: string) =>
    setLine(key, { kind: "product", productId, legacyBoxPrice: null, components: defaultsOf(productId) });
  const setComp = (key: number, itemId: string, patch: Partial<CompDraft>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, components: l.components.map((c) => (c.itemId === itemId ? { ...c, ...patch } : c)) } : l)));
  const removeComp = (key: number, itemId: string) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, components: l.components.filter((c) => c.itemId !== itemId) } : l)));
  const addComp = (key: number, itemId: string) => {
    const it = items.find((x) => x.id === itemId);
    if (!it) return;
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        if (l.components.some((c) => c.itemId === itemId)) return { ...l, components: l.components.map((c) => (c.itemId === itemId ? { ...c, quantity: String((Number(c.quantity) || 0) + 1) } : c)) };
        return { ...l, components: [...l.components, { itemId: it.id, itemName: it.name, unit: it.unit, quantity: "1" }] };
      })
    );
  };
  const restoreDefaultComp = (key: number, dc: { itemId: string; itemName: string; unit: string; quantity: number }) =>
    setLines((ls) =>
      ls.map((l) =>
        l.key === key && !l.components.some((c) => c.itemId === dc.itemId)
          ? { ...l, components: [...l.components, { itemId: dc.itemId, itemName: dc.itemName, unit: dc.unit, quantity: String(dc.quantity) }] }
          : l
      )
    );

  const resolveLinePricing = (l: LineDraft) => {
    if (l.kind === "custom") {
      if (l.customPrice.trim() === "" || !validMoney(l.customPrice)) {
        return { product: undefined, unitPrice: null as number | null, unitCents: 0, delta: 0 };
      }
      const p = Math.round(Number(l.customPrice) * 100) / 100;
      return { product: undefined, unitPrice: p, unitCents: Math.round(p * 100), delta: 0 };
    }
    const product = products.find((p) => p.id === l.productId);
    if (!product) {
      return { product: undefined, unitPrice: null as number | null, unitCents: 0, delta: 0 };
    }
    if (product.fixedPrice != null) {
      const calc = calcAdjustedBoxPrice(product.fixedPrice, product.components, l.components, itemPrices);
      return { product, unitPrice: calc.unitPrice, unitCents: calc.unitCents, delta: calc.delta };
    }
    if (l.legacyBoxPrice != null) {
      return { product, unitPrice: l.legacyBoxPrice, unitCents: Math.round(l.legacyBoxPrice * 100), delta: 0 };
    }
    return { product, unitPrice: null as number | null, unitCents: 0, delta: 0 };
  };

  // حساب المجاميع المباشرة في الفاتورة (البوكسات + المنتجات الإضافية المسعّرة + م شحن = الإجمالي بالشحن)
  const boxesTotalCents = lines.reduce((acc, l) => {
    const qty = Number(l.quantity);
    if (!Number.isInteger(qty) || qty < 1) return acc;
    if (l.kind === "product" && !l.productId) return acc;
    if (l.kind === "custom" && !l.customName.trim()) return acc;
    const { unitPrice, unitCents } = resolveLinePricing(l);
    return unitPrice !== null ? acc + qty * unitCents : acc;
  }, 0);
  const shippingCents = validMoney(shippingPrice) ? Math.round(Number(shippingPrice) * 100) : 0;
  const depositCents = validMoney(deposit) ? Math.round(Number(deposit) * 100) : 0;
  const boxesTotal = Math.round(boxesTotalCents) / 100;
  const grandTotal = Math.round(boxesTotalCents + shippingCents) / 100;
  const remainingTotal = Math.max(0, Math.round(boxesTotalCents + shippingCents - depositCents)) / 100;

  const resetToFresh = () => {
    setDate(editing?.date ?? todayISO());
    setSalesPageId(editing?.salesPageId ?? "");
    setCustomerName(editing?.customerName ?? "");
    setCustomerPhone(editing?.customerPhone ?? "");
    setCustomerAddress(editing?.customerAddress ?? "");
    setShippingPrice(editing?.shippingPrice != null ? String(editing.shippingPrice) : "");
    setDeposit(editing?.deposit && editing.deposit > 0 ? String(editing.deposit) : "");
    setNotes(editing?.notes ?? "");
    setLines(buildInitialLines(editing, null));
    setRestoredNotice(false);
    setError("");
    clearOrderDraft(draftKey);
    onDraftChange?.(null);
  };

  const handleSoftClose = () => {
    if (draftKey && hasMeaningfulDraftData(draftSnapshot)) {
      const saved = { ...draftSnapshot, updatedAt: Date.now() };
      saveOrderDraft(draftKey, saved);
      onDraftChange?.(saved);
    } else if (draftKey) {
      clearOrderDraft(draftKey);
      onDraftChange?.(null);
    }
    onClose();
  };

  const handleDiscardAndClose = () => {
    skipPersistRef.current = true;
    clearOrderDraft(draftKey);
    onDraftChange?.(null);
    onClose();
  };

  const submit = async () => {
    if (!salesPageId) return setError("اختر اسم الصفحة (إجباري)");
    if (!customerName.trim()) return setError("اسم العميل مطلوب");
    const filled = lines.filter((l) =>
      l.kind === "custom" ? l.customName.trim() !== "" || l.customPrice.trim() !== "" : l.productId !== ""
    );
    if (filled.length === 0) return setError("أضف بوكساً أو منتجاً إضافياً واحداً على الأقل");

    for (const l of filled) {
      const qNum = Number(l.quantity);
      if (l.kind === "custom") {
        const cname = l.customName.trim();
        if (!cname) return setError("أدخل اسم المنتج الإضافي أو احذف السطر");
        if (!Number.isInteger(qNum) || qNum < 1) return setError(`الكمية لـ «${cname}» يجب أن تكون عدداً صحيحاً ≥ 1`);
        if (l.customPrice.trim() !== "" && !validMoney(l.customPrice)) {
          return setError(`سعر «${cname}» غير صالح`);
        }
        continue;
      }
      const name = products.find((p) => p.id === l.productId)?.name ?? "البوكس";
      if (!Number.isInteger(qNum) || qNum < 1) return setError(`الكمية لـ «${name}» يجب أن تكون عدداً صحيحاً ≥ 1`);
      if (l.components.length === 0) return setError(`«${name}» يحتاج محتوى واحداً على الأقل`);
      if (l.components.some((c) => !(Number(c.quantity) > 0) || Math.abs(Number(c.quantity) * 1000 - Math.round(Number(c.quantity) * 1000)) > 1e-6)) {
        return setError(`كمية أحد محتويات «${name}» غير صالحة (رقم أكبر من صفر، حتى 3 خانات عشرية)`);
      }
    }
    if (shippingPrice.trim() !== "" && !validMoney(shippingPrice)) {
      return setError("مصاريف الشحن غير صالحة");
    }
    if (deposit.trim() !== "" && !validMoney(deposit)) {
      return setError("مبلغ العربون غير صالح");
    }

    const parsedLines: AgentOrderLineInput[] = filled.map((l) => {
      if (l.kind === "custom") {
        return {
          productId: null,
          customName: l.customName.trim(),
          quantity: Number(l.quantity),
          boxPrice: l.customPrice.trim() === "" ? null : Math.round(Number(l.customPrice) * 100) / 100,
        };
      }
      const product = products.find((p) => p.id === l.productId);
      return {
        productId: l.productId,
        quantity: Number(l.quantity),
        ...(product?.fixedPrice == null && l.legacyBoxPrice != null ? { boxPrice: l.legacyBoxPrice } : {}),
        components: l.components.map((c) => ({ itemId: c.itemId, quantity: Number(c.quantity) })),
      };
    });
    const parsedShipping = shippingPrice.trim() === "" ? (editing ? null : undefined) : Math.round(Number(shippingPrice) * 100) / 100;
    const parsedDeposit = deposit.trim() === "" ? 0 : Math.round(Number(deposit) * 100) / 100;

    setError("");
    setSaving(true);
    try {
      const ok = await onSubmit({
        date,
        salesPageId,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        customerAddress: customerAddress.trim(),
        notes: notes.trim(),
        ...(parsedShipping !== undefined ? { shippingPrice: parsedShipping } : {}),
        deposit: parsedDeposit,
        lines: parsedLines,
      });
      if (ok) {
        skipPersistRef.current = true;
        clearOrderDraft(draftKey);
        onDraftChange?.(null);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleSoftClose}
      closeOnBackdrop={false}
      title={editing ? `تعديل الأوردر ${editing.waybill}` : "أوردر جديد (فاتورة عميل)"}
      description={
        editing
          ? `تاريخ الأوردر: ${date}`
          : nextWaybill
            ? `رقم البوليصة التالي: ${nextWaybill} (يُحجز تلقائياً عند الحفظ)`
            : "رقم البوليصة يُحجز تلقائياً عند الحفظ"
      }
      size="lg"
    >
      {restoredNotice ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-primary-deep/40 bg-primary/10 px-3 py-2 text-xs">
          <span className="font-medium text-primary-deep">تمت استعادة البيانات المحفوظة تلقائياً حتى لا تضيع عند التنقل بين التطبيقات.</span>
          <button type="button" onClick={resetToFresh} className="font-semibold text-problem hover:underline">
            مسح والبدء من جديد
          </button>
        </div>
      ) : (
        draftKey && (
          <p className="mb-3 flex items-center gap-1.5 text-[11px] text-muted">
            <Save size={12} className="text-primary-deep" />
            <span>يُحفظ إدخالك تلقائياً محلياً لحمايته عند نسخ العنوان من تطبيق آخر.</span>
          </p>
        )
      )}

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FieldWrap label="اسم الصفحة *" htmlFor="ao-page">
            <Select id="ao-page" value={salesPageId} onChange={(e) => setSalesPageId(e.target.value)} required>
              <option value="">اختر اسم الصفحة…</option>
              {selectablePages.map((pg) => (
                <option key={pg.id} value={pg.id}>
                  {pg.name}
                </option>
              ))}
            </Select>
            {selectablePages.length === 0 && (
              <p className="mt-1 text-xs text-problem">
                لم تضف الإدارة أسماء الصفحات بعد؛ تواصل مع الإدارة لإضافتها.
              </p>
            )}
          </FieldWrap>
        </div>
        <FieldWrap label="التاريخ" htmlFor="ao-date">
          <Input id="ao-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="إسم العميل" htmlFor="ao-name">
          <Input id="ao-name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={120} placeholder="اسم العميل ثلاثي" />
        </FieldWrap>
        <FieldWrap label="تليفون" htmlFor="ao-phone">
          <Input id="ao-phone" dir="ltr" inputMode="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} maxLength={60} placeholder="01097457278 / 01029793559" />
        </FieldWrap>
        <FieldWrap label="العنوان" htmlFor="ao-address">
          <Input id="ao-address" value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} maxLength={300} placeholder="المحافظة / المركز / العنوان" />
        </FieldWrap>
      </div>

      {/* الأصناف / البوكسات + المنتجات الإضافية خارج المخزون */}
      <div className="mb-4">
        <div className="mb-1.5 hidden grid-cols-12 gap-2 px-1 text-xs font-semibold text-muted sm:grid">
          <span className="col-span-5">إسم الصنف (البوكس / الإضافي)</span>
          <span className="col-span-3 text-center">الكمية</span>
          <span className="col-span-2 text-center">السعر</span>
          <span className="col-span-2 text-center">الإجمالي</span>
        </div>
        <div className="flex flex-col gap-2.5">
          {lines.map((l) => {
            const qNum = Number(l.quantity);
            const { product, unitPrice, unitCents, delta } = resolveLinePricing(l);
            const isValidRow = l.kind === "custom" ? l.customName.trim() !== "" : l.productId !== "";
            const hasLineTotal = isValidRow && Number.isInteger(qNum) && qNum >= 1 && unitPrice !== null;
            const lineSum = hasLineTotal ? Math.round(qNum * unitCents) / 100 : null;
            const removedDefaults = product ? product.components.filter((dc) => !l.components.some((c) => c.itemId === dc.itemId)) : [];

            if (l.kind === "custom") {
              return (
                <div key={l.key} className="rounded-control border border-dashed border-primary-deep/50 bg-primary/5 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary-deep">
                      <PackagePlus size={12} />
                      منتج إضافي (خارج المخزون)
                    </span>
                    {lines.length > 1 && (
                      <button type="button" aria-label="حذف المنتج الإضافي" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-problem hover:bg-problem/10 sm:hidden">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <Input
                        aria-label="اسم المنتج الإضافي"
                        value={l.customName}
                        onChange={(e) => setLine(l.key, { customName: e.target.value })}
                        maxLength={120}
                        placeholder="اكتب اسم المنتج الإضافي..."
                      />
                    </div>
                    <div className="flex items-center justify-center gap-1 sm:col-span-3">
                      <button type="button" aria-label="إنقاص" onClick={() => setLine(l.key, { quantity: String(Math.max(1, (Number(l.quantity) || 1) - 1)) })} className="flex h-9 w-8 shrink-0 items-center justify-center rounded-control border border-border text-muted hover:text-text">
                        <Minus size={13} />
                      </button>
                      <Input aria-label="الكمية" dir="ltr" inputMode="numeric" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} className="!w-14 !px-1.5 text-center tabular-nums" />
                      <button type="button" aria-label="زيادة" onClick={() => setLine(l.key, { quantity: String((Number(l.quantity) || 0) + 1) })} className="flex h-9 w-8 shrink-0 items-center justify-center rounded-control border border-border text-muted hover:text-text">
                        <Plus size={13} />
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-1 sm:col-span-2">
                      <span className="text-xs text-muted sm:hidden">السعر (اختياري):</span>
                      <Input
                        aria-label="سعر المنتج الإضافي"
                        dir="ltr"
                        inputMode="decimal"
                        value={l.customPrice}
                        onChange={(e) => setLine(l.key, { customPrice: e.target.value })}
                        placeholder="اختياري"
                        className="text-center tabular-nums"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1 sm:col-span-2 sm:justify-center">
                      <span className="text-xs text-muted sm:hidden">الإجمالي:</span>
                      <span className="font-bold tabular-nums text-primary-deep">
                        {lineSum !== null ? fmtMoney(lineSum) : <span className="text-xs font-normal text-muted">بدون سعر</span>}
                      </span>
                      {lines.length > 1 && (
                        <button type="button" aria-label="حذف المنتج الإضافي" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-control text-problem hover:bg-problem/10 sm:flex">
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={l.key} className="rounded-control border border-border/70 bg-background/40 p-2">
                <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-5">
                    <Select aria-label="إسم الصنف" value={l.productId} onChange={(e) => pickProduct(l.key, e.target.value)}>
                      <option value="">اختر البوكس…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fixedPrice != null ? `${p.name} — ${fmtMoney(p.fixedPrice)}` : p.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="flex items-center justify-center gap-1 sm:col-span-3">
                    <button type="button" aria-label="إنقاص" onClick={() => setLine(l.key, { quantity: String(Math.max(1, (Number(l.quantity) || 1) - 1)) })} className="flex h-9 w-8 shrink-0 items-center justify-center rounded-control border border-border text-muted hover:text-text">
                      <Minus size={13} />
                    </button>
                    <Input aria-label="الكمية" dir="ltr" inputMode="numeric" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} className="!w-14 !px-1.5 text-center tabular-nums" />
                    <button type="button" aria-label="زيادة" onClick={() => setLine(l.key, { quantity: String((Number(l.quantity) || 0) + 1) })} className="flex h-9 w-8 shrink-0 items-center justify-center rounded-control border border-border text-muted hover:text-text">
                      <Plus size={13} />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-1 sm:col-span-2 sm:flex-col sm:justify-center">
                    <span className="text-xs text-muted sm:hidden">السعر (تلقائي):</span>
                    <div className="flex min-h-[38px] w-full flex-col items-center justify-center rounded-control border border-border/70 bg-surface/60 px-2 py-1 text-center">
                      {!l.productId ? (
                        <span className="text-xs text-muted">—</span>
                      ) : unitPrice === null ? (
                        <span className="text-xs text-muted">تلقائي</span>
                      ) : (
                        <>
                          <span className="text-sm font-bold tabular-nums text-text">{fmtMoney(unitPrice)}</span>
                          {delta !== 0 && (
                            <span className={`text-[10px] font-semibold tabular-nums ${delta > 0 ? "text-primary-deep" : "text-problem"}`}>
                              {delta > 0 ? `+${fmtMoney(delta)}` : `-${fmtMoney(Math.abs(delta))}`}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1 sm:col-span-2 sm:justify-center">
                    <span className="text-xs text-muted sm:hidden">الإجمالي:</span>
                    <span className="font-bold tabular-nums text-primary-deep">
                      {lineSum !== null ? fmtMoney(lineSum) : "—"}
                    </span>
                    {lines.length > 1 && (
                      <button type="button" aria-label="حذف البند" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-problem hover:bg-problem/10">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
                {l.productId && (
                  <div className="mt-2">
                    <button type="button" aria-expanded={l.open} onClick={() => setLine(l.key, { open: !l.open })} className="flex items-center gap-1 text-xs font-medium text-primary-deep hover:underline">
                      {l.open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      محتويات البوكس ({l.components.length}){isCustomComponents(l) && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px]">معدّل</span>}
                    </button>
                    {l.open && (
                      <div className="mt-2 rounded-control border border-border bg-surface/60 p-2.5">
                        {product?.fixedPrice != null ? (
                          <p className="mb-2 text-xs text-muted">
                            السعر الثابت للبوكس: <strong className="text-text">{fmtMoney(product.fixedPrice)}</strong> — الإضافة تضيف «سعر الإضافة» والحذف يخصم «سعر الحذف» تلقائياً. التعديل يخص هذا الأوردر فقط.
                          </p>
                        ) : (
                          <p className="mb-2 text-xs text-muted">الكميات لبوكس واحد. التعديل يخص هذا الأوردر فقط ولا يغيّر البوكس الأصلي.</p>
                        )}
                        <div className="flex flex-col gap-1.5">
                          {l.components.map((c) => {
                            const prices = itemPrices.get(c.itemId);
                            const stock = itemStock.get(c.itemId);
                            const priceHint =
                              prices && (prices.addPrice > 0 || prices.removePrice > 0)
                                ? [prices.addPrice > 0 ? `+${fmtMoney(prices.addPrice)}` : "", prices.removePrice > 0 ? `-${fmtMoney(prices.removePrice)}` : ""].filter(Boolean).join(" / ")
                                : "";
                            return (
                              <div key={c.itemId} className="flex items-center gap-2">
                                <span className="min-w-0 flex-1 truncate text-sm text-text">
                                  {c.itemName}
                                  {priceHint && <span className="ms-1.5 text-[11px] text-muted">({priceHint})</span>}
                                  {stock !== undefined &&
                                    (stock <= 0 ? (
                                      <span className="ms-1.5 inline-block rounded-full bg-problem/15 px-1.5 py-0.5 text-[10px] font-semibold text-problem">
                                        منتهي
                                      </span>
                                    ) : (
                                      <span className="ms-1.5 inline-block rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-primary-deep">
                                        متوفر: {fmtQty(stock)}
                                      </span>
                                    ))}
                                </span>
                                <Input aria-label={`كمية ${c.itemName}`} dir="ltr" inputMode="decimal" value={c.quantity} onChange={(e) => setComp(l.key, c.itemId, { quantity: e.target.value })} className="!w-20 !px-2 text-center" />
                                <span className="w-12 truncate text-xs text-muted">{c.unit}</span>
                                <button type="button" aria-label={`حذف ${c.itemName}`} onClick={() => removeComp(l.key, c.itemId)} className="flex h-8 w-8 items-center justify-center rounded-control text-problem hover:bg-problem/10">
                                  <X size={15} />
                                </button>
                              </div>
                            );
                          })}
                          {l.components.length === 0 && <p className="text-xs text-problem">أضف صنفاً واحداً على الأقل</p>}
                        </div>
                        {removedDefaults.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {removedDefaults.map((dc) => (
                              <button
                                key={dc.itemId}
                                type="button"
                                onClick={() => restoreDefaultComp(l.key, dc)}
                                className="inline-flex items-center gap-1 rounded-full border border-problem/40 bg-problem/5 px-2.5 py-0.5 text-[11px] text-problem hover:bg-problem/15"
                                title="اضغط لإعادة المكوّن إلى البوكس"
                              >
                                <RotateCcw size={11} />
                                محذوف: {dc.itemName} × {fmtQty(dc.quantity)}
                                {dc.removePrice > 0 && ` (-${fmtMoney(Math.round(dc.removePrice * dc.quantity * 100) / 100)})`}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="mt-2 flex flex-col gap-1.5">
                          {items.length > 8 && (
                            <Input
                              aria-label="بحث عن صنف من الإكسسوارات لإضافته"
                              placeholder="ابحث عن صنف من الإكسسوارات لإضافته..."
                              value={l.itemQuery}
                              onChange={(e) => setLine(l.key, { itemQuery: e.target.value })}
                              className="!h-8 text-xs"
                            />
                          )}
                          <div className="flex items-center gap-2">
                            <Select aria-label="إضافة صنف للبوكس" value="" onChange={(e) => { addComp(l.key, e.target.value); if (l.itemQuery) setLine(l.key, { itemQuery: "" }); }} className="flex-1">
                              <option value="">+ إضافة صنف (إكسسوارات وهدايا)…</option>
                              {items
                                .filter((it) => !l.itemQuery.trim() || it.name.toLowerCase().includes(l.itemQuery.trim().toLowerCase()))
                                .map((it) => {
                                  const priceText = it.addPrice > 0 ? ` (+${fmtMoney(it.addPrice)})` : "";
                                  const stockText =
                                    it.availableQty === undefined
                                      ? ""
                                      : it.availableQty <= 0
                                        ? " — منتهي"
                                        : ` — متوفر: ${fmtQty(it.availableQty)}`;
                                  return (
                                    <option key={it.id} value={it.id}>
                                      {`${it.name}${priceText}${stockText}`}
                                    </option>
                                  );
                                })}
                            </Select>
                            {isCustomComponents(l) && (
                              <Button type="button" variant="ghost" size="sm" icon={<RotateCcw size={14} />} onClick={() => setLine(l.key, { components: defaultsOf(l.productId) })}>
                                الأصلي
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setLines((ls) => [...ls, newProductLine()])}>
            إضافة بوكس آخر
          </Button>
          <Button type="button" variant="secondary" size="sm" icon={<PackagePlus size={14} />} onClick={() => setLines((ls) => [...ls, newCustomLine()])}>
            إضافة منتج إضافي (خارج المخزون)
          </Button>
        </div>
      </div>

      {/* م شحن + مبلغ العربون + ملخص الفاتورة */}
      <div className="mb-4 flex flex-col gap-3 rounded-control border border-border bg-background/60 p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="ao-shipping" className="mb-1.5 block text-sm font-medium text-text">
              م شحن (اختياري)
            </label>
            <Input
              id="ao-shipping"
              dir="ltr"
              inputMode="decimal"
              placeholder="مثال: 70"
              value={shippingPrice}
              onChange={(e) => setShippingPrice(e.target.value)}
              className="text-center font-semibold tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="ao-deposit" className="mb-1.5 block text-sm font-medium text-text">
              مبلغ العربون (اختياري — يُحسب صفر عند الترك فارغاً)
            </label>
            <Input
              id="ao-deposit"
              dir="ltr"
              inputMode="decimal"
              placeholder="0"
              value={deposit}
              onChange={(e) => setDeposit(e.target.value)}
              className="text-center font-semibold tabular-nums"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-2.5 sm:justify-end">
          <div className="text-center sm:text-end">
            <p className="text-[11px] text-muted">سعر الخروج</p>
            <p className="font-bold tabular-nums text-text">{fmtMoney(boxesTotal)}</p>
          </div>
          <div className="text-center sm:text-end">
            <p className="text-[11px] text-muted">م شحن</p>
            <p className="font-semibold tabular-nums text-muted">
              {validMoney(shippingPrice) ? fmtMoney(Number(shippingPrice)) : "—"}
            </p>
          </div>
          <div className="rounded-control border border-primary-deep/30 bg-primary/10 px-3 py-1.5 text-center sm:text-end">
            <p className="text-[11px] font-medium text-primary-deep">الإجمالي بالشحن</p>
            <p className="text-base font-bold tabular-nums text-primary-deep">{fmtMoney(grandTotal)}</p>
          </div>
          {depositCents > 0 && (
            <>
              <div className="text-center sm:text-end">
                <p className="text-[11px] text-muted">العربون</p>
                <p className="font-semibold tabular-nums text-text">{fmtMoney(depositCents / 100)}</p>
              </div>
              <div className="rounded-control border border-problem/40 bg-problem/10 px-3 py-1.5 text-center sm:text-end">
                <p className="text-[11px] font-medium text-problem">المتبقي للتحصيل</p>
                <p className="text-base font-bold tabular-nums text-problem">{fmtMoney(remainingTotal)}</p>
              </div>
            </>
          )}
        </div>
      </div>

      <FieldWrap label="الملاحظات" htmlFor="ao-notes">
        <Textarea id="ao-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="الاسم على الميدالية / تفاصيل المحتويات..." className="!min-h-[72px]" />
      </FieldWrap>

      {error && (
        <p className="mb-3 text-sm text-problem" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={handleDiscardAndClose}>
          إلغاء
        </Button>
        <Button onClick={() => void submit()} disabled={saving}>
          {saving ? "جارٍ الحفظ…" : editing ? "حفظ التعديل" : "حفظ الأوردر"}
        </Button>
      </div>
    </Modal>
  );
}
