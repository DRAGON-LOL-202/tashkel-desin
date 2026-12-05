import { Router } from "express";
import type { User } from "../generated/prisma/client.ts";
import { prisma } from "../db.js";
import { isStaff, requireAuth, requireStaff } from "../middleware/auth.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/httpError.js";
import { computeDailyTime } from "../utils/timeStats.js";
import { serializeTask, taskInclude } from "../utils/taskSerialize.js";
import { assertAttachmentsAllowed, deleteUnreferencedObjects } from "../utils/attachments.js";
import { keysOf, removedKeys } from "../utils/attachmentKeys.ts";
import { mentionedUserIds, notify } from "../utils/notify.js"; // الإشعارات: أفضل جهد، لا تُفشل العملية
import { MAX_TIMER_MINUTES, MS_PER_MINUTE, effectiveStatus, remainingAt } from "../utils/timerMath.js";
import {
  commentSchema,
  copyTaskSchema,
  createTaskSchema,
  listQuerySchema,
  moveSchema,
  moveUnfinishedSchema,
  producedCountSchema,
  progressSchema,
  reorderSchema,
  stopSchema,
  timerExtendSchema,
  timerSetSchema,
  timerStartSchema,
  updateTaskSchema,
} from "../validators/tasks.js";

export const tasksRouter = Router();
tasksRouter.use(requireAuth);

const idOf = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : "");

function addDaysISO(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const MAX_RANGE_DAYS = 45; // الحد الأقصى لفترة جلب المهام الكاملة (شبكة التقويم 42 يوماً وشهر الفريق ≤ 31)
const MAX_STATS_DAYS = 400; // الحد الأقصى لفترة الإحصائيات المجمّعة (أرقام صغيرة فقط، تكفي سنة كاملة)
const LIST_HARD_CAP = 5000; // سقف أمان: عند بلوغه نرفض بدل القص الصامت

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

// نطاق صالح أو خطأ واضح
function requireRange(q: { date?: string; from?: string; to?: string }, maxDays: number = MAX_RANGE_DAYS) {
  if (q.date) return { gte: q.date, lte: q.date };
  if (!q.from || !q.to) throw badRequest("حدّد يوماً (date) أو فترة كاملة (from و to)");
  if (q.to < q.from) throw badRequest("تاريخ النهاية قبل تاريخ البداية");
  if (daysBetween(q.from, q.to) > maxDays) throw badRequest(`الفترة لا يمكن أن تتجاوز ${maxDays} يوماً`);
  return { gte: q.from, lte: q.to };
}

// المرحلة C: عند TASKS_REQUIRE_RANGE=true يرفض GET /api/tasks أي طلب بلا فترة أو بفترة > 45 يوماً.
// يُقرأ عند كل طلب (لا يُخزَّن) ليسهل اختباره. فعّله بعد انتشار الواجهة الجديدة على كل العملاء.
const strictRangeEnabled = () => process.env.TASKS_REQUIRE_RANGE?.trim().toLowerCase() === "true";

// المصمم: مهامه فقط مهما كانت الفلاتر؛ الإدارة: الكل أو مسؤول محدد
// board: لوحة المهام المطلوبة؛ الافتراضي DESIGN حتى لا تتغير نتائج الواجهات القديمة.
type Board = "DESIGN" | "PRODUCTION";
function scopeOf(me: User, assigneeId?: string, board: Board = "DESIGN") {
  return { board, ...(isStaff(me) ? (assigneeId ? { assignedToId: assigneeId } : {}) : { assignedToId: me.id }) };
}

async function loadTask(id: string) {
  return prisma().task.findUnique({ where: { id }, include: taskInclude });
}

// المصمم يصل إلى مهامه هو فقط؛ ADMIN/MANAGER إلى الكل.
async function getTaskFor(user: User, rawId: unknown) {
  const task = await loadTask(idOf(rawId));
  if (!task) throw notFound("المهمة غير موجودة");
  if (!isStaff(user) && task.assignedToId !== user.id) throw forbidden("هذه المهمة ليست لك");
  return task;
}

async function respondTask(res: { json: (b: unknown) => unknown }, id: string) {
  const fresh = await loadTask(id);
  if (!fresh) throw notFound("المهمة غير موجودة");
  res.json({ task: serializeTask(fresh) });
}

// المهمة + كل أحفادها (المهام الفرعية)
async function treeIds(rootId: string): Promise<string[]> {
  const db = prisma();
  const all = [rootId];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const kids = await db.task.findMany({ where: { parentId: { in: frontier } }, select: { id: true } });
    frontier = kids.map((k) => k.id).filter((id) => !all.includes(id));
    all.push(...frontier);
  }
  return all;
}

// أسفل ترتيب بين نفس المسؤول/اليوم/الأب (المكتمل يُنقل لأسفل)
async function bottomOrder(t: { id: string; assignedToId: string; date: string; parentId: string | null; sortOrder: number; board: Board }) {
  const agg = await prisma().task.aggregate({
    _max: { sortOrder: true },
    where: { assignedToId: t.assignedToId, date: t.date, parentId: t.parentId, board: t.board },
  });
  return Math.max(t.sortOrder, agg._max.sortOrder ?? t.sortOrder) + 1;
}

