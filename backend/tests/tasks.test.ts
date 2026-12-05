import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.ts";
import { api, login, makeUser, resetDb } from "./helpers.ts";

let admin: string, manager: string, d1: string, d2: string;
let d1Id: string, d2Id: string, managerId: string;
const DAY = "2026-03-10";

beforeAll(async () => {
  await resetDb();
  d1Id = (await makeUser("des1")).id;
  d2Id = (await makeUser("des2")).id;
  admin = await login("lol");
  manager = await login("amr");
  d1 = await login("des1");
  d2 = await login("des2");
  managerId = (await prisma().user.findUnique({ where: { username: "amr" } }))!.id;
});

const mk = async (token: string, o: Record<string, unknown> = {}) => {
  const res = await api(token).post("/api/tasks").send({ title: "مهمة", date: DAY, ...o });
  expect(res.status).toBe(201);
  return res.body.task as { id: string; [k: string]: any };
};

describe("tasks: الوصول والإنشاء", () => {
  it("بدون توكن ← 401", async () => {
    expect((await api().get("/api/tasks")).status).toBe(401);
  });
  it("المصمم ينشئ مهمته: createdBy = assignedTo = هو", async () => {
    const t = await mk(d1);
    expect(t).toMatchObject({ assigneeId: d1Id, createdById: d1Id, status: "not_started", priority: "medium", target: 1, current: 0 });
  });
  it("المصمم لا يعيّن لغيره ← 403", async () => {
    const res = await api(d1).post("/api/tasks").send({ title: "x", date: DAY, assigneeId: d2Id });
    expect(res.status).toBe(403);
  });
  it("MANAGER يعيّن مهمة لمصمم: createdBy = المدير، assignedTo = المصمم", async () => {
    const t = await mk(manager, { assigneeId: d1Id, priority: "high" });
    expect(t).toMatchObject({ assigneeId: d1Id, createdById: managerId, priority: "high" });
  });
  it("تحقق: تاريخ خاطئ/عنوان فارغ ← 400", async () => {
    expect((await api(d1).post("/api/tasks").send({ title: "x", date: "10-03-2026" })).status).toBe(400);
    expect((await api(d1).post("/api/tasks").send({ title: "  ", date: DAY })).status).toBe(400);
  });
  it("مسؤول غير موجود ← 400", async () => {
    expect((await api(manager).post("/api/tasks").send({ title: "x", date: DAY, assigneeId: "nope" })).status).toBe(400);
  });
});

describe("tasks: العزل بين المصممين", () => {
  it("المصمم يرى مهامه فقط ولو مرّر assigneeId لغيره", async () => {
    await mk(d2, { title: "مهمة d2" });
    const res = await api(d1).get(`/api/tasks?date=${DAY}&assigneeId=${d2Id}`);
    expect(res.status).toBe(200);
    expect(res.body.tasks.length).toBeGreaterThan(0);
    expect(res.body.tasks.every((t: any) => t.assigneeId === d1Id)).toBe(true);
  });
  it("المصمم لا يقرأ/يبدأ/يعلّق على مهمة غيره ← 403", async () => {
    const t = await mk(d2, { title: "خاصة" });
    expect((await api(d1).get(`/api/tasks/${t.id}`)).status).toBe(403);
    expect((await api(d1).post(`/api/tasks/${t.id}/start`)).status).toBe(403);
    expect((await api(d1).post(`/api/tasks/${t.id}/comments`).send({ text: "hi" })).status).toBe(403);
  });
  it("الإدارة تفلتر بالمسؤول", async () => {
    const res = await api(manager).get(`/api/tasks?date=${DAY}&assigneeId=${d2Id}`);
    expect(res.body.tasks.every((t: any) => t.assigneeId === d2Id)).toBe(true);
  });
});

