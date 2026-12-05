import type { AgentOrder, AgentBucket } from "../../types";
import { SALES_STATUS_META } from "../sales/status";

export const BUCKET_LABEL: Record<AgentBucket, string> = {
  all: "الكل",
  draft: "غير مصدّرة",
  postponed: "التأجيل",
  exported: "مصدّرة",
  executed: "تم تنفيذها",
  shipped: "مشحونة",
  delivered: "مسلّمة",
  returned: "مرتجعة",
  cancelled: "ملغاة",
};

export const BUCKET_ORDER: AgentBucket[] = ["all", "draft", "postponed", "exported", "executed", "shipped", "delivered", "returned", "cancelled"];

/** الحالة الظاهرة للفتاة على أوردرها (بدون أي بيانات داخلية) */
export function agentOrderBadge(
  o: Pick<AgentOrder, "status" | "salesStatus" | "returnFlagged" | "postponedTo" | "isPostponed" | "editFlagged" | "cancelFlagged" | "sentToAccountantAt">
): { label: string; color: string } {
  if (o.status === "CANCELLED") return { label: "ملغي", color: "#8A8F98" };
  if (o.isPostponed && o.postponedTo) {
    return { label: o.status === "EXPORTED" ? `مصدّر • مؤجّل حتى ${o.postponedTo}` : `مؤجّل حتى ${o.postponedTo}`, color: "#7C3AED" };
  }
  if (o.status === "DRAFT") return { label: "غير مصدّر", color: "#6B7C93" };
  if (o.salesStatus === "RETURNED" || o.returnFlagged) return { label: "مرتجع", color: SALES_STATUS_META.RETURNED.color };
  if (o.cancelFlagged) return { label: "طلب إلغاء", color: "#C62828" };
  if (o.editFlagged) return { label: "مطلوب تعديل", color: "#D97706" };
  if (o.salesStatus) {
    const m = SALES_STATUS_META[o.salesStatus];
    if (o.salesStatus === "REGISTERED") return { label: "تم التصدير", color: m.color };
    if (o.salesStatus === "EXECUTED" && o.sentToAccountantAt) return { label: "تم التنفيذ • مُرسل للمحاسب", color: m.color };
    return { label: m.label, color: m.color };
  }
  return { label: "تم التصدير", color: "#2E8BC0" };
}

export const rowBadge = (status: keyof typeof SALES_STATUS_META, returnFlagged: boolean, cancelled: boolean) => {
  if (cancelled) return { label: "ملغي", color: "#8A8F98" };
  if (returnFlagged && status !== "RETURNED") return { label: `${SALES_STATUS_META[status].label} • مرتجع`, color: SALES_STATUS_META.RETURNED.color };
  return { label: SALES_STATUS_META[status].label, color: SALES_STATUS_META[status].color };
};