// ---------- قائمة المهام ----------
tasksRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const me = req.user!;

    // الوضع الصارم (TASKS_REQUIRE_RANGE=true): يرفض الطلب بلا فترة أو بفترة طويلة بدل القص الصامت.
    if (strictRangeEnabled()) {
      const strictRange = requireRange(q);
      const rows = await prisma().task.findMany({
        where: { date: strictRange, ...scopeOf(me, q.assigneeId, q.board) },
        include: taskInclude,
        orderBy: [{ date: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
        take: LIST_HARD_CAP + 1,
      });
      if (rows.length > LIST_HARD_CAP) throw badRequest("عدد المهام في هذه الفترة كبير جداً؛ ضيّق الفترة");
      res.json({ tasks: rows.map(serializeTask) });
      return;
    }

    // السلوك القديم (للتوافق مع واجهات قديمة مخزّنة) إلى أن يُفعَّل الوضع الصارم.
    const range = q.date ? q.date : q.from || q.to ? { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } : undefined;
    const rows = await prisma().task.findMany({
      where: {
        ...(range ? { date: range } : {}),
        ...scopeOf(me, q.assigneeId, q.board),
      },
      include: taskInclude,
      orderBy: [{ date: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
      take: LIST_HARD_CAP,
    });
    res.json({ tasks: rows.map(serializeTask) });
  })
);

// ⚠️ المسارات الثابتة التالية يجب أن تبقى قبل GET /:id وإلا يبتلعها ويرجع 404.

// ---------- ألوان أيام التقويم (أحمر/أخضر) بلا جلب المهام ----------
// القاعدة مطابقة لـ isTaskTreeCompleted في الواجهة: الأوردر مكتمل إن كانت كل فرعياته مكتملة (متداخلاً)،
// وإلا status === COMPLETED. اليوم pending إن وُجد فيه أوردر غير مكتمل، وإلا completed.
tasksRouter.get(
  "/day-states",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const range = requireRange({ from: q.from, to: q.to });
    const me = req.user!;
    const db = prisma();
    const select = { id: true, parentId: true, status: true, date: true } as const;

    const rows = await db.task.findMany({ where: { date: range, ...scopeOf(me, q.assigneeId, q.board) }, select });
    const byId = new Map(rows.map((r) => [r.id, r]));

    // الفرعية قد تقع في تاريخ مختلف عن أمّها (إنشاء المهمة لا يفرض تطابق التاريخ) — نجلبها بالتتبّع
    let frontier = rows.map((r) => r.id);
    while (frontier.length > 0) {
      const kids = (await db.task.findMany({ where: { parentId: { in: frontier } }, select })).filter((k) => !byId.has(k.id));
      kids.forEach((k) => byId.set(k.id, k));
      frontier = kids.map((k) => k.id);
    }

    const children = new Map<string, (typeof rows)[number][]>();
    for (const t of byId.values()) {
      if (!t.parentId) continue;
      const list = children.get(t.parentId);
      if (list) list.push(t);
      else children.set(t.parentId, [t]);
    }
    const done = (t: (typeof rows)[number]): boolean => {
      const kids = children.get(t.id);
      return kids && kids.length > 0 ? kids.every(done) : t.status === "COMPLETED";
    };

    const states: Record<string, "pending" | "completed"> = {};
    for (const t of rows) {
      if (t.parentId) continue;
      if (!done(t)) states[t.date] = "pending";
      else if (!states[t.date]) states[t.date] = "completed";
    }
    res.json({ states });
  })
);

// ---------- الأشهر المتاحة (لصفحة الفريق) ----------
tasksRouter.get(
  "/months",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const groups = await prisma().task.groupBy({ by: ["date"], where: scopeOf(req.user!, undefined, q.board), orderBy: { date: "asc" } });
    res.json({ months: [...new Set(groups.map((g) => g.date.slice(0, 7)))] });
  })
);

// ---------- وقت العمل اليومي لكل موظف (إحصائيات طويلة الأمد) ----------
// يرجع صفوفاً صغيرة { date, assigneeId, durationMs } بدل المهام. اليوم = Task.date، والموظف = assignedToId.
tasksRouter.get(
  "/stats/time",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const range = requireRange({ from: q.from, to: q.to }, MAX_STATS_DAYS);
    const tasks = await prisma().task.findMany({
      where: { date: range, ...scopeOf(req.user!, q.assigneeId, q.board) },
      select: {
        date: true,
        assignedToId: true,
        status: true,
        timeLogs: { select: { startTime: true, stopTime: true }, orderBy: { startTime: "asc" } },
      },
    });
    res.json({ rows: computeDailyTime(tasks) });
  })
);

// ---------- إشعارات أحداث المهمة (أفضل جهد) ----------
type TaskRef = { id: string; title: string; parentId: string | null; assignedToId: string; createdById: string };

const linkOf = (t: TaskRef) => ({ taskId: t.parentId ?? t.id, subtaskId: t.parentId ? t.id : null });

async function notifyCompleted(actor: User, t: TaskRef) {
  await notify({
    recipients: [t.assignedToId, t.createdById],
    actor,
    type: t.parentId ? "SUBTASK_COMPLETED" : "TASK_COMPLETED",
    title: t.parentId ? "اكتملت مهمة فرعية" : "اكتملت مهمة",
    message: `أنهى ${actor.name} «${t.title}»`,
    ...linkOf(t),
  });
}

async function notifyReopened(actor: User, t: TaskRef) {
  await notify({
    recipients: [t.assignedToId, t.createdById],
    actor,
    type: "TASK_REOPENED",
    title: "إعادة فتح مهمة",
    message: `أعاد ${actor.name} فتح «${t.title}»`,
    ...linkOf(t),
  });
}

async function notifyStatus(actor: User, t: TaskRef, verb: string) {
  await notify({
    recipients: [t.createdById],
    actor,
    type: "TASK_STATUS_CHANGED",
    title: "تغيّرت حالة مهمة",
    message: `${verb} «${t.title}»: ${actor.name}`,
    ...linkOf(t),
  });
}

