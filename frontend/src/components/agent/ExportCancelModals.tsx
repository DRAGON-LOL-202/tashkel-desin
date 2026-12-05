import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Textarea } from "../ui/Field";
import { fmtMoney } from "../inventory/format";
import { todayISO } from "../../lib/date";
import type { AgentOrder } from "../../types";

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  orders: (AgentOrder & { agentName?: string })[];
  onConfirm: () => Promise<void>;
}

// مراجعة وتأكيد التصدير: لا خصم مخزون هنا إطلاقاً، والأوردر بعده لا يُحذف نهائياً.
export function ExportModal({ open, onClose, orders, onConfirm }: ExportModalProps) {
  const [busy, setBusy] = useState(false);
  const total = orders.reduce((a, o) => a + Math.round(o.sellPrice * 100), 0) / 100;
  return (
    <Modal open={open} onClose={onClose} title={`تصدير ${orders.length} ${orders.length === 1 ? "أوردر" : "أوردرات"} للإنتاج`} description="راجع الأوردرات قبل التأكيد" size="lg">
      <div className="mb-3 max-h-64 overflow-y-auto rounded-control border border-border">
        {orders.map((o) => (
          <div key={o.id} className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0">
            <span className="font-bold tabular-nums">{o.waybill}</span>
            <span className="min-w-0 flex-1 truncate">
              {o.customerName}
              {o.agentName && <span className="ms-1.5 text-xs text-muted">({o.agentName})</span>}
            </span>
            <span className="hidden min-w-0 max-w-[40%] truncate text-xs text-muted sm:block">{o.lines.map((l) => (l.quantity > 1 ? `${l.productName} × ${l.quantity}` : l.productName)).join("، ")}</span>
            <span className="tabular-nums text-muted">{fmtMoney(o.sellPrice)}</span>
          </div>
        ))}
      </div>
      <p className="mb-1 text-sm text-text">إجمالي سعر البيع: <b className="tabular-nums">{fmtMoney(total)}</b></p>
      <p className="mb-4 text-xs text-muted">بعد التصدير تظهر الأوردرات لفريق التنفيذ، ولا يمكن حذفها نهائياً (الإلغاء متاح قبل التنفيذ مع ذكر السبب).</p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          رجوع
        </Button>
        <Button
          disabled={busy || orders.length === 0}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "جارٍ التصدير…" : "تأكيد التصدير"}
        </Button>
      </div>
    </Modal>
  );
}

interface SendToAccountantModalProps {
  open: boolean;
  onClose: () => void;
  orders: (AgentOrder & { agentName?: string })[];
  onConfirm: () => Promise<void>;
}

// مراجعة وتأكيد إرسال الأوردرات المنفَّذة إلى المحاسب بعد مراجعة مشرفة الفتيات
export function SendToAccountantModal({ open, onClose, orders, onConfirm }: SendToAccountantModalProps) {
  const [busy, setBusy] = useState(false);
  const total = orders.reduce((a, o) => a + Math.round(o.sellPrice * 100), 0) / 100;
  return (
    <Modal open={open} onClose={onClose} title={`إرسال ${orders.length} ${orders.length === 1 ? "أوردر" : "أوردرات"} للمحاسب`} description="ستظهر هذه الأوردرات المنفَّذة فوراً في شاشة «متابعة أوردرات المبيعات» لدى المحاسب." size="lg">
      <div className="mb-3 max-h-64 overflow-y-auto rounded-control border border-border">
        {orders.map((o) => (
          <div key={o.id} className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0">
            <span className="font-bold tabular-nums">{o.waybill}</span>
            <span className="min-w-0 flex-1 truncate">
              {o.customerName}
              {o.agentName && <span className="ms-1.5 text-xs text-muted">({o.agentName})</span>}
            </span>
            <span className="hidden min-w-0 max-w-[40%] truncate text-xs text-muted sm:block">{o.lines.map((l) => (l.quantity > 1 ? `${l.productName} × ${l.quantity}` : l.productName)).join("، ")}</span>
            <span className="tabular-nums text-muted">{fmtMoney(o.sellPrice)}</span>
          </div>
        ))}
      </div>
      <p className="mb-4 text-sm text-text">إجمالي سعر البيع: <b className="tabular-nums">{fmtMoney(total)}</b></p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          رجوع
        </Button>
        <Button
          disabled={busy || orders.length === 0}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "جارٍ الإرسال…" : "تأكيد الإرسال للمحاسب"}
        </Button>
      </div>
    </Modal>
  );
}

interface PostponeModalProps {
  open: boolean;
  onClose: () => void;
  order: AgentOrder;
  onConfirm: (postponedTo: string | null) => Promise<boolean>;
}