describe("tasks: المصمم يعدّل ويحذف ما أضافه بنفسه فقط", () => {
  it("المدير يعدّل أي مهمة ويحذفها", async () => {
    const t = await mk(d1);
    const ok = await api(manager).patch(`/api/tasks/${t.id}`).send({ title: "عنوان جديد" });
    expect(ok.status).toBe(200);
    expect(ok.body.task.title).toBe("عنوان جديد");
    expect((await api(manager).delete(`/api/tasks/${t.id}`)).status).toBe(200);
    expect((await api(manager).get(`/api/tasks/${t.id}`)).status).toBe(404);
  });
  it("المصمم يعدّل مهمته التي أضافها بنفسه ← 200", async () => {
    const t = await mk(d1);
    const ok = await api(d1).patch(`/api/tasks/${t.id}`).send({ title: "عدّلتها", priority: "high" });
    expect(ok.status).toBe(200);
    expect(ok.body.task.title).toBe("عدّلتها");
  });
  it("المصمم لا يعدّل مهمة أضافها المدير له، ولا مهمة غيره ← 403", async () => {
    const byManager = await mk(manager, { assigneeId: d1Id });
    expect((await api(d1).patch(`/api/tasks/${byManager.id}`).send({ title: "x" })).status).toBe(403);
    const other = await mk(d2);
    expect((await api(d1).patch(`/api/tasks/${other.id}`).send({ title: "x" })).status).toBe(403);
  });
  it("المصمم يحذف مهمته التي أضافها بنفسه ← 200", async () => {
    const t = await mk(d1);
    expect((await api(d1).delete(`/api/tasks/${t.id}`)).status).toBe(200);
    expect((await api(manager).get(`/api/tasks/${t.id}`)).status).toBe(404);
  });
  it("المصمم لا يحذف مهمة أضافها المدير له، ولا مهمة غيره ← 403", async () => {
    const byManager = await mk(manager, { assigneeId: d1Id });
    expect((await api(d1).delete(`/api/tasks/${byManager.id}`)).status).toBe(403);
    const other = await mk(d2);
    expect((await api(d1).delete(`/api/tasks/${other.id}`)).status).toBe(403);
  });
  it("مهمة أضافها المصمم وتحتها فرعية أضافها المدير ← لا يحذفها المصمم", async () => {
    const root = await mk(d1);
    await mk(manager, { parentId: root.id });
    expect((await api(d1).delete(`/api/tasks/${root.id}`)).status).toBe(403);
    expect((await api(manager).delete(`/api/tasks/${root.id}`)).status).toBe(200);
  });
});

describe("tasks: Start / Stop / End", () => {
  it("دورة كاملة مع سبب الإيقاف", async () => {
    const t = await mk(d1);
    const s1 = await api(d1).post(`/api/tasks/${t.id}/start`);
    expect(s1.body.task.status).toBe("running");
    expect(s1.body.task.startTime).toBeTypeOf("number");
    expect((await api(d1).post(`/api/tasks/${t.id}/start`)).status).toBe(409);

    const stop = await api(d1).post(`/api/tasks/${t.id}/stop`).send({ note: "استراحة" });
    expect(stop.body.task.status).toBe("paused");
    expect(stop.body.task.stopNotes).toHaveLength(1);
    expect(stop.body.task.stopNotes[0].note).toBe("استراحة");
    expect((await api(d1).post(`/api/tasks/${t.id}/stop`).send({})).status).toBe(409);

    const s2 = await api(d1).post(`/api/tasks/${t.id}/start`);
    expect(s2.body.task.stopNotes[0].resumedAt).toBeTypeOf("number");

    const end = await api(d1).post(`/api/tasks/${t.id}/end`);
    expect(end.body.task).toMatchObject({ status: "completed", current: 1 });
    expect(end.body.task.totalDuration).toBeGreaterThanOrEqual(0);
    expect((await api(d1).post(`/api/tasks/${t.id}/end`)).status).toBe(409);
    expect((await api(d1).post(`/api/tasks/${t.id}/start`)).status).toBe(409);
    const logs = await prisma().taskTimeLog.findMany({ where: { taskId: t.id } });
    expect(logs).toHaveLength(2);
    expect(logs.every((l) => l.stopTime !== null && l.userId === d1Id)).toBe(true);
  });
});

describe("tasks: التقدّم والترتيب", () => {
  it("بلوغ الهدف يُكمل المهمة وينقلها لأسفل، والتراجع يعيدها", async () => {
    const a = await mk(d1, { title: "A", target: 4, date: "2026-04-01" });
    const b = await mk(d1, { title: "B", target: 1, date: "2026-04-01" });
    const mid = await api(d1).patch(`/api/tasks/${a.id}/progress`).send({ current: 2 });
    expect(mid.body.task).toMatchObject({ current: 2, status: "not_started" });
    const done = await api(d1).patch(`/api/tasks/${a.id}/progress`).send({ current: 99 });
    expect(done.body.task).toMatchObject({ current: 4, status: "completed" });
    expect(done.body.task.sortOrder).toBeGreaterThan(b.sortOrder);
    const back = await api(d1).patch(`/api/tasks/${a.id}/progress`).send({ current: 1 });
    expect(back.body.task).toMatchObject({ current: 1, status: "not_started" });
  });
  it("reorder يعيد ترتيب مهام المصمم فقط", async () => {
    const x = await mk(d1, { date: "2026-05-01" });
    const y = await mk(d1, { date: "2026-05-01" });
    const other = await mk(d2, { date: "2026-05-01" });
    const res = await api(d1).post("/api/tasks/reorder").send({ orderedIds: [y.id, x.id, other.id] });
    expect(res.status).toBe(200);
    const rows = await prisma().task.findMany({ where: { id: { in: [x.id, y.id, other.id] } } });
    const order = Object.fromEntries(rows.map((r) => [r.id, r.sortOrder]));
    expect(order[y.id]).toBe(0);
    expect(order[x.id]).toBe(1);
    expect(order[other.id]).not.toBe(2);
  });
});