// ---------- المؤقت التنازلي: ربطه بحالة المهمة ----------
// القاعدة: المؤقت يعدّ فقط والمهمة تعمل. تشغيل المهمة يُشغّل مؤقتها المعلّق/الموقوف، وإيقافها يوقفه،
// وإنهاؤها يحذفه. هذه الدوال تُستدعى بعد نجاح العملية الأصلية ولا تُفشلها.
async function pauseTimerIfRunning(taskId: string) {
  try {
    const db = prisma();
    const t = await db.taskTimer.findUnique({ where: { taskId } });
    if (!t || t.status !== "RUNNING") return;
    const rem = remainingAt(t, Date.now());
    await db.taskTimer.updateMany({
      where: { id: t.id, status: "RUNNING" },
      data: { status: rem <= 0 ? "EXPIRED" : "PAUSED", remainingMs: rem, runningSince: null },
    });
  } catch (e) {
    console.error("pauseTimerIfRunning failed", e instanceof Error ? e.message : e);
  }
}

async function resumeTimerIfIdle(taskId: string) {
  try {
    const db = prisma();
    const t = await db.taskTimer.findUnique({ where: { taskId } });
    if (!t || (t.status !== "PENDING" && t.status !== "PAUSED") || t.remainingMs <= 0) return;
    await db.taskTimer.updateMany({ where: { id: t.id, status: t.status }, data: { status: "RUNNING", runningSince: new Date() } });
  } catch (e) {
    console.error("resumeTimerIfIdle failed", e instanceof Error ? e.message : e);
  }
}

async function dropTimer(taskId: string) {
  try {
    await prisma().taskTimer.deleteMany({ where: { taskId } });
  } catch (e) {
    console.error("dropTimer failed", e instanceof Error ? e.message : e);
  }
}

// ---------- إنشاء ----------
tasksRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const body = createTaskSchema.parse(req.body);
    const me = req.user!;
    const db = prisma();

    let board: Board = body.board ?? "DESIGN";
    let assigneeId: string;
    if (isStaff(me)) {
      assigneeId = body.assigneeId ?? me.id;
    } else {
      if (body.assigneeId && body.assigneeId !== me.id) throw forbidden("لا يمكنك تعيين مهام لغيرك");
      assigneeId = me.id;
    }

    if (body.parentId) {
      const parent = await db.task.findUnique({ where: { id: body.parentId } });
      if (!parent) throw badRequest("المهمة الأم غير موجودة");
      if (!isStaff(me) && parent.assignedToId !== me.id) throw forbidden("هذه المهمة ليست لك");
      if (body.assigneeId && body.assigneeId !== parent.assignedToId) {
        throw badRequest("المهمة الفرعية تتبع مسؤول المهمة الأم");
      }
      assigneeId = parent.assignedToId;
      board = parent.board; // الفرعية تتبع لوحة أمّها
    }

    const assignee = await db.user.findUnique({ where: { id: assigneeId } });
    if (!assignee || !assignee.isActive) throw badRequest("المسؤول غير موجود أو غير مفعّل");

    await assertAttachmentsAllowed(me.id, "tasks", body.attachments ?? [], []);

    const target = body.target;
    const current = Math.min(body.current, target);
    const done = target > 0 && current >= target;
    const top = await db.task.aggregate({
      _min: { sortOrder: true },
      where: { assignedToId: assigneeId, date: body.date, parentId: body.parentId ?? null, board },
    });

    const created = await db.task.create({
      data: {
        title: body.title,
        description: body.description || null,
        attachments: body.attachments ?? [],
        target,
        current,
        priority: body.priority,
        status: done ? "COMPLETED" : "NOT_STARTED",
        endTime: done ? new Date() : null,
        date: body.date,
        board,
        sortOrder: Math.min(0, top._min.sortOrder ?? 0) - 1,
        createdById: me.id,
        assignedToId: assigneeId,
        parentId: body.parentId ?? null,
      },
    });
    if (body.plannedMinutes && !done) {
      const ms = body.plannedMinutes * MS_PER_MINUTE;
      await db.taskTimer.create({ data: { taskId: created.id, plannedMs: ms, remainingMs: ms, createdById: me.id } });
    }
    if (created.parentId) {
      const parent = await db.task.findUnique({ where: { id: created.parentId }, select: { id: true, title: true, createdById: true } });
      await notify({
        recipients: [assigneeId, parent?.createdById],
        actor: me,
        type: "SUBTASK_ADDED",
        title: "مهمة فرعية جديدة",
        message: `أضاف ${me.name} مهمة فرعية «${created.title}» إلى «${parent?.title ?? ""}»`,
        taskId: created.parentId,
        subtaskId: created.id,
      });
    } else {
      await notify({
        recipients: [assigneeId],
        actor: me,
        type: "TASK_ASSIGNED",
        title: "مهمة جديدة",
        message: `أسند إليك ${me.name} المهمة «${created.title}»`,
        taskId: created.id,
      });
    }
    const fresh = await loadTask(created.id);
    res.status(201).json({ task: serializeTask(fresh!) });
  })
);

// ---------- مسارات إدارية ثابتة (قبل /:id) ----------
tasksRouter.post(
  "/reorder",
  asyncHandler(async (req, res) => {
    const { orderedIds } = reorderSchema.parse(req.body);
    const me = req.user!;
    const db = prisma();
    // المصمم يعيد ترتيب مهامه فقط (الفلتر بالمسؤول يتجاهل مهام غيره)
    await db.$transaction(
      orderedIds.map((id, index) =>
        db.task.updateMany({
          where: isStaff(me) ? { id } : { id, assignedToId: me.id },
          data: { sortOrder: index },
        })
      )
    );
    res.json({ ok: true });
  })
);

