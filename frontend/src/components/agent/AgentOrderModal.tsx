import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Minus, PackagePlus, Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Select, Textarea } from "../ui/Field";
import { fmtMoney, fmtQty } from "../inventory/format";
import { calcAdjustedBoxPrice } from "../../lib/boxPricing";
import {
  SHIPPING_ZONES,
  areasForGovernorate,
  composeFullAddress,
  defaultAreaForGovernorate,
  detectGovernorateAndArea,
  stripAddressPrefix,
} from "../../lib/egyptShippingZones";
import {
  clearOrderDraft,
  hasMeaningfulDraftData,
  saveOrderDraft,
  type StoredCompDraft,
  type StoredOrderDraft,
} from "../../lib/agentOrderDraft";
import { todayISO } from "../../lib/date";
import type {
  AgentComponent,
  AgentItem,
  AgentOrder,
  AgentOrderComponentInput,
  AgentOrderInput,
  AgentProduct,
  AgentSalesPage,
} from "../../types";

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
  key: number;
  kind: "inventory" | "custom";
  itemId: string | null;
  itemName: string;
  unit: string;
  quantity: string;
  customPrice: string;
}

interface LineDraft {
  key: number;
  productId: string;
  quantity: string;
  /** محفوظ فقط عند تعديل مسودة قديمة لبوكس بلا سعر ثابت */
  legacyBoxPrice: number | null;
  /** محتويات البوكس القابلة للتعديل (للوحدة الواحدة) */
  components: CompDraft[];
  open: boolean;
  itemQuery: string;
}

let lineKeySeq = 0;
const nextLineKey = () => ++lineKeySeq;
let compKeySeq = 0;
const nextCompKey = () => ++compKeySeq;

const toCompDraft = (c: AgentComponent): CompDraft => {
  const isCustom = Boolean(c.isCustom) || c.itemId === null;
  return {
    key: nextCompKey(),
    kind: isCustom ? "custom" : "inventory",
    itemId: isCustom ? null : c.itemId,
    itemName: c.itemName,
    unit: c.unit,
    quantity: String(c.quantity),
    customPrice: isCustom && c.customPrice != null ? String(c.customPrice) : "",
  };
};

const toStoredCompDraft = (c: CompDraft): StoredCompDraft => ({
  kind: c.kind,
  itemId: c.itemId,
  itemName: c.itemName,
  unit: c.unit,
  quantity: c.quantity,
  customPrice: c.customPrice,
});

const fromStoredCompDraft = (c: StoredCompDraft): CompDraft => ({
  key: nextCompKey(),
  kind: c.kind,
  itemId: c.itemId,
  itemName: c.itemName,
  unit: c.unit,
  quantity: c.quantity,
  customPrice: c.customPrice,
});

const sig = (cs: { kind?: "inventory" | "custom"; itemId: string | null; itemName?: string; quantity: string | number; customPrice?: string }[]) =>
  cs
    .map((c) =>
      c.kind === "custom" || c.itemId === null
        ? `c:${(c.itemName ?? "").trim().toLowerCase()}:${(c.customPrice ?? "").trim()}:${Number(c.quantity)}`
        : `i:${c.itemId}:${Number(c.quantity)}`
    )
    .sort()
    .join(",");

const validMoney = (s: string) => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 10_000_000 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
};

const AGENT_SHIPPING_TIERS = ["40", "70", "120"] as const;

const normalizePhoneDigits = (raw: string): string =>
  raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, "");