describe("tasks: التعليقات والمهام الفرعية", () => {
  it("تعليق ثم حذفه (صاحب التعليق)", async () => {
    const t = await mk(d1);
    const c = await api(d1).post(`/api/tasks/${t.id}/comments`).send({ text: "ملاحظة" });
    expect(c.body.task.comments).toHaveLength(1);
    const cid = c.body.task.comments[0].id;
    expect((await api(d1).post(`/api/tasks/${t.id}/comments`).send({ text: "  " })).status).toBe(400);
    const del = await api(d1).delete(`/api/tasks/${t.id}/comments/${cid}`);
    expect(del.body.task.comments).toHaveLength(0);
  });
  it("المهمة الفرعية تتبع مسؤول الأم، وحذف الأم يحذفها (cascade)", async () => {
    const parent = await mk(d1);
    const child = await mk(manager, { parentId: parent.id, title: "فرعية" });
    expect(child).toMatchObject({ parentId: parent.id, assigneeId: d1Id });
    expect((await api(manager).post("/api/tasks").send({ title: "x", date: DAY, parentId: parent.id, assigneeId: d2Id })).status).toBe(400);
    expect((await api(d2).post("/api/tasks").send({ title: "x", date: DAY, parentId: parent.id })).status).toBe(403);
    expect((await api(manager).delete(`/api/tasks/${parent.id}`)).status).toBe(200);
    expect(await prisma().task.findUnique({ where: { id: child.id } })).toBeNull();
  });
});