/**
 * ينقل مهام رئيسية من يوم إلى يوم آخر. الفرعيات المنتهية تبقى في اليوم الأصلي (تحت نسخة هيكلية من الأب)،
 * وغير المنتهية تنتقل مع الأب. إن كانت المهمة المحددة منتهية بالكامل (نقل يدوي) تنتقل كلها كما هي.
 */
async function moveRootsToDate(date: string, target: string, board: Board, onlyRootId?: string): Promise<number> {
  const db = prisma();
  const day = await db.task.findMany({ where: { date, board } });
  const byId = new Map(day.map((t) => [t.id, t]));
  const kids = new Map<string, string[]>();
  for (const t of day) {
    if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t.id]);
  }
  const isDone = (id: string): boolean => {
    const ks = kids.get(id) ?? [];
    return ks.length > 0 ? ks.every(isDone) : byId.get(id)!.status === "COMPLETED";
  };
  const doneKids = (id: string) => (kids.get(id) ?? []).filter(isDone);
  const openKids = (id: string) => (kids.get(id) ?? []).filter((k) => !isDone(k));
  const collect = (id: string): string[] => [id, ...(kids.get(id) ?? []).flatMap(collect)];
  // المهمة المنقولة التي تركت خلفها فرعيات منتهية تحتاج نسخة هيكلية (أب) تبقى في اليوم الحالي لتحتضنها
  const needsStub = (id: string): boolean => doneKids(id).length > 0 || openKids(id).some(needsStub);

  const roots = day
    .filter((t) => !t.parentId && (onlyRootId ? t.id === onlyRootId : !isDone(t.id)))
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const existing = await db.task.findMany({
    where: { date: target, parentId: null, board },
    select: { assignedToId: true, sortOrder: true },
  });
  const lastOrder = new Map<string, number>();
  for (const t of existing) lastOrder.set(t.assignedToId, Math.max(lastOrder.get(t.assignedToId) ?? -1, t.sortOrder));

  await db.$transaction(async (tx) => {
    for (const root of roots) {
      const moveIds: string[] = [];
      if (isDone(root.id)) {
        moveIds.push(...collect(root.id));
      } else {
        const stubOf = new Map<string, string>();
        const walk = async (id: string): Promise<void> => {
          const node = byId.get(id)!;
          if (needsStub(id)) {
            const stub = await tx.task.create({
              data: {
                title: node.title,
                description: node.description,
                target: node.target,
                current: node.target,
                priority: node.priority,
                status: "COMPLETED",
                endTime: new Date(),
                date,
                board,
                sortOrder: node.sortOrder,
                createdById: node.createdById,
                assignedToId: node.assignedToId,
                parentId: node.parentId ? (stubOf.get(node.parentId) ?? null) : null,
              },
            });
            stubOf.set(id, stub.id);
            // الفرعيات المنتهية تبقى اليوم تحت النسخة الهيكلية
            await tx.task.updateMany({ where: { id: { in: doneKids(id) } }, data: { parentId: stub.id } });
          }
          moveIds.push(id);
          for (const kid of openKids(id)) await walk(kid);
        };
        await walk(root.id);
      }

      const order = (lastOrder.get(root.assignedToId) ?? -1) + 1;
      lastOrder.set(root.assignedToId, order);
      await tx.task.updateMany({ where: { id: { in: moveIds } }, data: { date: target } });
      await tx.task.updateMany({ where: { id: root.id }, data: { sortOrder: order } });
    }
  });
  return roots.length;
}

tasksRouter.post(
  "/move-unfinished",
  requireStaff,
  asyncHandler(async (req, res) => {
    const { date, board } = moveUnfinishedSchema.parse(req.body);
    const next = addDaysISO(date, 1);
    const moved = await moveRootsToDate(date, next, board ?? "DESIGN");
    res.json({ moved, toDate: next });
  })
);

// نسخ كامل لأوردر (مع فرعياته وصوره) إلى مسؤول آخر في نفس اليوم؛ النسخة تبدأ من الصفر (غير مبدوءة، بلا وقت أو تعليقات)
tasksRouter.post(
  "/:id/copy",
  requireStaff,
  asyncHandler(async (req, res) => {
    const { assigneeId } = copyTaskSchema.parse(req.body);
    const db = prisma();
    const source = await db.task.findUnique({ where: { id: idOf(req.params.id) } });
    if (!source) throw notFound("المهمة غير موجودة");
    if (source.parentId) throw badRequest("يمكن نسخ المهمة الرئيسية فقط");
    const assignee = await db.user.findUnique({ where: { id: assigneeId } });
    if (!assignee || !assignee.isActive) throw badRequest("المسؤول غير موجود أو غير مفعّل");

    const rows = await db.task.findMany({ where: { id: { in: await treeIds(source.id) } } });
    const kids = new Map<string, typeof rows>();
    for (const t of rows) {
      if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t]);
    }
    // الصور تُنسخ كمراجع لنفس ملفات R2 (بلا نسخ فعلي للملف)؛ الحذف لا يمس ملفاً ما زالت مهمة أخرى تستخدمه
    const copiedAttachments = (value: unknown) => (Array.isArray(value) ? value : []) as never;

    const top = await db.task.aggregate({
      _min: { sortOrder: true },
      where: { assignedToId: assigneeId, date: source.date, parentId: null, board: source.board },
    });

    const newRootId = await db.$transaction(async (tx) => {
      const clone = async (node: (typeof rows)[number], parentId: string | null, sortOrder: number): Promise<string> => {
        const created = await tx.task.create({
          data: {
            title: node.title,
            description: node.description,
            attachments: copiedAttachments(node.attachments),
            target: node.target,
            current: 0,
            producedCount: 0,
            priority: node.priority,
            status: "NOT_STARTED",
            date: source.date,
            board: source.board,
            sortOrder,
            createdById: req.user!.id,
            assignedToId: assigneeId,
            parentId,
          },
        });
        for (const kid of (kids.get(node.id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder)) {
          await clone(kid, created.id, kid.sortOrder);
        }
        return created.id;
      };
      return clone(source, null, Math.min(0, top._min.sortOrder ?? 0) - 1);
    });
    const fresh = await loadTask(newRootId);
    res.status(201).json({ task: serializeTask(fresh!) });
  })
);

