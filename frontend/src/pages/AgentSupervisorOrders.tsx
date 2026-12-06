import { useCallback, useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import { CalendarClock, CheckCircle2, FileEdit, RotateCcw, Search, Send, SlidersHorizontal, X } from "lucide-react";
import { AppLayout } from "../components/layout/AppLayout";
import { Header } from "../components/header/Header";
import { useAuth } from "../components/auth/AuthProvider";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState } from "../components/ui/EmptyState";
import { Input, Select } from "../components/ui/Field";
import { PaginationBar } from "../components/ui/PaginationBar";
import { ErrorState, LoadingState } from "../components/ui/StatusViews";
import { useToast } from "../components/ui/ToastProvider";
import { AgentOrderModal } from "../components/agent/AgentOrderModal";
import { CancelFlagModal, CancelModal, EditFlagModal, ExportModal, PostponeModal, SendToAccountantModal } from "../components/agent/ExportCancelModals";
import { PrefixManager } from "../components/agent/PrefixManager";
import { SalesPagesManager } from "../components/agent/SalesPagesManager";
import { isSupervisorSelectable, SupervisorOrdersTable } from "../components/agent/SupervisorOrdersTable";
import { clearOrderDraft, hasMeaningfulDraftData, loadOrderDraft, orderDraftKey, type StoredOrderDraft } from "../lib/agentOrderDraft";
import { useResource } from "../hooks/useResource";
import { useSafeAction } from "../hooks/useSafeAction";
import type { SyncChannel } from "../lib/liveSync";
import { agentSupervisorService } from "../services/agentService";
import type {
  AgentItem,
  AgentOrderInput,
  AgentProduct,
  SupervisorAgentOrder,
  SupervisorFilters,
  SupervisorOrdersList,
} from "../types";

export type SupervisorPageMode = "post_production" | "postponed" | "drafts";

const NO_ORDERS: SupervisorOrdersList = {
  orders: [],
  total: 0,
  hasMore: false,
  counts: {
    all: 0,
    DRAFT: 0,
    POSTPONED: 0,
    EXPORTED: 0,
    CANCELLED: 0,
    READY: 0,
    IN_PRODUCTION: 0,
    FLAGGED: 0,
    SENT: 0,
  },
};
const NO_FILTERS: SupervisorFilters = { agents: [], pages: [] };
const POST_PROD_TABS = ["READY", "IN_PRODUCTION", "FLAGGED", "SENT", "CANCELLED", ""] as const;
const POST_PROD_LABEL: Record<(typeof POST_PROD_TABS)[number], string> = {
  READY: "جاهز للإرسال للمحاسب",
  IN_PRODUCTION: "تحت التنفيذ",
  FLAGGED: "معلَّم للمراجعة",
  SENT: "مُرسل للمحاسب",
  CANCELLED: "ملغي",
  "": "الكل",
};
const MODE_HEADER: Record<SupervisorPageMode, { title: string; description: string }> = {
  post_production: {
    title: "متابعة وإرسال للمحاسب",
    description: "مراجعة أوردرات الفتيات بعد تنفيذ الإنتاج وإرسالها للمحاسب، أو تعليمها كتعديل/مرتجع/إلغاء/تأجيل",
  },
  postponed: {
    title: "التأجيلات",
    description: "جميع أوردرات الفتيات المؤجَّلة لتاريخ لاحق مع إمكانية تعديل موعد التأجيل أو إلغائه",
  },
  drafts: {
    title: "الأوردرات غير المصدَّرة",
    description: "الأوردرات التي أدخلتها الفتيات ولم تُصدَّر بعد — يمكنك تصفيتها بالفتاة وتعديلها أو تصديرها للإنتاج",
  },
};
const ORDERS_CHANNELS: SyncChannel[] = ["sales", "accounting"];
const FILTER_CHANNELS: SyncChannel[] = ["users", "accounting", "sales"];
const CATALOG_CHANNELS: SyncChannel[] = ["sales", "inventory"];
const PAGE_SIZE = 20;