function addOneDayISO(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

// نافذة تأجيل الأوردر (أو تعديل تاريخ التأجيل / إلغائه)
export function PostponeModal({ open, onClose, order, onConfirm }: PostponeModalProps) {
  const today = todayISO();
  const minDate = addOneDayISO(today);
  const initialDate = order.postponedTo && order.postponedTo > today ? order.postponedTo : minDate;
  const [date, setDate] = useState(initialDate);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submitDate = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= today) {
      setError("اختر تاريخاً بعد اليوم");
      return;
    }
    setError("");
    setBusy(true);
    try {
      if (await onConfirm(date)) onClose();
    } finally {
      setBusy(false);
    }
  };

  const clearPostpone = async () => {
    setBusy(true);
    try {
      if (await onConfirm(null)) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`تأجيل الأوردر ${order.waybill}`}
      description="ينتقل الأوردر إلى خانة «التأجيل» حتى التاريخ المحدد، ويعود تلقائياً للتصدير/المتابعة عند حلوله (ولا يمس المخزون)."
      size="md"
    >
      <FieldWrap label="تاريخ التأجيل" htmlFor="postpone-date" error={error}>
        <Input
          id="postpone-date"
          type="date"
          min={minDate}
          value={date}
          onChange={(e) => {
            setDate(e.target.value);
            if (error) setError("");
          }}
        />
      </FieldWrap>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {order.isPostponed ? (
          <Button variant="secondary" disabled={busy} onClick={() => void clearPostpone()}>
            إلغاء التأجيل الآن
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={onClose}>
            تراجع
          </Button>
          <Button disabled={busy} onClick={() => void submitDate()}>
            {busy ? "جارٍ الحفظ…" : "حفظ التأجيل"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

interface CancelModalProps {
  open: boolean;
  onClose: () => void;
  order: AgentOrder;
  onConfirm: (reason: string) => Promise<boolean>;
}

// إلغاء أوردر مصدَّر قبل التنفيذ: السبب إلزامي (3 أحرف على الأقل كما في الباكند) + تأكيد صريح
export function CancelModal({ open, onClose, order, onConfirm }: CancelModalProps) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (reason.trim().length < 3) return setError("اكتب سبب الإلغاء (3 أحرف على الأقل)");
    setBusy(true);
    try {
      if (await onConfirm(reason.trim())) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={`إلغاء الأوردر ${order.waybill}`} description="يبقى الأوردر ورقم بوليصته محفوظين، ولا يدخل في حساب المستحقات. لا تتأثر حركة المخزون تلقائياً." size="md">
      <FieldWrap label="سبب الإلغاء" htmlFor="cancel-reason" error={error}>
        <Textarea id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
      </FieldWrap>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          تراجع
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void submit()}>
          {busy ? "جارٍ الإلغاء…" : "تأكيد الإلغاء"}
        </Button>
      </div>
    </Modal>
  );
}

interface EditFlagModalProps {
  open: boolean;
  onClose: () => void;
  order: AgentOrder;
  onConfirm: (note: string) => Promise<boolean>;
}

export function EditFlagModal({ open, onClose, order, onConfirm }: EditFlagModalProps) {
  const [note, setNote] = useState(order.editNote ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = note.trim();
    if (trimmed.length < 3) {
      setError("أدخل ملاحظة التعديل (3 أحرف على الأقل)");
      return;
    }
    setBusy(true);
    try {
      if (await onConfirm(trimmed)) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`تعليم الأوردر ${order.waybill} للتعديل`}
      description="تم تنفيذ هذا الأوردر في الإنتاج بالفعل. ستظهر ملاحظة التعديل باللون البرتقالي على كارت الأوردر في شاشة الإنتاج ليلاحظه الفريق ويعدّله."
      size="md"
    >
      <FieldWrap label="تفاصيل التعديل المطلوب" htmlFor="edit-flag-note" error={error}>
        <Textarea
          id="edit-flag-note"
          rows={3}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            if (error) setError("");
          }}
          placeholder="مثال: استبدال بوكس السحاب بـ بوكس القلب + إضافة عطر 30مم..."
        />
      </FieldWrap>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          تراجع
        </Button>
        <Button disabled={busy} onClick={() => void submit()}>
          {busy ? "جارٍ الحفظ…" : "إرسال ملاحظة التعديل"}
        </Button>
      </div>
    </Modal>
  );
}

interface CancelFlagModalProps {
  open: boolean;
  onClose: () => void;
  order: AgentOrder;
  onConfirm: (reason: string) => Promise<boolean>;
}

export function CancelFlagModal({ open, onClose, order, onConfirm }: CancelFlagModalProps) {
  const [reason, setReason] = useState(order.cancelFlagReason ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setError("أدخل سبب طلب الإلغاء (3 أحرف على الأقل)");
      return;
    }
    setBusy(true);
    try {
      if (await onConfirm(trimmed)) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`تعليم الأوردر ${order.waybill} كـ ملغي (بعد التنفيذ)`}
      description="لأن الأوردر تم تنفيذه وخُصم مخزونه، سيظهر باللون الأحمر في الإنتاج ليراجعه الفريق ويسترد مكوناته. يُمنع إرساله للمحاسب حتى المراجعة."
      size="md"
    >
      <FieldWrap label="سبب الإلغاء" htmlFor="cancel-flag-reason" error={error}>
        <Textarea
          id="cancel-flag-reason"
          rows={3}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (error) setError("");
          }}
          placeholder="مثال: العميل ألغى الطلب قبل التسليم لشركة الشحن..."
        />
      </FieldWrap>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          تراجع
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void submit()}>
          {busy ? "جارٍ الحفظ…" : "تأكيد التعليم كـ ملغي"}
        </Button>
      </div>
    </Modal>
  );
}
