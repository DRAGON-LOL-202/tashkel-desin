// نظام أوردرات الفتيات + متابعة المحاسب + الحسابات (يطابق استجابات /api/agent و/api/accounting و/api/sales-agents)
import type { SalesOrderStatus } from "./sales";

export type AgentOrderStatus = "DRAFT" | "EXPORTED" | "CANCELLED";

/** فلاتر التصنيف (تطابق BUCKETS في الباكند) */
export type AgentBucket = "all" | "draft" | "postponed" | "exported" | "executed" | "shipped" | "delivered" | "returned" | "cancelled";

/** محتوى بوكس: صنف مخزون أو محتوى إضافي خارج المخزون (`itemId = null`) */
export interface AgentComponent {
  id?: string;
  itemId: string | null;
  itemName: string;
  unit: string;
  quantity: number;
  isCustom?: boolean;
  customPrice?: number | null;
}

export interface AgentProductComponent {
  itemId: string;
  itemName: string;
  unit: string;
  quantity: number;
  addPrice: number;
  removePrice: number;
  availableQty?: number;
}

export interface AgentProduct {
  id: string;
  name: string;
  /** السعر الثابت اليدوي للبوكس (إن وُجد يُحسب سعر الأوردر تلقائياً منه ومن إضافات/حذوفات المحتويات) */
  fixedPrice: number | null;
  /** محتويات المنتج الثابت الافتراضية */
  components: AgentProductComponent[];
}

/** صنف مخزون يمكن إضافته إلى محتويات بوكس (اسم ووحدة وأسعار إضافة/حذف فقط + الرصيد المتاح) */
export interface AgentItem {
  id: string;
  name: string;
  unit: string;
  addPrice: number;
  removePrice: number;
  availableQty?: number;
}

export interface AgentOrderLine {
  id: string;
  productId: string | null;
  productName: string;
  quantity: number;
  boxPrice?: number | null;
  lineTotal?: number | null;
  /** محتويات الوحدة الواحدة من البوكس في هذا الأوردر */
  components: AgentComponent[];
}

export interface AgentOrder {
  id: string;
  seq: number;
  waybill: string;
  date: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  customerGovernorate?: string;
  customerArea?: string;
  notes: string;
  shippingNotes?: string;
  salesPageId?: string | null;
  salesPageName?: string | null;
  postponedTo?: string | null;
  isPostponed?: boolean;
  /** سعر الخروج (مجموع أسعار البوكسات التي أدخلتها الفتاة، أو تلقائي من المكونات للأوردرات القديمة) */
  sellPrice: number;
  shippingPrice?: number | null;
  totalWithShipping?: number;
  deposit?: number;
  remainingTotal?: number;
  status: AgentOrderStatus;
  /** حالة أوردر المبيعات المرتبط بعد التصدير */
  salesStatus: SalesOrderStatus | null;
  returnFlagged: boolean;
  sentToAccountantAt?: string | null;
  editFlagged?: boolean;
  editNote?: string | null;
  editFlaggedAt?: string | null;
  cancelFlagged?: boolean;
  cancelFlagReason?: string | null;
  cancelFlaggedAt?: string | null;
  exportedAt: string | null;
  shippedAt?: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  lines: AgentOrderLine[];
}

export type AgentOrderComponentInput =
  | { itemId: string; quantity: number }
  | { itemId: null; customName: string; quantity: number; customPrice?: number | null };

export interface AgentOrderLineInput {
  productId: string;
  quantity: number;
  boxPrice?: number;
  components: AgentOrderComponentInput[];
}

export interface AgentOrderInput {
  date: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  customerGovernorate?: string;
  customerArea?: string;
  notes: string;
  shippingNotes?: string;
  salesPageId?: string | null;
  shippingPrice?: number | null;
  deposit?: number | null;
  lines: AgentOrderLineInput[];
}

export interface AgentProfile {
  prefix: number;
  nextSeq: number;
}

export interface AgentSummary {
  total: number;
  unexported: number;
  exported: number;
  executed: number;
  shipped: number;
  delivered: number;
  returned: number;
  cancelled: number;
  deliveredSales: number;
  deliveredCount: number;
  fixedFee: number;
  commission: number;
  totalDue: number;
}

export interface ExportResult {
  id: string;
  result: "EXPORTED" | "ALREADY_EXPORTED" | "CANCELLED" | "ERROR";
  message?: string;
}

export interface SendToAccountantResult {
  id: string;
  result: "SENT" | "ALREADY_SENT" | "ERROR";
  message?: string;
}

export interface FollowOrderLine {
  id: string;
  productName: string;
  quantity: number;
  boxPrice: number | null;
  lineTotal: number | null;
  components: AgentComponent[];
}