// نقل مهمة رئيسية (أوردر) إلى يوم يحدده المدير
tasksRouter.post(
  "/:id/move-date",
  requireStaff,
  asyncHandler(async (req, res) => {
    const { date } = moveUnfinishedSchema.parse(req.body);
    const task = await prisma().task.findUnique({ where: { id: idOf(req.params.id) } });
    if (!task) throw notFound("المهمة غير موجودة");
    if (task.parentId) throw badRequest("يمكن نقل المهمة الرئيسية فقط");
    if (task.date === date) throw badRequest("المهمة موجودة في هذا اليوم بالفعل");
    await moveRootsToDate(task.date, date, task.board, task.id);
    await notify({
      recipients: [task.assignedToId],
      actor: req.user!,
      type: "TASK_DATE_CHANGED",
      title: "تغيير موعد المهمة",
      message: `نقل ${req.user!.name} المهمة «${task.title}» من ${task.date} إلى ${date}`,
      taskId: task.id,
    });
    await respondTask(res, task.id);
  })
);

// ---------- قراءة/تعديل/حذف ----------
tasksRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const task = await getTaskFor(req.user!, req.params.id);
    res.json({ task: serializeTask(task) });
  })
);

// تعديل المحتوى: الإدارة أي مهمة؛ غيرهم مهمة أنشأها بنفسه ومسندة إليه فقط
tasksRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const body = updateTaskSchema.parse(req.body);
    const db = prisma();
    const task = await getTaskFor(req.user!, req.params.id); // غير الإدارة: مهمته المسندة إليه فقط
    if (!isStaff(req.user!) && task.createdById !== req.user!.id) throw forbidden("يمكنك تعديل المهام التي أضفتها بنفسك فقط");
    if (body.attachments !== undefined) await assertAttachmentsAllowed(req.user!.id, "tasks", body.attachments, task.attachments);

    const target = body.target ?? task.target;
    const current = Math.min(body.current ?? task.current, target);
    const done = target > 0 && current >= target;
    const becomesDone = done && task.status !== "COMPLETED";
    const leavesDone = !done && task.status === "COMPLETED";
    const now = new Date();

    const ops = [];
    if (becomesDone) {
      ops.push(db.taskTimeLog.updateMany({ where: { taskId: task.id, stopTime: null }, data: { stopTime: now } }));
    }
    ops.push(
      db.task.update({
        where: { id: task.id },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description || null } : {}),
          ...(body.attachments !== undefined ? { attachments: body.attachments } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          target,
          current,
          ...(becomesDone
            ? { status: "COMPLETED" as const, endTime: now, sortOrder: await bottomOrder(task) }
            : leavesDone
              ? { status: "NOT_STARTED" as const, endTime: null }
              : {}),
        },
      })
    );
    await db.$transaction(ops);
    // المرفقات التي أُزيلت من المهمة تُحذف من R2 بعد نجاح الحفظ (أفضل جهد)
    if (body.attachments !== undefined) await deleteUnreferencedObjects(removedKeys(task.attachments, body.attachments));
    if (becomesDone) {
      await dropTimer(task.id);
      await notifyCompleted(req.user!, task);
    }
    if (leavesDone) await notifyReopened(req.user!, task);
    if (body.attachments !== undefined && keysOf(body.attachments).length > keysOf(task.attachments).length) {
      await notify({
        recipients: [task.assignedToId, task.createdById],
        actor: req.user!,
        type: "ATTACHMENT_ADDED",
        title: "مرفق جديد",
        message: `أضاف ${req.user!.name} مرفقاً إلى «${task.title}»`,
        taskId: task.parentId ? task.parentId : task.id,
        subtaskId: task.parentId ? task.id : null,
      });
    }
    await respondTask(res, task.id);
  })
);

// الحذف: الإدارة أي مهمة؛ غيرهم مهمة أنشأها بنفسه ومسندة إليه فقط (وبشرط أن كل ما تحتها أنشأه هو أيضاً)
tasksRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const me = req.user!;
    const task = await getTaskFor(me, req.params.id); // غير الإدارة: مهمته المسندة إليه فقط
    // مرفقات المهمة وكل أحفادها تُجمع قبل الحذف لأن الـ cascade يزيل الصفوف
    const ids = await treeIds(task.id);
    const rows = await prisma().task.findMany({ where: { id: { in: ids } }, select: { attachments: true, createdById: true } });
    if (!isStaff(me) && rows.some((r) => r.createdById !== me.id)) throw forbidden("يمكنك حذف المهام التي أضفتها بنفسك فقط");
    const keys = rows.flatMap((r) => keysOf(r.attachments));
    await prisma().task.delete({ where: { id: task.id } }); // المهام الفرعية والسجلات والتعليقات تُحذف بالـ cascade
    await deleteUnreferencedObjects(keys);
    res.json({ ok: true });
  })
);