describe("tasks: نقل بين المسؤولين ونقل غير المنتهي", () => {
  it("move: المدير ينقل مهمة (وفرعياتها) لمسؤول آخر؛ المصمم ← 403", async () => {
    const parent = await mk(d1, { date: "2026-06-01" });
    const child = await mk(d1, { date: "2026-06-01", parentId: parent.id });
    expect((await api(d1).post(`/api/tasks/${parent.id}/move`).send({ assigneeId: d2Id })).status).toBe(403);
    const res = await api(admin).post(`/api/tasks/${parent.id}/move`).send({ assigneeId: d2Id });
    expect(res.status).toBe(200);
    expect(res.body.task.assigneeId).toBe(d2Id);
    expect((await prisma().task.findUnique({ where: { id: child.id } }))!.assignedToId).toBe(d2Id);
  });
  it("move-unfinished: تنتقل غير المكتملة لليوم التالي فقط", async () => {
    const day = "2026-07-30";
    const open = await mk(d1, { date: day, title: "مفتوحة" });
    const finished = await mk(d1, { date: day, title: "منتهية" });
    await api(d1).post(`/api/tasks/${finished.id}/end`);
    expect((await api(d1).post("/api/tasks/move-unfinished").send({ date: day })).status).toBe(403);
    const res = await api(manager).post("/api/tasks/move-unfinished").send({ date: day });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ moved: 1, toDate: "2026-07-31" });
    expect((await prisma().task.findUnique({ where: { id: open.id } }))!.date).toBe("2026-07-31");
    expect((await prisma().task.findUnique({ where: { id: finished.id } }))!.date).toBe(day);
  });
  it("move-unfinished: الفرعيات المنتهية تبقى اليوم وغير المنتهية تنتقل مع الأب", async () => {
    const day = "2026-08-10";
    const parent = await mk(d1, { date: day, title: "رئيسية" });
    const doneKid = await mk(d1, { date: day, parentId: parent.id, title: "منتهية" });
    const openKid = await mk(d1, { date: day, parentId: parent.id, title: "مفتوحة" });
    await api(d1).post(`/api/tasks/${doneKid.id}/end`);
    const res = await api(manager).post("/api/tasks/move-unfinished").send({ date: day });
    expect(res.status).toBe(200);
    const db = prisma();
    const movedParent = (await db.task.findUnique({ where: { id: parent.id } }))!;
    expect(movedParent.date).toBe("2026-08-11");
    expect((await db.task.findUnique({ where: { id: openKid.id } }))!.date).toBe("2026-08-11");
    const kept = (await db.task.findUnique({ where: { id: doneKid.id } }))!;
    expect(kept.date).toBe(day);
    const stub = (await db.task.findUnique({ where: { id: kept.parentId! } }))!;
    expect(stub.id).not.toBe(parent.id);
    expect(stub.date).toBe(day);
    expect(stub.title).toBe("رئيسية");
  });
  it("copy: المدير ينسخ أوردر بفرعياته لمسؤول آخر من الصفر؛ المصمم ← 403", async () => {
    const day = "2026-09-02";
    const att = [{ id: "a1", name: "x.png", dataUrl: "data:image/png;base64,AAAA" }];
    const parent = await mk(d1, { date: day, title: "أوردر للنسخ", attachments: att });
    const kid = await mk(d1, { date: day, parentId: parent.id, title: "فرعية" });
    await api(d1).post(`/api/tasks/${kid.id}/end`);
    expect((await api(d1).post(`/api/tasks/${parent.id}/copy`).send({ assigneeId: d2Id })).status).toBe(403);
    expect((await api(manager).post(`/api/tasks/${kid.id}/copy`).send({ assigneeId: d2Id })).status).toBe(400);
    const res = await api(manager).post(`/api/tasks/${parent.id}/copy`).send({ assigneeId: d2Id });
    expect(res.status).toBe(201);
    const copy = (await prisma().task.findUnique({ where: { id: res.body.task.id } }))!;
    expect(copy.assignedToId).toBe(d2Id);
    expect(copy.status).toBe("NOT_STARTED");
    expect(copy.attachments).toEqual(att);
    const copiedKids = await prisma().task.findMany({ where: { parentId: copy.id } });
    expect(copiedKids).toHaveLength(1);
    expect(copiedKids[0].status).toBe("NOT_STARTED");
    expect((await prisma().task.findUnique({ where: { id: parent.id } }))!.assignedToId).toBe(d1Id);
  });
  it("move-date: المدير ينقل أوردر ليوم يحدده؛ المصمم ← 403", async () => {
    const day = "2026-09-01";
    const parent = await mk(d1, { date: day, title: "أوردر" });
    const kid = await mk(d1, { date: day, parentId: parent.id, title: "فرعية" });
    expect((await api(d1).post(`/api/tasks/${parent.id}/move-date`).send({ date: "2026-09-20" })).status).toBe(403);
    expect((await api(manager).post(`/api/tasks/${kid.id}/move-date`).send({ date: "2026-09-20" })).status).toBe(400);
    const res = await api(manager).post(`/api/tasks/${parent.id}/move-date`).send({ date: "2026-09-20" });
    expect(res.status).toBe(200);
    expect(res.body.task.date).toBe("2026-09-20");
    expect((await prisma().task.findUnique({ where: { id: kid.id } }))!.date).toBe("2026-09-20");
  });
});

describe("tasks: لوحة الإنتاج (board)", () => {
  const PDAY = "2026-10-05";
  it("المهمة الجديدة تُنشأ في لوحة التصميم افتراضياً، وبـ board=production في الإنتاج، والقوائم معزولة", async () => {
    const design = await mk(manager, { assigneeId: d1Id, date: PDAY, title: "تصميم" });
    const prod = await mk(manager, { assigneeId: d1Id, date: PDAY, title: "إنتاج", board: "production" });
    expect(design.board).toBe("design");
    expect(prod.board).toBe("production");
    const dList = await api(manager).get("/api/tasks").query({ date: PDAY });
    const pList = await api(manager).get("/api/tasks").query({ date: PDAY, board: "production" });
    expect(dList.body.tasks.map((t: any) => t.id)).toContain(design.id);
    expect(dList.body.tasks.map((t: any) => t.id)).not.toContain(prod.id);
    expect(pList.body.tasks.map((t: any) => t.id)).toEqual([prod.id]);
  });
  it("المهمة الفرعية ترث لوحة أمّها، ونقل غير المنتهي لا يخلط اللوحتين", async () => {
    const root = await mk(manager, { assigneeId: d1Id, date: "2026-10-06", title: "أب إنتاج", board: "production" });
    const kid = await mk(manager, { parentId: root.id, date: "2026-10-06", title: "فرعية" });
    expect(kid.board).toBe("production");
    const other = await mk(manager, { assigneeId: d1Id, date: "2026-10-06", title: "تصميم نفس اليوم" });
    const res = await api(manager).post("/api/tasks/move-unfinished").send({ date: "2026-10-06", board: "production" });
    expect(res.status).toBe(200);
    expect((await prisma().task.findUnique({ where: { id: root.id } }))!.date).toBe("2026-10-07");
    expect((await prisma().task.findUnique({ where: { id: other.id } }))!.date).toBe("2026-10-06");
  });
  it("المصمم يرى مهام الإنتاج المسندة إليه فقط عند طلب board=production", async () => {
    const res = await api(d1).get("/api/tasks").query({ date: PDAY, board: "production" });
    expect(res.status).toBe(200);
    expect(res.body.tasks.every((t: any) => t.board === "production" && t.assigneeId === d1Id)).toBe(true);
  });

  it("إكمال مهمة عبر PATCH /:id يحذف مؤقتها، والبدء المتزامن لا يفتح سجلي وقت", async () => {
    const t = await mk(d1, { target: 2, plannedMinutes: 30, date: "2026-10-08" });
    const starts = await Promise.all([api(d1).post(`/api/tasks/${t.id}/start`), api(d1).post(`/api/tasks/${t.id}/start`)]);
    expect(starts.filter((r) => r.status === 200)).toHaveLength(1);
    expect(starts.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await prisma().taskTimeLog.count({ where: { taskId: t.id, stopTime: null } })).toBe(1);

    const done = await api(d1).patch(`/api/tasks/${t.id}`).send({ current: 2 });
    expect(done.status).toBe(200);
    expect(done.body.task.status).toBe("completed");
    expect(done.body.task.timer).toBeUndefined();
    expect(await prisma().taskTimer.findUnique({ where: { taskId: t.id } })).toBeNull();
  });
});