export default function AgentSupervisorOrdersPage({ mode = "post_production" }: { mode?: SupervisorPageMode }) {
  const { user } = useAuth();
  const draftKey = user ? orderDraftKey(user.id, "supervisor") : undefined;
  const [savedDraft, setSavedDraft] = useState<StoredOrderDraft | null>(() => loadOrderDraft(draftKey));
  const [showSettings, setShowSettings] = useState(() => mode === "post_production" && user?.accessRole === "sales_agent_supervisor");
  const [postTab, setPostTab] = useState<(typeof POST_PROD_TABS)[number]>("READY");
  const [agentId, setAgentId] = useState("");
  const [salesPageId, setSalesPageId] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<SupervisorAgentOrder | null>(null);
  const [exporting, setExporting] = useState<SupervisorAgentOrder[] | null>(null);
  const [sending, setSending] = useState<SupervisorAgentOrder[] | null>(null);
  const [cancelling, setCancelling] = useState<SupervisorAgentOrder | null>(null);
  const [postponing, setPostponing] = useState<SupervisorAgentOrder | null>(null);
  const [editFlagging, setEditFlagging] = useState<SupervisorAgentOrder | null>(null);
  const [cancelFlagging, setCancelFlagging] = useState<SupervisorAgentOrder | null>(null);
  const { show } = useToast();
  const run = useSafeAction();

  const status = mode === "postponed" ? "POSTPONED" : mode === "drafts" ? "DRAFT" : postTab;
  const selectionMode: "send" | "export" | "none" =
    mode === "drafts" ? "export" : mode === "post_production" && postTab === "READY" ? "send" : "none";

  const q = search.trim();
  const loader = useCallback(
    () =>
      agentSupervisorService.orders({
        status,
        agentId,
        salesPageId,
        q,
        from,
        to,
        limit: String(PAGE_SIZE),
        offset: String((page - 1) * PAGE_SIZE),
      }),
    [status, agentId, salesPageId, q, from, to, page]
  );
  const orders = useResource<SupervisorOrdersList>(loader, NO_ORDERS, ORDERS_CHANNELS);
  const filters = useResource<SupervisorFilters>(agentSupervisorService.filters, NO_FILTERS, FILTER_CHANNELS);
  const products = useResource<AgentProduct[]>(agentSupervisorService.products, [], CATALOG_CHANNELS);
  const items = useResource<AgentItem[]>(agentSupervisorService.items, [], CATALOG_CHANNELS);

  const selectableOnPage = useMemo(
    () => (selectionMode === "none" ? [] : orders.data.orders.filter((o) => isSupervisorSelectable(o, selectionMode))),
    [orders.data.orders, selectionMode]
  );
  const selectedItems = useMemo(
    () => selectableOnPage.filter((o) => selectedIds.has(o.id)),
    [selectableOnPage, selectedIds]
  );

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? new Set(selectableOnPage.map((o) => o.id)) : new Set());
  };

  const doExport = async (list: SupervisorAgentOrder[]) => {
    const r = await run(() => agentSupervisorService.exportOrders(list.map((o) => o.id)));
    if (!r.ok) return;
    const exportedCount = r.value.results.filter((x) => x.result === "EXPORTED").length;
    const alreadyCount = r.value.results.filter((x) => x.result === "ALREADY_EXPORTED").length;
    const firstErr = r.value.results.find((x) => x.result === "ERROR")?.message;
    if (exportedCount > 0) show(`تم تصدير ${exportedCount} ${exportedCount === 1 ? "أوردر" : "أوردرات"} للإنتاج`);
    else if (alreadyCount > 0) show("تم تصدير هذه الأوردرات مسبقاً");
    if (firstErr) show(firstErr, "error");
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const o of list) next.delete(o.id);
      return next;
    });
    await orders.reload();
  };

  const doSendToAccountant = async (list: SupervisorAgentOrder[]) => {
    const r = await run(() => agentSupervisorService.sendToAccountant(list.map((o) => o.id)));
    if (!r.ok) return;
    const sentCount = r.value.results.filter((x) => x.result === "SENT").length;
    const alreadyCount = r.value.results.filter((x) => x.result === "ALREADY_SENT").length;
    const firstErr = r.value.results.find((x) => x.result === "ERROR")?.message;
    if (sentCount > 0) show(`تم إرسال ${sentCount} ${sentCount === 1 ? "أوردر" : "أوردرات"} للمحاسب`);
    else if (alreadyCount > 0) show("تم إرسال هذه الأوردرات للمحاسب مسبقاً");
    if (firstErr) show(firstErr, "error");
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const o of list) next.delete(o.id);
      return next;
    });
    await orders.reload();
  };

  const doCancel = async (o: SupervisorAgentOrder, reason: string) => {
    const r = await run(() => agentSupervisorService.cancel(o.id, reason));
    if (r.ok) show("تم إلغاء الأوردر");
    await orders.reload();
    return r.ok;
  };

  const doEdit = async (input: AgentOrderInput) => {
    if (!editing) return false;
    const r = await run(() => agentSupervisorService.update(editing.id, input));
    if (r.ok) show("تم حفظ تعديلات الأوردر");
    await orders.reload();
    return r.ok;
  };

  const doPostpone = async (o: SupervisorAgentOrder, postponedTo: string | null) => {
    const r = await run(() => agentSupervisorService.postpone(o.id, postponedTo));
    if (r.ok) show(postponedTo ? `تم تأجيل الأوردر حتى ${postponedTo}` : "تم إلغاء التأجيل");
    await orders.reload();
    return r.ok;
  };

  const doEditFlag = async (o: SupervisorAgentOrder, flagged: boolean, note?: string) => {
    const r = await run(() => agentSupervisorService.setEditFlag(o.id, flagged, note));
    if (r.ok) show(flagged ? "تم إرسال ملاحظة التعديل لشاشة الإنتاج" : "تم إلغاء علامة التعديل");
    await orders.reload();
    return r.ok;
  };

  const doReturnFlag = async (o: SupervisorAgentOrder, flagged: boolean) => {
    const r = await run(() => agentSupervisorService.setReturnFlag(o.id, flagged));
    if (r.ok) show(flagged ? "تم تعليم الأوردر كمرتجع ليراجعه الإنتاج" : "تم إلغاء علامة المرتجع");
    await orders.reload();
  };

  const doCancelFlag = async (o: SupervisorAgentOrder, flagged: boolean, reason?: string) => {
    const r = await run(() => agentSupervisorService.setCancelFlag(o.id, flagged, reason));
    if (r.ok) show(flagged ? "تم تعليم الأوردر بطلب إلغاء ليراجعه الإنتاج" : "تم إلغاء طلب الإلغاء");
    await orders.reload();
    return r.ok;
  };

  const hasFilters = Boolean((mode === "post_production" && postTab !== "READY") || agentId || salesPageId || q || from || to);
  const resetFilters = () => {
    if (mode === "post_production") setPostTab("READY");
    setAgentId("");
    setSalesPageId("");
    setSearch("");
    setFrom("");
    setTo("");
    setPage(1);
    setSelectedIds(new Set());
  };

  const meta = MODE_HEADER[mode];
  const counts = orders.data.counts;

  return (
    <AppLayout
      headerSlot={(openMobileNav) => (
        <Header
          title={meta.title}
          description={meta.description}
          onOpenMobileNav={openMobileNav}
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<SlidersHorizontal size={15} />}
              onClick={() => setShowSettings((v) => !v)}
            >
              {showSettings ? "إخفاء الترقيم والصفحات" : "الترقيم وصفحات البيع"}
            </Button>
          }
        />
      )}
    >
      {/* تنقّل سريع بين صفحات مشرفة الفتيات الثلاث */}
      <nav aria-label="أقسام إشراف الفتيات" className="mb-4 flex flex-wrap items-center gap-2">
        <NavLink
          to="/agent-supervisor"
          end
          className={({ isActive }) =>
            `inline-flex items-center gap-2 rounded-control border px-3 py-1.5 text-xs font-semibold transition-colors ${
              isActive ? "border-primary-deep bg-primary/15 text-primary-deep" : "border-border bg-surface text-muted hover:text-text"
            }`
          }
        >
          <Send size={13} />
          <span>متابعة وإرسال للمحاسب</span>
          <span className="rounded-full bg-border/70 px-1.5 py-0.5 text-[10px] tabular-nums leading-none text-text">{counts.READY}</span>
        </NavLink>
        <NavLink
          to="/agent-supervisor/postponed"
          className={({ isActive }) =>
            `inline-flex items-center gap-2 rounded-control border px-3 py-1.5 text-xs font-semibold transition-colors ${
              isActive ? "border-primary-deep bg-primary/15 text-primary-deep" : "border-border bg-surface text-muted hover:text-text"
            }`
          }
        >
          <CalendarClock size={13} />
          <span>التأجيلات</span>
          <span className="rounded-full bg-border/70 px-1.5 py-0.5 text-[10px] tabular-nums leading-none text-text">{counts.POSTPONED}</span>
        </NavLink>
        <NavLink
          to="/agent-supervisor/drafts"
          className={({ isActive }) =>
            `inline-flex items-center gap-2 rounded-control border px-3 py-1.5 text-xs font-semibold transition-colors ${
              isActive ? "border-primary-deep bg-primary/15 text-primary-deep" : "border-border bg-surface text-muted hover:text-text"
            }`
          }
        >
          <FileEdit size={13} />
          <span>الأوردرات غير المصدّرة</span>
          <span className="rounded-full bg-border/70 px-1.5 py-0.5 text-[10px] tabular-nums leading-none text-text">{counts.DRAFT}</span>
        </NavLink>
      </nav>

      {!editing && savedDraft && hasMeaningfulDraftData(savedDraft) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-control border border-primary-deep/40 bg-primary/10 px-3.5 py-2.5 text-sm">
          <div className="min-w-0">
            <p className="font-semibold text-primary-deep">
              لديك تعديل محفوظ تلقائياً
              {savedDraft.targetWaybill ? ` للأوردر ${savedDraft.targetWaybill}` : ""}
              {savedDraft.customerName ? ` — ${savedDraft.customerName}` : ""}
            </p>
            <p className="text-xs text-muted">تم حفظ بياناتك تلقائياً قبل الخروج.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              icon={<RotateCcw size={13} />}
              onClick={() => {
                const match = orders.data.orders.find((o) => o.id === savedDraft.targetId);
                if (match) setEditing(match);
                else show(`افتح الأوردر ${savedDraft.targetWaybill ?? ""} واضغط «تعديل» لاستكمال التعديلات المحفوظة`, "info");
              }}
            >
              استكمال التعديل
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                clearOrderDraft(draftKey);
                setSavedDraft(null);
              }}
            >
              مسح
            </Button>
          </div>
        </div>
      )}

      {showSettings && (
        <>
          <PrefixManager onChanged={() => void filters.reload()} />
          <SalesPagesManager onChanged={() => void filters.reload()} />
        </>
      )}

      {/* تبويبات مرحلة ما بعد الإنتاج */}
      {mode === "post_production" && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="حالة متابعة الأوردر">
            {POST_PROD_TABS.map((s) => {
              const active = postTab === s;
              const n = s === "" ? counts.all : counts[s];
              return (
                <button
                  key={s || "all"}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setPostTab(s);
                    setPage(1);
                    setSelectedIds(new Set());
                  }}
                  className={`inline-flex items-center gap-2 rounded-control border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? "border-primary-deep bg-primary/15 text-primary-deep"
                      : "border-transparent text-muted hover:border-border hover:bg-surface hover:text-text"
                  }`}
                >
                  <span>{POST_PROD_LABEL[s]}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums leading-none ${
                      active ? "bg-primary-deep text-background" : "bg-border/70 text-muted"
                    }`}
                  >
                    {n}
                  </span>
                </button>
              );
            })}
          </div>
          <span className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-muted">
            المعروض: <strong className="tabular-nums text-text">{orders.data.total}</strong> أوردر
          </span>
        </div>
      )}

      {/* شريط البحث والفلترة */}
      <Card className="mb-4 p-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
                setSelectedIds(new Set());
              }}
              placeholder="ابحث باسم العميل، رقم الهاتف، رقم البوليصة أو اسم الفتاة..."
              aria-label="بحث"
              className="!pr-9"
            />
          </div>
          <Select
            aria-label="الفتاة"
            value={agentId}
            onChange={(e) => {
              setAgentId(e.target.value);
              setPage(1);
              setSelectedIds(new Set());
            }}
            className="!w-40"
          >
            <option value="">كل الفتيات</option>
            {filters.data.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{a.isActive ? "" : " (معطّلة)"}
              </option>
            ))}
          </Select>
          <Select
            aria-label="الصفحة"
            value={salesPageId}
            onChange={(e) => {
              setSalesPageId(e.target.value);
              setPage(1);
              setSelectedIds(new Set());
            }}
            className="!w-40"
          >
            <option value="">كل الصفحات</option>
            <option value="__NONE__">بلا صفحة</option>
            {filters.data.pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.isActive ? "" : " (موقوفة)"}
              </option>
            ))}
          </Select>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted">من</span>
            <Input
              type="date"
              aria-label="من تاريخ"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
                setSelectedIds(new Set());
              }}
              className="!w-40"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted">إلى</span>
            <Input
              type="date"
              aria-label="إلى تاريخ"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
                setSelectedIds(new Set());
              }}
              className="!w-40"
            />
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex h-10 items-center gap-1.5 rounded-control border border-border px-3 text-xs font-medium text-muted transition-colors hover:border-primary-deep/40 hover:text-text"
            >
              <RotateCcw size={13} />
              <span>مسح</span>
            </button>
          )}
        </div>
      </Card>

      {/* شريط التحديد الجماعي */}
      {!orders.loading && selectableOnPage.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-text">
              <input
                type="checkbox"
                checked={selectableOnPage.length > 0 && selectableOnPage.every((o) => selectedIds.has(o.id))}
                onChange={(e) => toggleSelectAll(e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-primary-deep"
              />
              <span>
                {selectionMode === "send" ? "تحديد كل الجاهز للإرسال للمحاسب" : "تحديد كل المسودات المعروضة للتصدير"}
              </span>
            </label>
            {selectedItems.length > 0 && (
              <span className="rounded-full bg-primary/15 px-2.5 py-0.5 font-bold tabular-nums text-primary-deep">
                تم تحديد {selectedItems.length} {selectedItems.length === 1 ? "أوردر" : "أوردرات"}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectionMode === "send" ? (
              <Button
                size="sm"
                icon={<CheckCircle2 size={14} />}
                disabled={selectedItems.length === 0}
                onClick={() => setSending(selectedItems)}
              >
                {`إرسال المحدد للمحاسب (${selectedItems.length})`}
              </Button>
            ) : (
              <Button
                size="sm"
                icon={<Send size={14} />}
                disabled={selectedItems.length === 0}
                onClick={() => setExporting(selectedItems)}
              >
                {`تصدير المحدد للإنتاج (${selectedItems.length})`}
              </Button>
            )}
            {selectedItems.length > 0 && (
              <button
                type="button"
                aria-label="إلغاء تحديد الأوردرات"
                onClick={() => setSelectedIds(new Set())}
                className="inline-flex h-8 items-center gap-1 rounded-control border border-border px-2.5 text-xs text-muted hover:text-text"
              >
                <X size={13} />
                <span>إلغاء التحديد</span>
              </button>
            )}
          </div>
        </div>
      )}

      {orders.loading ? (
        <LoadingState variant="table" />
      ) : orders.error ? (
        <ErrorState message={orders.error} onRetry={() => void orders.retry()} />
      ) : orders.data.orders.length === 0 ? (
        <Card>
          <EmptyState
            title={
              mode === "postponed"
                ? "لا توجد أوردرات مؤجَّلة"
                : mode === "drafts"
                  ? "لا توجد أوردرات غير مصدَّرة"
                  : status === "READY"
                    ? "لا توجد أوردرات جاهزة للإرسال للمحاسب"
                    : "لا توجد أوردرات مطابقة"
            }
            description={
              mode === "drafts"
                ? "كل أوردرات الفتيات الحالية مصدَّرة بالفعل أو مؤجَّلة."
                : mode === "post_production" && status === "READY"
                  ? "الأوردرات تظهر هنا فور تنفيذها في الإنتاج قبل إرسالها للمحاسب."
                  : "جرّب تغيير الفلاتر أو البحث."
            }
            action={
              page > 1 && orders.data.total > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setPage(Math.max(1, Math.ceil(orders.data.total / PAGE_SIZE)));
                    setSelectedIds(new Set());
                  }}
                >
                  العودة لآخر صفحة متاحة
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <SupervisorOrdersTable
            orders={orders.data.orders}
            selectionMode={selectionMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onToggleSelectAll={toggleSelectAll}
            onEditOne={setEditing}
            onExportOne={(o) => setExporting([o])}
            onSendOne={(o) => setSending([o])}
            onEditFlagOne={(o, flagged) => {
              if (flagged) setEditFlagging(o);
              else void doEditFlag(o, false);
            }}
            onReturnFlagOne={(o, flagged) => void doReturnFlag(o, flagged)}
            onCancelFlagOne={(o, flagged) => {
              if (flagged) setCancelFlagging(o);
              else void doCancelFlag(o, false);
            }}
            onPostponeOne={setPostponing}
            onCancelOne={setCancelling}
          />
          <PaginationBar
            page={page}
            pageSize={PAGE_SIZE}
            total={orders.data.total}
            onPageChange={(p) => {
              setPage(p);
              setSelectedIds(new Set());
            }}
          />
        </Card>
      )}

      {editing && (
        <AgentOrderModal
          key={editing.id}
          open
          editing={editing}
          products={products.data}
          items={items.data}
          pages={filters.data.pages.filter((p) => p.isActive || p.id === editing.salesPageId)}
          draftKey={draftKey}
          initialDraft={savedDraft}
          onDraftChange={setSavedDraft}
          onClose={() => setEditing(null)}
          onSubmit={doEdit}
        />
      )}
      {exporting && (
        <ExportModal
          open
          orders={exporting}
          onClose={() => setExporting(null)}
          onConfirm={() => doExport(exporting)}
        />
      )}
      {sending && (
        <SendToAccountantModal
          open
          orders={sending}
          onClose={() => setSending(null)}
          onConfirm={() => doSendToAccountant(sending)}
        />
      )}
      {cancelling && (
        <CancelModal
          open
          order={cancelling}
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => doCancel(cancelling, reason)}
        />
      )}
      {postponing && (
        <PostponeModal
          open
          order={postponing}
          onClose={() => setPostponing(null)}
          onConfirm={(d) => doPostpone(postponing, d)}
        />
      )}
      {editFlagging && (
        <EditFlagModal
          open
          order={editFlagging}
          onClose={() => setEditFlagging(null)}
          onConfirm={(note) => doEditFlag(editFlagging, true, note)}
        />
      )}
      {cancelFlagging && (
        <CancelFlagModal
          open
          order={cancelFlagging}
          onClose={() => setCancelFlagging(null)}
          onConfirm={(reason) => doCancelFlag(cancelFlagging, true, reason)}
        />
      )}
    </AppLayout>
  );
}