// ---------- التقدّم (المصمم لمهمته + الإدارة) ----------
tasksRouter.patch(
  "/:id/progress",
  asyncHandler(async (req, res) => {
    const { current: raw } = progressSchema.parse(req.body);
    const db = prisma();
    const task = await getTaskFor(req.user!, req.params.id);
    const current = Math.min(raw, task.target);
    const done = task.target > 0 && current >= task.target;
    const now = new Date();

    if (done && task.status !== "COMPLETED") {
      await db.$transaction([
        db.taskTimeLog.updateMany({ where: { taskId: task.id, stopTime: null }, data: { stopTime: now } }),
        db.task.update({
          where: { id: task.id },
          data: { current, status: "COMPLETED", endTime: now, sortOrder: await bottomOrder(task) },
        }),
      ]);
    } else if (!done && task.status === "COMPLETED") {
      await db.task.update({ where: { id: task.id }, data: { current, status: "NOT_STARTED", endTime: null } });
    } else {
      await db.task.update({ where: { id: task.id }, data: { current } });
    }
    if (done && task.status !== "COMPLETED") {
      await dropTimer(task.id);
      await notifyCompleted(req.user!, task);
    }
    if (!done && task.status === "COMPLETED") await notifyReopened(req.user!, task);
    await respondTask(res, task.id);
  })
);

// العداد اليدوي لمهام الإنتاج (يعمل أثناء أو بعد إنهاء المهمة دون تغيير حالتها)
tasksRouter.patch(
  "/:id/produced-count",
  asyncHandler(async (req, res) => {
    const { producedCount } = producedCountSchema.parse(req.body);
    const task = await getTaskFor(req.user!, req.params.id);
    if (task.board !== "PRODUCTION") throw badRequest("العداد اليدوي متاح لمهام الإنتاج فقط");
    await prisma().task.update({ where: { id: task.id }, data: { producedCount } });
    await respondTask(res, task.id);
  })
);