describe("tasks: العداد اليدوي لمهام الإنتاج (producedCount)", () => {
  const CDAY = "2026-10-12";

  it("يسجل العدد بعد انتهاء المهمة أو أثناءها دون تغيير حالة المهمة، مع منع غير المسؤول عن المهمة (403) ومنع القيم الخاطئة (400)", async () => {
    const prod = await mk(manager, { assigneeId: d1Id, date: CDAY, title: "تقفيل بوكسات", board: "production" });
    expect(prod.producedCount).toBe(0);

    // إنهاء المهمة أولاً ثم تسجيل العدد اليدوي = 7
    const finished = await api(d1).post(`/api/tasks/${prod.id}/end`);
    expect(finished.status).toBe(200);
    expect(finished.body.task.status).toBe("completed");

    const set7 = await api(d1).patch(`/api/tasks/${prod.id}/produced-count`).send({ producedCount: 7 });
    expect(set7.status).toBe(200);
    expect(set7.body.task.producedCount).toBe(7);
    expect(set7.body.task.status).toBe("completed");

    // الإدارة تعدّل العدد مباشرة
    const set12 = await api(manager).patch(`/api/tasks/${prod.id}/produced-count`).send({ producedCount: 12 });
    expect(set12.status).toBe(200);
    expect(set12.body.task.producedCount).toBe(12);

    // مستخدم آخر ← 403
    expect((await api(d2).patch(`/api/tasks/${prod.id}/produced-count`).send({ producedCount: 5 })).status).toBe(403);

    // قيم غير صالحة ← 400
    expect((await api(d1).patch(`/api/tasks/${prod.id}/produced-count`).send({ producedCount: -1 })).status).toBe(400);
    expect((await api(d1).patch(`/api/tasks/${prod.id}/produced-count`).send({ producedCount: 3.5 })).status).toBe(400);

    // مهام التصميم لا تقبل العداد اليدوي ← 400
    const designTask = await mk(d1, { date: CDAY, title: "تصميم بوستر" });
    expect((await api(d1).patch(`/api/tasks/${designTask.id}/produced-count`).send({ producedCount: 4 })).status).toBe(400);

    // نسخ المهمة يصفر العداد اليدوي للنسخة الجديدة
    const copied = await api(manager).post(`/api/tasks/${prod.id}/copy`).send({ assigneeId: d2Id });
    expect(copied.status).toBe(201);
    expect(copied.body.task.producedCount).toBe(0);
  });

  it("مشرف المبيعات صاحب كرت إنتاج يسجل العدد اليدوي لمهمته ← 200", async () => {
    const sup = await makeUser("prod_cnt_sup", "SALES_SUPERVISOR", { showProductionCard: true });
    const supTok = await login("prod_cnt_sup");
    const prodTask = await mk(manager, { assigneeId: sup.id, date: CDAY, title: "فرز أوردرات", board: "production" });
    expect((await api(supTok).post(`/api/tasks/${prodTask.id}/end`)).status).toBe(200);
    const upd = await api(supTok).patch(`/api/tasks/${prodTask.id}/produced-count`).send({ producedCount: 15 });
    expect(upd.status).toBe(200);
    expect(upd.body.task.producedCount).toBe(15);
  });
});
