import { useState } from "react";
import { Check, ChevronDown, Hash } from "lucide-react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Input } from "../ui/Field";
import { LoadingState, ErrorState } from "../ui/StatusViews";
import { useToast } from "../ui/ToastProvider";
import { useResource } from "../../hooks/useResource";
import { useSafeAction } from "../../hooks/useSafeAction";
import type { SyncChannel } from "../../lib/liveSync";
import { agentAdminService } from "../../services/agentService";
import type { AgentAdminRow } from "../../types";

const NONE: AgentAdminRow[] = [];
const PREFIX_CHANNELS: SyncChannel[] = ["users", "sales", "accounting"];

function PrefixRow({ agent, onSaved }: { agent: AgentAdminRow; onSaved: () => Promise<void> }) {
  const [value, setValue] = useState(agent.prefix === null ? "" : String(agent.prefix));
  const [busy, setBusy] = useState(false);
  const { show } = useToast();
  const run = useSafeAction();
  // لا يتغير Prefix بعد حجز أي رقم (الباكند يرفض ذلك أيضاً)
  const locked = agent.hasOrders;
  const [startValue, setStartValue] = useState(String(agent.nextSeq ?? 1));
  const n = Number(value);
  const s = Number(startValue);
  const valid = Number.isInteger(n) && n >= 1 && Number.isInteger(s) && s >= 1;
  const dirty = value.trim() !== (agent.prefix === null ? "" : String(agent.prefix)) || startValue.trim() !== String(agent.nextSeq ?? 1);

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const r = await run(() => agentAdminService.setPrefix(agent.id, n, s));
      if (r.ok) show(`تم حفظ ترقيم ${agent.name}`);
      await onSaved();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-3 py-2.5 text-sm last:border-b-0">
      <span className="min-w-[120px] flex-1 font-medium text-text">{agent.name}</span>
      {!agent.isActive && <Badge color="#8A8F98">معطّل</Badge>}
      <Input dir="ltr" inputMode="numeric" aria-label={`Prefix ${agent.name}`} value={value} disabled={locked || busy} onChange={(e) => setValue(e.target.value)} placeholder="Prefix" className="!w-24 !px-2 !py-1.5 text-center tabular-nums" />
      <Input dir="ltr" inputMode="numeric" aria-label={`رقم البدء ${agent.name}`} title="رقم البدء (أول تسلسل)" value={startValue} disabled={locked || busy} onChange={(e) => setStartValue(e.target.value)} placeholder="رقم البدء" className="!w-24 !px-2 !py-1.5 text-center tabular-nums" />
      {!locked && dirty && (
        <Button size="sm" icon={<Check size={13} />} disabled={!valid || busy} onClick={() => void save()}>
          حفظ
        </Button>
      )}
      <span className="text-xs text-muted tabular-nums">
        {agent.prefix === null ? "لم يُحدَّد" : `الرقم التالي ${agent.nextWaybill}${agent.maxWaybill !== null ? ` • الحد الأقصى ${agent.maxWaybill}` : ""}`}
      </span>
      {locked && <span className="text-xs text-muted">مثبّت بعد إنشاء أوردرات</span>}
    </div>
  );
}

// إدارة Prefix الفتيات (الإدارة ومشرف الفتيات). رقم البوليصة = Prefix × 1000 + التسلسل (6 أرقام).
export function PrefixManager({ onChanged }: { onChanged?: () => void } = {}) {
  const agents = useResource<AgentAdminRow[]>(agentAdminService.list, NONE, PREFIX_CHANNELS);
  const [collapsed, setCollapsed] = useState(true);
  const reload = async () => {
    await agents.reload();
    onChanged?.();
  };
  return (
    <Card className="mb-4 overflow-hidden">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-start transition-colors hover:bg-background/40"
      >
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text">
            <Hash size={15} className="shrink-0 text-primary-deep" />
            <span>Prefix الفتيات وترقيم البوليصات</span>
            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-bold tabular-nums text-primary-deep">
              {agents.data.length}
            </span>
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            اضغط لعرض أو تعديل Prefix الفتيات وترقيم البوليصات.
          </p>
        </div>
        <ChevronDown
          size={17}
          className={`shrink-0 text-muted transition-transform duration-150 ${collapsed ? "" : "rotate-180"}`}
        />
      </button>

      {!collapsed && (
        <div className="border-t border-border">
          <p className="border-b border-border bg-background/40 px-3 py-2 text-xs text-muted">
            رقم البوليصة = Prefix × 1000 + الرقم التسلسلي (6 أرقام — مثال: Prefix 300 ورقم البدء 337 ← 300337، أو Prefix 500 ورقم البدء 1 ← 500001). رقم البدء يُضبط قبل أول أوردر فقط. أنشئ حساب الفتاة من «إدارة المستخدمين» بدور «فتاة مبيعات» ثم حدد Prefix هنا.
          </p>
          {agents.loading ? (
            <LoadingState />
          ) : agents.error ? (
            <ErrorState message={agents.error} onRetry={() => void agents.retry()} />
          ) : agents.data.length === 0 ? (
            <p className="px-3 py-5 text-center text-sm text-muted">لا توجد حسابات فتيات بعد.</p>
          ) : (
            agents.data.map((a) => <PrefixRow key={`${a.id}:${a.prefix}:${a.nextSeq}`} agent={a} onSaved={reload} />)
          )}
        </div>
      )}
    </Card>
  );
}