// ---------- Start / Stop / End ----------
tasksRouter.post(
  "/:id/start",
  asyncHandler(async (req, res) => {
    const me = req.user!;
    const db = prisma();
    const task = await getTaskFor(me, req.params.id);
    const now = new Date();
    await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; startedAt: Date | null }[]>`
        SELECT "status"::text AS "status", "startedAt" FROM "Task" WHERE "id" = ${task.id} FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) throw notFound("المهمة غير موجودة");
      if (locked.status === "RUNNING") throw conflict("المهمة تعمل بالفعل");
      if (locked.status === "COMPLETED") throw conflict("المهمة مكتملة");
      await tx.taskTimeLog.create({ data: { taskId: task.id, userId: me.id, startTime: now } });
      await tx.task.update({
        where: { id: task.id },
        data: { status: "RUNNING", startedAt: locked.startedAt ?? now, endTime: null },
      });
    });
    await resumeTimerIfIdle(task.id);
    await notifyStatus(me, task, "بدأ العمل على");
    await respondTask(res, task.id);
  })
);

tasksRouter.post(
  "/:id/stop",
  asyncHandler(async (req, res) => {
    const { note } = stopSchema.parse(req.body ?? {});
    const db = prisma();
    const task = await getTaskFor(req.user!, req.params.id);
    if (task.status !== "RUNNING") throw conflict("المهمة ليست قيد التشغيل");
    const now = new Date();
    await db.$transaction([
      db.taskTimeLog.updateMany({
        where: { taskId: task.id, stopTime: null },
        data: { stopTime: now, stopReason: note || "بدون ملاحظة" },
      }),
      db.task.update({ where: { id: task.id }, data: { status: "PAUSED" } }),
    ]);
    await pauseTimerIfRunning(task.id);
    await notifyStatus(req.user!, task, "أوقف مؤقتاً العمل على");
    await respondTask(res, task.id);
  })
);

tasksRouter.post(
  "/:id/end",
  asyncHandler(async (req, res) => {
    const db = prisma();
    const task = await getTaskFor(req.user!, req.params.id);
    if (task.status === "COMPLETED") throw conflict("المهمة مكتملة بالفعل");
    const now = new Date();
    await db.$transaction([
      db.taskTimeLog.updateMany({ where: { taskId: task.id, stopTime: null }, data: { stopTime: now } }),
      db.task.update({
        where: { id: task.id },
        data: { status: "COMPLETED", current: task.target, endTime: now, sortOrder: await bottomOrder(task) },
      }),
    ]);
    await dropTimer(task.id);
    await notifyCompleted(req.user!, task);
    await respondTask(res, task.id);
  })
);

// إعادة فتح مهمة أُنهيت بالخطأ: تعود غير مكتملة (متوقفة إن كانت قد بدأت) ويمكن استكمالها
tasksRouter.post(
  "/:id/reopen",
  asyncHandler(async (req, res) => {
    const db = prisma();
    const task = await getTaskFor(req.user!, req.params.id);
    if (task.status !== "COMPLETED") throw conflict("المهمة ليست مكتملة");
    await db.task.update({
      where: { id: task.id },
      data: {
        status: task.startedAt ? "PAUSED" : "NOT_STARTED",
        endTime: null,
        // الإنهاء يرفع المنجز إلى الهدف؛ نُنزله خطوة حتى لا تُكمَّل المهمة تلقائياً عند أي تعديل لاحق
        current: Math.min(task.current, Math.max(task.target - 1, 0)),
      },
    });
    await notifyReopened(req.user!, task);
    await respondTask(res, task.id);
  })
);

// ---------- المؤقت التنازلي (مدة مخصصة لكل مهمة) ----------
// تحكّم المسؤول عن المهمة أو الإدارة (نفس قاعدة getTaskFor). المتبقي يُحسب من الخادم ولا يعتمد على ساعة الجهاز.
const MAX_REMAINING_MS = MAX_TIMER_MINUTES * MS_PER_MINUTE;

async function requireOpenTask(user: User, rawId: unknown) {
  const task = await getTaskFor(user, rawId);
  if (task.status === "COMPLETED") throw conflict("المهمة مكتملة");
  return task;
}

// تحديد المدة (أو استبدالها) دون تشغيل؛ يُرفض أثناء العدّ حتى لا يُفقد الوقت المنقضي
tasksRouter.post(
  "/:id/timer",
  asyncHandler(async (req, res) => {
    const { minutes } = timerSetSchema.parse(req.body);
    const task = await requireOpenTask(req.user!, req.params.id);
    const t = task.timer;
    if (t && effectiveStatus(t, Date.now()) === "RUNNING") throw conflict("المؤقت يعمل؛ أوقفه أولاً أو استخدم التمديد");
    const ms = minutes * MS_PER_MINUTE;
    const data = { plannedMs: ms, remainingMs: ms, status: "PENDING" as const, runningSince: null, warned10: false, warned1: false, expiredNotified: false };
    await prisma().taskTimer.upsert({ where: { taskId: task.id }, create: { taskId: task.id, createdById: req.user!.id, ...data }, update: data });
    await respondTask(res, task.id);
  })
);

// بدء العدّ: مؤقت جديد (minutes مطلوبة)، أو معلّق/موقوف (يكمل من المتبقي)، أو منتهٍ (minutes مطلوبة لمدة جديدة).
// يُشغّل المهمة أيضاً إن لم تكن تعمل.
async function startTimer(me: User, rawId: unknown, minutes: number | undefined, mode: "start" | "resume") {
  const db = prisma();
  const task = await requireOpenTask(me, rawId);
  const now = new Date();
  const t = task.timer;
  const eff = t ? effectiveStatus(t, now.getTime()) : null;
  if (eff === "RUNNING") throw conflict("المؤقت يعمل بالفعل");
  if (mode === "resume" && eff !== "PAUSED") throw conflict("لا يوجد مؤقت موقوف لاستكماله");

  if (!t) {
    if (!minutes) throw badRequest("حدّد مدة المؤقت بالدقائق");
    const ms = minutes * MS_PER_MINUTE;
    await db.taskTimer.create({ data: { taskId: task.id, plannedMs: ms, remainingMs: ms, status: "RUNNING", runningSince: now, createdById: me.id } });
  } else if (eff === "EXPIRED") {
    if (!minutes) throw conflict("انتهى المؤقت؛ حدّد مدة جديدة أو مدّده");
    const ms = minutes * MS_PER_MINUTE;
    await db.taskTimer.update({
      where: { id: t.id },
      data: { plannedMs: ms, remainingMs: ms, status: "RUNNING", runningSince: now, warned10: false, warned1: false, expiredNotified: false },
    });
  } else {
    if (eff === "PAUSED" && minutes) throw badRequest("المؤقت موقوف؛ استخدم التمديد لإضافة وقت");
    const data: { status: "RUNNING"; runningSince: Date; plannedMs?: number; remainingMs?: number } = { status: "RUNNING", runningSince: now };
    if (minutes) {
      data.plannedMs = minutes * MS_PER_MINUTE;
      data.remainingMs = minutes * MS_PER_MINUTE;
    }
    // شرط الحالة يمنع سباق ضغطتين متزامنتين
    const r = await db.taskTimer.updateMany({ where: { id: t.id, status: t.status }, data });
    if (r.count === 0) throw conflict("تغيّر المؤقت للتو، أعد المحاولة");
  }

  if (task.status !== "RUNNING") {
    await db.$transaction([
      db.taskTimeLog.create({ data: { taskId: task.id, userId: me.id, startTime: now } }),
      db.task.update({ where: { id: task.id }, data: { status: "RUNNING", startedAt: task.startedAt ?? now, endTime: null } }),
    ]);
    await notifyStatus(me, task, "بدأ العمل على");
  }
  return task.id;
}

tasksRouter.post(
  "/:id/timer/start",
  asyncHandler(async (req, res) => {
    const { minutes } = timerStartSchema.parse(req.body ?? {});
    await respondTask(res, await startTimer(req.user!, req.params.id, minutes, "start"));
  })
);

tasksRouter.post(
  "/:id/timer/resume",
  asyncHandler(async (req, res) => {
    await respondTask(res, await startTimer(req.user!, req.params.id, undefined, "resume"));
  })
);

// إيقاف مؤقت للعدّ: يحفظ المتبقي ويوقف المهمة أيضاً (يُغلق سجل وقت العمل)
tasksRouter.post(
  "/:id/timer/pause",
  asyncHandler(async (req, res) => {
    const me = req.user!;
    const db = prisma();
    const task = await requireOpenTask(me, req.params.id);
    const t = task.timer;
    const now = new Date();
    if (!t) throw conflict("لا يوجد مؤقت لهذه المهمة");
    if (effectiveStatus(t, now.getTime()) !== "RUNNING") throw conflict("المؤقت ليس قيد العمل");
    const r = await db.taskTimer.updateMany({
      where: { id: t.id, status: "RUNNING" },
      data: { status: "PAUSED", remainingMs: remainingAt(t, now.getTime()), runningSince: null },
    });
    if (r.count === 0) throw conflict("تغيّر المؤقت للتو، أعد المحاولة");
    if (task.status === "RUNNING") {
      await db.$transaction([
        db.taskTimeLog.updateMany({ where: { taskId: task.id, stopTime: null }, data: { stopTime: now, stopReason: "إيقاف المؤقت" } }),
        db.task.update({ where: { id: task.id }, data: { status: "PAUSED" } }),
      ]);
      await notifyStatus(me, task, "أوقف مؤقتاً العمل على");
    }
    await respondTask(res, task.id);
  })
);

// تمديد: يضيف دقائق إلى المتبقي (حتى بعد الانتهاء) ويعيد تفعيل تنبيهات الاقتراب
tasksRouter.post(
  "/:id/timer/extend",
  asyncHandler(async (req, res) => {
    const { minutes } = timerExtendSchema.parse(req.body);
    const db = prisma();
    const task = await requireOpenTask(req.user!, req.params.id);
    const t = task.timer;
    const now = new Date();
    if (!t) throw conflict("لا يوجد مؤقت لهذه المهمة");
    const remaining = remainingAt(t, now.getTime()) + minutes * MS_PER_MINUTE;
    if (remaining > MAX_REMAINING_MS) throw badRequest(`المتبقي لا يمكن أن يتجاوز ${MAX_TIMER_MINUTES} دقيقة`);
    const keepPending = t.status === "PENDING";
    const counting = !keepPending && task.status === "RUNNING";
    const status = keepPending ? "PENDING" : counting ? "RUNNING" : "PAUSED";
    await db.taskTimer.update({
      where: { id: t.id },
      data: {
        status,
        remainingMs: remaining,
        plannedMs: t.plannedMs + minutes * MS_PER_MINUTE,
        runningSince: status === "RUNNING" ? now : null,
        warned10: remaining > 10 * MS_PER_MINUTE ? false : t.warned10,
        warned1: remaining > MS_PER_MINUTE ? false : t.warned1,
        expiredNotified: false,
      },
    });
    await respondTask(res, task.id);
  })
);

// إلغاء المؤقت: يحذفه دون المساس بحالة المهمة ووقت عملها
tasksRouter.post(
  "/:id/timer/stop",
  asyncHandler(async (req, res) => {
    const task = await getTaskFor(req.user!, req.params.id);
    await prisma().taskTimer.deleteMany({ where: { taskId: task.id } });
    await respondTask(res, task.id);
  })
);

// ---------- التعليقات ----------
tasksRouter.post(
  "/:id/comments",
  asyncHandler(async (req, res) => {
    const { text } = commentSchema.parse(req.body);
    const task = await getTaskFor(req.user!, req.params.id);
    await prisma().taskComment.create({ data: { taskId: task.id, userId: req.user!.id, text } });
    const me = req.user!;
    const preview = text.length > 120 ? `${text.slice(0, 120)}…` : text;
    const mentioned = await mentionedUserIds(text);
    const link = { taskId: task.parentId ?? task.id, subtaskId: task.parentId ? task.id : null };
    await notify({ recipients: mentioned, actor: me, type: "MENTION", title: "تمت الإشارة إليك", message: `ذكرك ${me.name} في تعليق على «${task.title}»: ${preview}`, ...link });
    await notify({
      recipients: [task.assignedToId, task.createdById].filter((id) => !mentioned.includes(id)),
      actor: me,
      type: "COMMENT_ADDED",
      title: "تعليق جديد",
      message: `علّق ${me.name} على «${task.title}»: ${preview}`,
      ...link,
    });
    await respondTask(res, task.id);
  })
);

tasksRouter.delete(
  "/:id/comments/:commentId",
  asyncHandler(async (req, res) => {
    const me = req.user!;
    const db = prisma();
    const task = await getTaskFor(me, req.params.id);
    const comment = await db.taskComment.findUnique({ where: { id: idOf(req.params.commentId) } });
    if (!comment || comment.taskId !== task.id) throw notFound("التعليق غير موجود");
    if (!isStaff(me) && comment.userId !== me.id) throw forbidden("لا يمكنك حذف تعليق غيرك");
    await db.taskComment.delete({ where: { id: comment.id } });
    await respondTask(res, task.id);
  })
);

// ---------- نقل مهمة (وأحفادها) إلى مسؤول آخر ----------
tasksRouter.post(
  "/:id/move",
  requireStaff,
  asyncHandler(async (req, res) => {
    const body = moveSchema.parse(req.body);
    const db = prisma();
    const moving = await db.task.findUnique({ where: { id: idOf(req.params.id) } });
    if (!moving) throw notFound("المهمة غير موجودة");
    const assignee = await db.user.findUnique({ where: { id: body.assigneeId } });
    if (!assignee || !assignee.isActive) throw badRequest("المسؤول غير موجود أو غير مفعّل");

    const ids = await treeIds(moving.id);
    const siblings = await db.task.findMany({
      where: { date: moving.date, assignedToId: assignee.id, parentId: moving.parentId, board: moving.board, id: { notIn: ids } },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    });
    const order = siblings.map((s) => s.id);
    const at = body.beforeTaskId ? order.indexOf(body.beforeTaskId) : -1;
    if (at >= 0) order.splice(at, 0, moving.id);
    else order.push(moving.id);

    await db.$transaction([
      db.task.updateMany({ where: { id: { in: ids.filter((i) => i !== moving.id) } }, data: { assignedToId: assignee.id } }),
      ...order.map((id, index) =>
        db.task.updateMany({
          where: { id },
          data: id === moving.id ? { sortOrder: index, assignedToId: assignee.id } : { sortOrder: index },
        })
      ),
    ]);
    if (assignee.id !== moving.assignedToId) {
      await notify({
        recipients: [assignee.id],
        actor: req.user!,
        type: "TASK_REASSIGNED",
        title: "مهمة نُقلت إليك",
        message: `نقل ${req.user!.name} المهمة «${moving.title}» إليك`,
        taskId: moving.parentId ?? moving.id,
        subtaskId: moving.parentId ? moving.id : null,
      });
      await notify({
        recipients: [moving.assignedToId],
        actor: req.user!,
        type: "TASK_REASSIGNED",
        title: "تغيير مسؤول المهمة",
        message: `لم تعد مسؤولاً عن «${moving.title}» (نقلها ${req.user!.name} إلى ${assignee.name})`,
        taskId: moving.parentId ?? moving.id,
        subtaskId: moving.parentId ? moving.id : null,
      });
    }
    await respondTask(res, moving.id);
  })
);