export interface FollowStatusCounts {
  all: number;
  EXECUTED: number;
  SHIPPED: number;
  DELIVERED: number;
  RETURNED: number;
}

/** صف في صفحة متابعة المحاسب / تفاصيل حساب فتاة */
export interface FollowOrder {
  id: string;
  waybill: string;
  boxName: string;
  agentId: string | null;
  agentName: string;
  /** AGENT: أوردر فتاة مصدَّر، MANUAL: أوردر يدوي من صفحة المبيعات */
  source: "AGENT" | "MANUAL";
  closerName: string;
  date: string;
  salesPageId?: string | null;
  salesPageName?: string | null;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  customerGovernorate?: string;
  customerArea?: string;
  notes: string;
  shippingNotes?: string;
  lines: FollowOrderLine[];
  /** سعر الخروج (الذي أدخلته الفتاة إن وُجد، وإلا سعر المخزون) */
  sellPrice: number | null;
  /** سعر الخروج من المخزون */
  inventorySellPrice: number | null;
  shippingPrice: number | null;
  agentShippingPrice?: number | null;
  deposit: number;
  extraDeposit: number;
  totalDeposit: number;
  remainingTotal: number;
  totalQuantity: number;
  status: SalesOrderStatus;
  returnFlagged: boolean;
  returnFlaggedAt: string | null;
  cancelled: boolean;
  cancelReason: string | null;
  createdAt: string;
  exportedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  /** يدخل حالياً في حساب المستحقات */
  counted: boolean;
}

export interface OrderLogEntry {
  id: string;
  event: string;
  from: string | null;
  to: string | null;
  by: string;
  at: string;
}

export interface AgentAccountRow extends AgentSummary {
  agentId: string;
  agentName: string;
  isActive: boolean;
  prefix: number | null;
}

export interface AgentAccountTotals {
  total: number;
  delivered: number;
  shipped: number;
  returned: number;
  cancelled: number;
  deliveredSales: number;
  fixedFee: number;
  commission: number;
  totalDue: number;
}

export interface FollowList {
  orders: FollowOrder[];
  /** العدد الكلي المطابق للفلاتر (دقيق دائماً، حتى لو المعروض أقل) */
  total: number;
  hasMore: boolean;
  counts?: FollowStatusCounts;
}

export interface AgentAccountDetail {
  agent: { id: string; name: string };
  summary: AgentSummary;
  orders: FollowOrder[];
  ordersTotal: number;
  hasMore: boolean;
}

export interface GeneralAccounts {
  totalOrders: number;
  deliveredCount: number;
  shippedCount: number;
  returnedCount: number;
  cancelledCount: number;
  /** سعر الخروج من المخزون */
  deliveredSales: number;
  /** سعر الخروج (من الفتاة) */
  deliveredExitPrice: number;
  totalShipping: number;
  /** الإجمالي الكلي = سعر الخروج + الشحن */
  grandTotal: number;
  salesPercent: number;
  shippingPercent: number;
  /** فرق صرف بالجنيه وبالنسبة المئوية بين سعر الخروج من المخزون وسعر الخروج */
  priceDiff: number;
  priceDiffPercent: number;
}

/** إدارة Prefix الفتيات (الإدارة) */
export interface AgentAdminRow {
  id: string;
  name: string;
  username: string;
  isActive: boolean;
  prefix: number | null;
  nextSeq: number | null;
  hasOrders: boolean;
  nextWaybill: number | null;
  maxWaybill: number | null;
}

/** صفحة بيع (مصدر الأوردر للفتيات) */
export interface AgentSalesPage {
  id: string;
  name: string;
}

export interface SalesPageAdminRow {
  id: string;
  name: string;
  isActive: boolean;
  ordersCount: number;
  createdAt: string;
}

export interface PageGeneralAccounts extends GeneralAccounts {
  pageId: string | null;
  pageName: string;
  isActive: boolean;
}

export interface GeneralAccountsResponse {
  general: GeneralAccounts;
  byPage: PageGeneralAccounts[];
}

export interface SupervisorAgentOrder extends AgentOrder {
  agentId: string;
  agentName: string;
  boxName: string;
  exportedByName: string | null;
  cancelledByName?: string | null;
}

export interface SupervisorStatusCounts {
  all: number;
  DRAFT: number;
  POSTPONED: number;
  EXPORTED: number;
  CANCELLED: number;
  READY: number;
  IN_PRODUCTION: number;
  FLAGGED: number;
  SENT: number;
}

export interface SupervisorOrdersList {
  orders: SupervisorAgentOrder[];
  total: number;
  hasMore: boolean;
  counts: SupervisorStatusCounts;
}

export interface SupervisorFilters {
  agents: { id: string; name: string; isActive: boolean }[];
  pages: { id: string; name: string; isActive: boolean }[];
}