const splitPhones = (raw: string): [string, string] => {
  const parts = raw
    .split(/[/\\|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return [parts[0] ?? "", parts.slice(1).join(" / ")];
};

const combinePhones = (p1: string, p2: string): string =>
  [p1.trim(), p2.trim()].filter(Boolean).join(" / ");

const inspectPhone = (raw: string): { status: "empty" | "ok" | "short" | "long"; digits: number } => {
  const digits = normalizePhoneDigits(raw).length;
  if (raw.trim() === "" && digits === 0) return { status: "empty", digits: 0 };
  if (digits === 11) return { status: "ok", digits };
  return { status: digits < 11 ? "short" : "long", digits };
};

const newProductLine = (
  productId = "",
  quantity = "1",
  legacyBoxPrice: number | null = null,
  components: CompDraft[] = [],
  open = false
): LineDraft => ({
  key: nextLineKey(),
  productId,
  quantity,
  legacyBoxPrice,
  components,
  open,
  itemQuery: "",
});

const newCustomComp = (): CompDraft => ({
  key: nextCompKey(),
  kind: "custom",
  itemId: null,
  itemName: "",
  unit: "قطعة",
  quantity: "1",
  customPrice: "",
});

function buildInitialLines(editing: AgentOrder | undefined, restored: StoredOrderDraft | null): LineDraft[] {
  if (restored && restored.lines.length > 0) {
    return restored.lines.map((l) =>
      newProductLine(l.productId, l.quantity, l.legacyBoxPrice, l.components.map(fromStoredCompDraft), l.open)
    );
  }
  if (editing && editing.lines.length > 0) {
    return editing.lines.map((l) =>
      newProductLine(l.productId ?? "", String(l.quantity), l.boxPrice ?? null, l.components.map(toCompDraft))
    );
  }
  return [newProductLine()];
}

// نموذج الفاتورة للفتاة والمشرفة: يدعم تعديل محتويات البوكس وإضافة محتوى إضافي خارج المخزون داخله، مع حفظ تلقائي محلي يمنع ضياع البيانات عند تبديل التطبيقات على الهاتف.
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
  const [editingPhone1, editingPhone2] = splitPhones(editing?.customerPhone ?? "");
  const detectedEditingZone = editing
    ? detectGovernorateAndArea(editing.customerAddress ?? "")
    : { governorate: "", area: "" };
  const initialEditingGov = editing?.customerGovernorate?.trim() || detectedEditingZone.governorate;
  const initialEditingArea =
    editing?.customerArea?.trim() ||
    (initialEditingGov === detectedEditingZone.governorate ? detectedEditingZone.area : "") ||
    (initialEditingGov ? defaultAreaForGovernorate(initialEditingGov) : "");
  const initialEditingDetails = editing
    ? stripAddressPrefix(editing.customerAddress ?? "", initialEditingGov, initialEditingArea)
    : "";

  const [date, setDate] = useState(() => matchingDraft?.date || editing?.date || todayISO());
  const [salesPageId, setSalesPageId] = useState(() => matchingDraft?.salesPageId ?? editing?.salesPageId ?? "");
  const [customerName, setCustomerName] = useState(() => matchingDraft?.customerName ?? editing?.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(() => matchingDraft?.customerPhone ?? editingPhone1);
  const [customerPhone2, setCustomerPhone2] = useState(() => matchingDraft?.customerPhone2 ?? editingPhone2);
  const [showSecondPhone, setShowSecondPhone] = useState(
    () => (matchingDraft?.customerPhone2 ?? editingPhone2).trim() !== ""
  );
  const [customerGovernorate, setCustomerGovernorate] = useState(
    () => matchingDraft?.customerGovernorate ?? initialEditingGov
  );
  const [customerArea, setCustomerArea] = useState(
    () => matchingDraft?.customerArea ?? initialEditingArea
  );
  const [customerAddress, setCustomerAddress] = useState(
    () => matchingDraft?.customerAddress ?? initialEditingDetails
  );
  const [shippingPrice, setShippingPrice] = useState(
    () => matchingDraft?.shippingPrice ?? (editing?.shippingPrice != null ? String(editing.shippingPrice) : "")
  );
  const [deposit, setDeposit] = useState(
    () => matchingDraft?.deposit ?? (editing?.deposit && editing.deposit > 0 ? String(editing.deposit) : "")
  );
  const [notes, setNotes] = useState(() => matchingDraft?.notes ?? editing?.notes ?? "");
  const [shippingNotes, setShippingNotes] = useState(() => matchingDraft?.shippingNotes ?? editing?.shippingNotes ?? "");
  const [lines, setLines] = useState<LineDraft[]>(() => buildInitialLines(editing, matchingDraft));
  const [restoredNotice, setRestoredNotice] = useState(() => Boolean(matchingDraft));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const skipPersistRef = useRef(false);

  const phone1Check = inspectPhone(customerPhone);
  const phone2Check = inspectPhone(customerPhone2);
  const hasPhoneLengthWarning =
    (phone1Check.status === "short" || phone1Check.status === "long") ||
    (showSecondPhone && (phone2Check.status === "short" || phone2Check.status === "long"));

  const draftSnapshot: StoredOrderDraft = useMemo(
    () => ({
      targetId,
      targetWaybill: editing?.waybill,
      date,
      salesPageId,
      customerName,
      customerPhone,
      customerPhone2,
      customerGovernorate,
      customerArea,
      customerAddress,
      shippingPrice,
      deposit,
      notes,
      shippingNotes,
      lines: lines.map((l) => ({
        productId: l.productId,
        quantity: l.quantity,
        legacyBoxPrice: l.legacyBoxPrice,
        components: l.components.map(toStoredCompDraft),
        open: l.open,
      })),
      updatedAt: 0,
    }),
    [targetId, editing?.waybill, date, salesPageId, customerName, customerPhone, customerPhone2, customerGovernorate, customerArea, customerAddress, shippingPrice, deposit, notes, shippingNotes, lines]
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

  const defaultsOf = (productId: string): CompDraft[] =>
    (products.find((p) => p.id === productId)?.components ?? []).map((c) =>
      toCompDraft({ itemId: c.itemId, itemName: c.itemName, unit: c.unit, quantity: c.quantity })
    );
  const isCustomComponents = (l: LineDraft) => l.productId !== "" && sig(l.components) !== sig(defaultsOf(l.productId));
  const pickProduct = (key: number, productId: string) =>
    setLine(key, { productId, legacyBoxPrice: null, components: defaultsOf(productId) });

  const setComp = (lineKeyVal: number, compKeyVal: number, patch: Partial<CompDraft>) =>
    setLines((ls) =>
      ls.map((l) =>
        l.key === lineKeyVal ? { ...l, components: l.components.map((c) => (c.key === compKeyVal ? { ...c, ...patch } : c)) } : l
      )
    );
  const removeComp = (lineKeyVal: number, compKeyVal: number) =>
    setLines((ls) => ls.map((l) => (l.key === lineKeyVal ? { ...l, components: l.components.filter((c) => c.key !== compKeyVal) } : l)));

  const addComp = (lineKeyVal: number, itemId: string) => {
    const it = items.find((x) => x.id === itemId);
    if (!it) return;
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== lineKeyVal) return l;
        if (l.components.some((c) => c.kind === "inventory" && c.itemId === itemId)) {
          return {
            ...l,
            components: l.components.map((c) =>
              c.kind === "inventory" && c.itemId === itemId ? { ...c, quantity: String((Number(c.quantity) || 0) + 1) } : c
            ),
          };
        }
        return {
          ...l,
          components: [
            ...l.components,
            { key: nextCompKey(), kind: "inventory", itemId: it.id, itemName: it.name, unit: it.unit, quantity: "1", customPrice: "" },
          ],
        };
      })
    );
  };

  const addCustomCompToLine = (lineKeyVal: number) =>
    setLines((ls) => ls.map((l) => (l.key === lineKeyVal ? { ...l, open: true, components: [...l.components, newCustomComp()] } : l)));

  const restoreDefaultComp = (lineKeyVal: number, dc: { itemId: string; itemName: string; unit: string; quantity: number }) =>
    setLines((ls) =>
      ls.map((l) =>
        l.key === lineKeyVal && !l.components.some((c) => c.kind === "inventory" && c.itemId === dc.itemId)
          ? {
              ...l,
              components: [
                ...l.components,
                {
                  key: nextCompKey(),
                  kind: "inventory",
                  itemId: dc.itemId,
                  itemName: dc.itemName,
                  unit: dc.unit,
                  quantity: String(dc.quantity),
                  customPrice: "",
                },
              ],
            }
          : l
      )
    );

  const resolveLinePricing = (l: LineDraft) => {
    const product = products.find((p) => p.id === l.productId);
    if (!product) {
      return { product: undefined, unitPrice: null as number | null, unitCents: 0, delta: 0 };
    }
    if (product.fixedPrice != null) {
      const calc = calcAdjustedBoxPrice(
        product.fixedPrice,
        product.components,
        l.components.map((c) => ({
          itemId: c.kind === "custom" ? null : c.itemId,
          quantity: c.quantity,
          customPrice: c.kind === "custom" && validMoney(c.customPrice) ? Number(c.customPrice) : null,
        })),
        itemPrices
      );
      return { product, unitPrice: calc.unitPrice, unitCents: calc.unitCents, delta: calc.delta };
    }
    if (l.legacyBoxPrice != null) {
      return { product, unitPrice: l.legacyBoxPrice, unitCents: Math.round(l.legacyBoxPrice * 100), delta: 0 };
    }
    return { product, unitPrice: null as number | null, unitCents: 0, delta: 0 };
  };

  // حساب المجاميع المباشرة في الفاتورة (كل البوكسات بما فيها المحتويات الإضافية + م شحن = الإجمالي بالشحن)
  const boxesTotalCents = lines.reduce((acc, l) => {
    const qty = Number(l.quantity);
    if (!Number.isInteger(qty) || qty < 1 || !l.productId) return acc;
    const { unitPrice, unitCents } = resolveLinePricing(l);
    return unitPrice !== null ? acc + qty * unitCents : acc;
  }, 0);
  const shippingCents = validMoney(shippingPrice) ? Math.round(Number(shippingPrice) * 100) : 0;
  const depositCents = validMoney(deposit) ? Math.round(Number(deposit) * 100) : 0;
  const boxesTotal = Math.round(boxesTotalCents) / 100;
  const grandTotal = Math.round(boxesTotalCents + shippingCents) / 100;
  const remainingTotal = Math.max(0, Math.round(boxesTotalCents + shippingCents - depositCents)) / 100;

  const resetToFresh = () => {
    const [p1, p2] = splitPhones(editing?.customerPhone ?? "");
    const det = editing ? detectGovernorateAndArea(editing.customerAddress ?? "") : { governorate: "", area: "" };
    const gov = editing?.customerGovernorate?.trim() || det.governorate;
    const area = editing?.customerArea?.trim() || (gov === det.governorate ? det.area : "") || (gov ? defaultAreaForGovernorate(gov) : "");
    setDate(editing?.date ?? todayISO());
    setSalesPageId(editing?.salesPageId ?? "");
    setCustomerName(editing?.customerName ?? "");
    setCustomerPhone(p1);
    setCustomerPhone2(p2);
    setShowSecondPhone(p2 !== "");
    setCustomerGovernorate(gov);
    setCustomerArea(area);
    setCustomerAddress(editing ? stripAddressPrefix(editing.customerAddress ?? "", gov, area) : "");
    setShippingPrice(editing?.shippingPrice != null ? String(editing.shippingPrice) : "");
    setDeposit(editing?.deposit && editing.deposit > 0 ? String(editing.deposit) : "");
    setNotes(editing?.notes ?? "");
    setShippingNotes(editing?.shippingNotes ?? "");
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
    if (!customerPhone.trim()) return setError("رقم الهاتف مطلوب (إجباري)");
    const filled = lines.filter((l) => l.productId !== "");
    if (filled.length === 0) return setError("اختر بوكساً واحداً على الأقل");

    for (const l of filled) {
      const name = products.find((p) => p.id === l.productId)?.name ?? "البوكس";
      const qNum = Number(l.quantity);
      if (!Number.isInteger(qNum) || qNum < 1) return setError(`الكمية لـ «${name}» يجب أن تكون عدداً صحيحاً ≥ 1`);
      if (l.components.length === 0) return setError(`«${name}» يحتاج محتوى واحداً على الأقل`);
      for (const c of l.components) {
        if (c.kind === "custom" && !c.itemName.trim()) {
          return setError(`أدخل اسم المحتوى الإضافي داخل «${name}» أو احذفه`);
        }
        if (!(Number(c.quantity) > 0) || Math.abs(Number(c.quantity) * 1000 - Math.round(Number(c.quantity) * 1000)) > 1e-6) {
          return setError(`كمية أحد محتويات «${name}» غير صالحة (رقم أكبر من صفر، حتى 3 خانات عشرية)`);
        }
        if (c.kind === "custom" && c.customPrice.trim() !== "" && !validMoney(c.customPrice)) {
          return setError(`سعر المحتوى الإضافي «${c.itemName.trim()}» غير صالح`);
        }
      }
    }
    const shipTrim = shippingPrice.trim();
    if (shipTrim !== "" && !(AGENT_SHIPPING_TIERS as readonly string[]).includes(shipTrim)) {
      return setError("اختر سعر الشحن من القيم الثابتة (40 أو 70 أو 120 ج.م)");
    }
    if (deposit.trim() !== "" && !validMoney(deposit)) {
      return setError("مبلغ العربون غير صالح");
    }

    const parsedLines = filled.map((l) => {
      const product = products.find((p) => p.id === l.productId);
      const parsedComps: AgentOrderComponentInput[] = l.components.map((c) =>
        c.kind === "custom" || c.itemId === null
          ? {
              itemId: null,
              customName: c.itemName.trim(),
              quantity: Number(c.quantity),
              customPrice: c.customPrice.trim() === "" ? null : Math.round(Number(c.customPrice) * 100) / 100,
            }
          : {
              itemId: c.itemId,
              quantity: Number(c.quantity),
            }
      );
      return {
        productId: l.productId,
        quantity: Number(l.quantity),
        ...(product?.fixedPrice == null && l.legacyBoxPrice != null ? { boxPrice: l.legacyBoxPrice } : {}),
        components: parsedComps,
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
        customerPhone: combinePhones(customerPhone, showSecondPhone ? customerPhone2 : ""),
        customerGovernorate: customerGovernorate.trim(),
        customerArea: customerArea.trim(),
        customerAddress: composeFullAddress(customerGovernorate, customerArea, customerAddress),
        notes: notes.trim(),
        shippingNotes: shippingNotes.trim(),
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
        <div>
          <FieldWrap label="تليفون (11 رقماً) *" htmlFor="ao-phone">
            <Input
              id="ao-phone"
              dir="ltr"
              inputMode="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              maxLength={30}
              placeholder="01012345678"
              required
              className={phone1Check.status === "short" || phone1Check.status === "long" ? "!border-operational" : ""}
            />
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              {phone1Check.status === "ok" ? (
                <span className="font-semibold text-primary-deep">✓ 11 رقم صحيح</span>
              ) : phone1Check.status === "short" ? (
                <span className="inline-flex items-center gap-1 font-semibold text-operational" role="status">
                  <AlertTriangle size={12} />
                  تحذير: رقم الهاتف أقل من 11 رقماً ({phone1Check.digits}/11)
                </span>
              ) : phone1Check.status === "long" ? (
                <span className="inline-flex items-center gap-1 font-semibold text-problem" role="status">
                  <AlertTriangle size={12} />
                  تحذير: رقم الهاتف أكثر من 11 رقماً ({phone1Check.digits}/11)
                </span>
              ) : (
                <span className="text-muted">مطلوب: أدخل رقم هاتف من 11 رقماً</span>
              )}
              {!showSecondPhone && (
                <button
                  type="button"
                  onClick={() => setShowSecondPhone(true)}
                  className="inline-flex items-center gap-1 font-semibold text-primary-deep hover:underline"
                >
                  <Plus size={12} />
                  إضافة رقم هاتف آخر
                </button>
              )}
            </div>
          </FieldWrap>
          {showSecondPhone && (
            <FieldWrap label="رقم هاتف آخر (اختياري — 11 رقماً)" htmlFor="ao-phone-2">
              <div className="flex items-center gap-1.5">
                <Input
                  id="ao-phone-2"
                  dir="ltr"
                  inputMode="tel"
                  value={customerPhone2}
                  onChange={(e) => setCustomerPhone2(e.target.value)}
                  maxLength={30}
                  placeholder="01098765432"
                  className={phone2Check.status === "short" || phone2Check.status === "long" ? "!border-operational" : ""}
                />
                <button
                  type="button"
                  aria-label="إزالة رقم الهاتف الآخر"
                  onClick={() => {
                    setShowSecondPhone(false);
                    setCustomerPhone2("");
                  }}
                  className="flex h-10 w-9 shrink-0 items-center justify-center rounded-control border border-border text-problem hover:bg-problem/10"
                >
                  <X size={14} />
                </button>
              </div>
              {phone2Check.status === "ok" && <p className="mt-1 text-[11px] font-semibold text-primary-deep">✓ 11 رقم صحيح</p>}
              {phone2Check.status === "short" && (
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-operational" role="status">
                  <AlertTriangle size={12} />
                  تحذير: الرقم الإضافي أقل من 11 رقماً ({phone2Check.digits}/11)
                </p>
              )}
              {phone2Check.status === "long" && (
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-problem" role="status">
                  <AlertTriangle size={12} />
                  تحذير: الرقم الإضافي أكثر من 11 رقماً ({phone2Check.digits}/11)
                </p>
              )}
            </FieldWrap>
          )}
        </div>
        <div className="sm:col-span-2 grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <FieldWrap label="المحافظة" htmlFor="ao-governorate">
            <Select
              id="ao-governorate"
              value={customerGovernorate}
              onChange={(e) => {
                const nextGov = e.target.value;
                setCustomerGovernorate(nextGov);
                setCustomerArea(nextGov ? defaultAreaForGovernorate(nextGov) : "");
              }}
            >
              <option value="">اختر المحافظة…</option>
              {SHIPPING_ZONES.map((z) => (
                <option key={z.governorate} value={z.governorate}>
                  {z.governorate}
                </option>
              ))}
            </Select>
          </FieldWrap>
          <FieldWrap label="اسم المنطقة" htmlFor="ao-area">
            <Select
              id="ao-area"
              value={customerArea}
              onChange={(e) => setCustomerArea(e.target.value)}
              disabled={!customerGovernorate}
            >
              <option value="">{customerGovernorate ? "اختر اسم المنطقة…" : "اختر المحافظة أولاً"}</option>
              {areasForGovernorate(customerGovernorate).map((ar) => (
                <option key={ar} value={ar}>
                  {ar}
                </option>
              ))}
            </Select>
          </FieldWrap>
          <div className="sm:col-span-2">
            <FieldWrap label="تفاصيل العنوان" htmlFor="ao-address">
              <Input
                id="ao-address"
                value={customerAddress}
                onChange={(e) => setCustomerAddress(e.target.value)}
                maxLength={250}
                placeholder="الشارع / العمارة / علامة مميزة"
              />
            </FieldWrap>
          </div>
        </div>
      </div>

      {/* الأصناف / البوكسات */}
      <div className="mb-4">
        <div className="mb-1.5 hidden grid-cols-12 gap-2 px-1 text-xs font-semibold text-muted sm:grid">
          <span className="col-span-5">إسم الصنف (البوكس)</span>
          <span className="col-span-3 text-center">الكمية</span>
          <span className="col-span-2 text-center">السعر (تلقائي)</span>
          <span className="col-span-2 text-center">الإجمالي</span>
        </div>
        <div className="flex flex-col gap-2.5">
          {lines.map((l) => {
            const qNum = Number(l.quantity);
            const { product, unitPrice, unitCents, delta } = resolveLinePricing(l);
            const lineSum = l.productId && Number.isInteger(qNum) && qNum >= 1 && unitPrice !== null ? Math.round(qNum * unitCents) / 100 : null;
            const removedDefaults = product
              ? product.components.filter((dc) => !l.components.some((c) => c.kind === "inventory" && c.itemId === dc.itemId))
              : [];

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
                            السعر الثابت للبوكس: <strong className="text-text">{fmtMoney(product.fixedPrice)}</strong> — الإضافة تضيف «سعر الإضافة» والحذف يخصم «سعر الحذف»، وأي محتوى إضافي خارج المخزون يُجمع سعره (إن حُدِّد) تلقائياً.
                          </p>
                        ) : (
                          <p className="mb-2 text-xs text-muted">الكميات لبوكس واحد. يمكنك تعديل الأصناف أو إضافة محتوى إضافي خارج المخزون لهذا الأوردر فقط.</p>
                        )}
                        <div className="flex flex-col gap-1.5">
                          {l.components.map((c) => {
                            if (c.kind === "custom") {
                              const cp = validMoney(c.customPrice) ? Number(c.customPrice) : null;
                              return (
                                <div
                                  key={c.key}
                                  className="flex flex-wrap items-center gap-1.5 rounded-control border border-dashed border-primary-deep/45 bg-primary/5 p-2"
                                >
                                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary-deep">
                                    <PackagePlus size={11} />
                                    خارج المخزون
                                  </span>
                                  <Input
                                    aria-label="اسم المحتوى الإضافي"
                                    value={c.itemName}
                                    onChange={(e) => setComp(l.key, c.key, { itemName: e.target.value })}
                                    maxLength={120}
                                    placeholder="اكتب اسم المحتوى الإضافي..."
                                    className="!h-8 min-w-[140px] flex-1 !px-2 text-xs"
                                  />
                                  <Input
                                    aria-label="كمية المحتوى الإضافي"
                                    dir="ltr"
                                    inputMode="decimal"
                                    value={c.quantity}
                                    onChange={(e) => setComp(l.key, c.key, { quantity: e.target.value })}
                                    placeholder="الكمية"
                                    className="!h-8 !w-16 !px-1.5 text-center text-xs tabular-nums"
                                  />
                                  <Input
                                    aria-label="سعر المحتوى الإضافي (اختياري)"
                                    dir="ltr"
                                    inputMode="decimal"
                                    value={c.customPrice}
                                    onChange={(e) => setComp(l.key, c.key, { customPrice: e.target.value })}
                                    placeholder="السعر (اختياري)"
                                    className="!h-8 !w-24 !px-2 text-center text-xs tabular-nums"
                                  />
                                  <span className="text-[11px] font-medium tabular-nums text-muted">
                                    {cp !== null ? `+${fmtMoney(cp)}` : "بدون سعر"}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`حذف ${c.itemName || "المحتوى الإضافي"}`}
                                    onClick={() => removeComp(l.key, c.key)}
                                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-problem hover:bg-problem/10"
                                  >
                                    <X size={15} />
                                  </button>
                                </div>
                              );
                            }

                            const prices = c.itemId ? itemPrices.get(c.itemId) : undefined;
                            const stock = c.itemId ? itemStock.get(c.itemId) : undefined;
                            const priceHint =
                              prices && (prices.addPrice > 0 || prices.removePrice > 0)
                                ? [prices.addPrice > 0 ? `+${fmtMoney(prices.addPrice)}` : "", prices.removePrice > 0 ? `-${fmtMoney(prices.removePrice)}` : ""].filter(Boolean).join(" / ")
                                : "";
                            return (
                              <div key={c.key} className="flex items-center gap-2">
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
                                <Input aria-label={`كمية ${c.itemName}`} dir="ltr" inputMode="decimal" value={c.quantity} onChange={(e) => setComp(l.key, c.key, { quantity: e.target.value })} className="!w-20 !px-2 text-center" />
                                <span className="w-12 truncate text-xs text-muted">{c.unit}</span>
                                <button type="button" aria-label={`حذف ${c.itemName}`} onClick={() => removeComp(l.key, c.key)} className="flex h-8 w-8 items-center justify-center rounded-control text-problem hover:bg-problem/10">
                                  <X size={15} />
                                </button>
                              </div>
                            );
                          })}
                          {l.components.length === 0 && <p className="text-xs text-problem">أضف صنفاً أو محتوى واحداً على الأقل</p>}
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
                          <div className="flex flex-wrap items-center gap-2">
                            <Select aria-label="إضافة صنف للبوكس" value="" onChange={(e) => { addComp(l.key, e.target.value); if (l.itemQuery) setLine(l.key, { itemQuery: "" }); }} className="min-w-[180px] flex-1">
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
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              icon={<PackagePlus size={14} />}
                              onClick={() => addCustomCompToLine(l.key)}
                            >
                              إضافة محتوى إضافي (خارج المخزون)
                            </Button>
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
        <Button type="button" variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setLines((ls) => [...ls, newProductLine()])} className="mt-2">
          إضافة بوكس آخر
        </Button>
      </div>

      {/* م شحن + مبلغ العربون + ملخص الفاتورة */}
      <div className="mb-4 flex flex-col gap-3 rounded-control border border-border bg-background/60 p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <span className="mb-1.5 block text-sm font-medium text-text">
              م شحن (اختيار من الأسعار الثابتة)
            </span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="سعر الشحن">
              {AGENT_SHIPPING_TIERS.map((tier) => {
                const active = shippingPrice.trim() === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setShippingPrice(active ? "" : tier)}
                    className={`h-10 rounded-control border text-xs font-bold tabular-nums transition-colors ${
                      active
                        ? "border-primary-deep bg-primary/15 text-primary-deep"
                        : "border-border bg-surface text-text hover:border-primary-deep/40"
                    }`}
                  >
                    {tier} ج.م
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={shippingPrice.trim() === ""}
                onClick={() => setShippingPrice("")}
                className={`h-10 rounded-control border text-xs font-semibold transition-colors ${
                  shippingPrice.trim() === ""
                    ? "border-primary-deep bg-primary/15 text-primary-deep"
                    : "border-border bg-surface text-muted hover:text-text"
                }`}
              >
                بدون
              </button>
            </div>
            {shippingPrice.trim() !== "" && !(AGENT_SHIPPING_TIERS as readonly string[]).includes(shippingPrice.trim()) && (
              <p className="mt-1 text-[11px] font-medium text-operational">
                القيمة المسجّلة ({shippingPrice} ج.م) غير قياسية — اختر 40 أو 70 أو 120 ج.م قبل الحفظ.
              </p>
            )}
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

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <FieldWrap label="الملاحظات (تظهر في البوليصة)" htmlFor="ao-notes">
          <Textarea id="ao-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="الاسم على الميدالية / تفاصيل المحتويات..." className="!min-h-[72px]" />
        </FieldWrap>
        <FieldWrap label="ملاحظات شحن (لا تظهر في البوليصة — لإكسل الشحن فقط)" htmlFor="ao-shipping-notes">
          <Textarea id="ao-shipping-notes" value={shippingNotes} onChange={(e) => setShippingNotes(e.target.value)} maxLength={1000} placeholder="ملاحظات خاصة بشركة الشحن أو التوصيل..." className="!min-h-[72px]" />
        </FieldWrap>
      </div>

      {hasPhoneLengthWarning && (
        <p className="mb-2 flex items-center gap-1.5 rounded-control border border-operational/40 bg-operational/10 px-3 py-2 text-xs font-medium text-operational" role="status">
          <AlertTriangle size={14} className="shrink-0" />
          <span>تنبيه: يوجد رقم هاتف عدد أرقامه لا يساوي 11 رقماً، تأكدي من الرقم قبل الحفظ.</span>
        </p>
      )}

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
