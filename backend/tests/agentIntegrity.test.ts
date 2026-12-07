import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.ts";
import { workDateOf } from "../src/utils/attendance.ts";
import { api, GROUP_ACCESSORIES, login, makeUser, resetDb } from "./helpers.ts";

// سلامة الأوردرات (HANDOFF النواقص): مزامنة الإلغاء، قيد البوليصة في قاعدة البيانات، توحيد العدّادات، فلتر المسودات، تجاوز 5000.
let admin: string, ag1: string, ag2: string, acct: string, agSup: string;
let ag1Id: string, ag2Id: string, userId: string;
let box: { id: string };
let watch: { id: string };
const D = "2026-11-10";

const stock = async () => Number((await prisma().inventoryItem.findUniqueOrThrow({ where: { id: watch.id } })).quantity);
const movements = () => prisma().inventoryMovement.count();
const mk = async (token: string, extra: Record<string, unknown> = {}) => {
  const r = await api(token).post("/api/agent/orders").send({ date: D, customerName: "عميلة", customerPhone: "010", lines: [{ productId: box.id, quantity: 1 }], ...extra });
  expect(r.status).toBe(201);
  return r.body.order as { id: string; waybill: string };
};
const exportIds = (_token: string, ids: string[]) => api(agSup).post("/api/agent-supervisor/orders/export").send({ ids, confirm: true });
const soOf = async (agentOrderId: string) => (await prisma().agentOrder.findUniqueOrThrow({ where: { id: agentOrderId } })).salesOrderId!;
const execute = (soId: string) => api(admin).patch(`/api/sales/orders/${soId}`).send({ status: "EXECUTED" });
const sendToAcct = (ids: string[]) => api(agSup).post("/api/agent-supervisor/orders/send-to-accountant").send({ ids, confirm: true });
const acctStatus = (soId: string, status: string) => api(acct).patch(`/api/accounting/orders/${soId}/status`).send({ status });
const cancel = (token: string, id: string, reason = "العميلة ألغت") => api(token).post(`/api/agent/orders/${id}/cancel`).send({ reason, confirm: true });
const exported = async (token = ag1) => {
  const o = await mk(token);
  expect((await exportIds(token, [o.id])).status).toBe(200);
  return { ...o, soId: await soOf(o.id) };
};

beforeAll(async () => {
  await resetDb();
  ag1Id = (await makeUser("agent_one", "SALES_AGENT")).id;
  ag2Id = (await makeUser("agent_two", "SALES_AGENT")).id;
  userId = (await makeUser("acct1", "SALES_ACCOUNTANT")).id;
  await makeUser("ag_sup_int", "SALES_AGENT_SUPERVISOR");
  admin = await login("lol");
  ag1 = await login("agent_one");
  ag2 = await login("agent_two");
  acct = await login("acct1");
  agSup = await login("ag_sup_int");
  await api(admin).put(`/api/sales-agents/${ag1Id}/prefix`).send({ prefix: 500 });
  await api(admin).put(`/api/sales-agents/${ag2Id}/prefix`).send({ prefix: 600 });
  const cat = await api(admin).post("/api/inventory/categories").send({ name: "هدايا", groupId: GROUP_ACCESSORIES });
  const w = await api(admin).post("/api/inventory").send({ unit: "قطعة", categoryId: cat.body.category.id, name: "ساعة", initialQuantity: 100, unitPrice: 100, sellPrice: 180 });
  watch = w.body.item;
  const p = await api(admin).post("/api/sales/products").send({ name: "بوكس", components: [{ itemId: watch.id, quantity: 1 }] });
  box = p.body.product;
});

describe("2.1 مزامنة الإلغاء مع أوردر المبيعات الرئيسي", () => {
  it("الإلغاء قبل التنفيذ: يظهر ملغياً في المبيعات، ويُرفض التعديل والتنفيذ والبنود، وتبقى البوليصة والسجل، ولا حركة مخزون", async () => {
    const o = await exported();
    const beforeStock = await stock();
    const beforeMoves = await movements();
    const c = await cancel(ag1, o.id, "تغيير رأي العميلة");
    expect(c.status).toBe(200);

    const so = await prisma().salesOrder.findUniqueOrThrow({ where: { id: o.soId } });
    expect(so.cancelledAt).not.toBeNull();
    expect(so.cancelReason).toBe("تغيير رأي العميلة");
    expect(so.cancelledById).toBe(ag1Id);
    expect(so.waybill).toBe(o.waybill);

    // ظاهر بوضوح في واجهة المبيعات الرئيسية بيوم التصدير
    const list = await api(admin).get(`/api/sales/orders?date=${workDateOf(new Date())}`);
    const row = (list.body.orders as { id: string; cancelled: boolean; cancelReason: string }[]).find((x) => x.id === o.soId);
    expect(row?.cancelled).toBe(true);
    expect(row?.cancelReason).toBe("تغيير رأي العميلة");

    // لا تنفيذ ولا تعديل ولا بنود عبر API مباشرة
    expect((await execute(o.soId)).status).toBe(409);
    expect((await api(admin).patch(`/api/sales/orders/${o.soId}`).send({ notes: "تعديل" })).status).toBe(409);
    expect((await api(admin).post(`/api/sales/orders/${o.soId}/lines`).send({ productId: box.id, quantity: 1 })).status).toBe(409);
    // غير ADMIN لا يحذف أوردر فتاة بعد التصدير حتى مع الإلغاء (403)
    const mgrTok = await login("amr");
    expect((await api(mgrTok).delete(`/api/sales/orders/${o.soId}`)).status).toBe(403);
    expect((await api(acct).delete(`/api/sales/orders/${o.soId}`)).status).toBe(403);

    // سجل الأحداث: تصدير + إلغاء بهوية الفاعل
    const logs = await prisma().salesOrderStatusLog.findMany({ where: { orderId: o.soId }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.event)).toEqual(["EXPORT", "CANCEL"]);
    expect(logs[1].byId).toBe(ag1Id);
    expect(await stock()).toBe(beforeStock);
    expect(await movements()).toBe(beforeMoves);

    // ADMIN فقط يملك حذف الأوردر الملغي نهائياً مع تنظيف سجل الفتاة
    expect((await api(admin).delete(`/api/sales/orders/${o.soId}`)).status).toBe(200);
    expect(await prisma().salesOrder.findUnique({ where: { id: o.soId } })).toBeNull();
    expect(await prisma().agentOrder.findUnique({ where: { id: o.id } })).toBeNull();
  });

  it("منع إلغاء الفتاة بعد التنفيذ/الشحن/التسليم (409)، والعودة لحالة مسجل غير مسموحة للفتاة", async () => {
    const o = await exported();
    expect((await execute(o.soId)).status).toBe(200);
    expect((await sendToAcct([o.id])).status).toBe(200);
    expect((await cancel(ag1, o.id)).status).toBe(409);
    expect((await acctStatus(o.soId, "SHIPPED")).status).toBe(200);
    expect((await cancel(ag1, o.id)).status).toBe(409);
    expect((await acctStatus(o.soId, "DELIVERED")).status).toBe(200);
    expect((await cancel(ag1, o.id)).status).toBe(409);
    const so = await prisma().salesOrder.findUniqueOrThrow({ where: { id: o.soId } });
    expect(so.status).toBe("DELIVERED");
    expect(so.cancelledAt).toBeNull();
  });

  it("إلغاء مكرر مرفوض، والأوردر الملغي (قبل التنفيذ) لا يدخل الحساب ولا ينقص الإجمالي", async () => {
    const o = await exported();
    const before = (await api(acct).get(`/api/accounting/agents/${ag1Id}`)).body.summary;
    expect((await cancel(ag1, o.id)).status).toBe(200);
    expect((await cancel(ag1, o.id)).status).toBe(409);
    const after = (await api(acct).get(`/api/accounting/agents/${ag1Id}`)).body.summary;
    expect(after.exported).toBe(before.exported - 1);
    expect(after.cancelled).toBe(before.cancelled + 1);
    expect(after.total).toBe(before.total); // نفس الأوردر لا يُعدّ مرتين
  });
});

describe("2.2 البوليصة: قيد قاعدة البيانات هو الضمان", () => {
  it("قاعدة البيانات نفسها ترفض بوليصة مكررة في SalesOrder (حتى باختلاف حالة الأحرف)", async () => {
    const mkRow = (waybill: string) => prisma().salesOrder.create({ data: { date: D, waybill, createdById: userId } });
    await mkRow("ZX-1");
    await expect(mkRow("ZX-1")).rejects.toMatchObject({ code: "P2002" });
    await expect(mkRow("zx-1")).rejects.toMatchObject({ code: "P2002" });
    await mkRow(""); // الفارغ مسموح بلا حد
    await mkRow("");
  });

  it("إنشاءان يدويان متزامنان بنفس الرقم: ينجح واحد فقط والآخر 409", async () => {
    const send = () => api(admin).post("/api/sales/orders").send({ date: D, waybill: "MAN-77", closerName: "س", notes: "", lines: [{ productId: box.id, quantity: 1 }] });
    const rs = await Promise.all([send(), send(), send()]);
    expect(rs.filter((r) => r.status === 201).length).toBe(1);
    expect(rs.filter((r) => r.status === 409).length).toBe(2);
  });

  it("رقم سبق تخصيصه لفتاة (حتى بعد إلغاء المسودة، والحذف ممنوع 403) لا يُستخدم يدوياً", async () => {
    const draft = await mk(ag2);
    expect((await api(ag2).delete(`/api/agent/orders/${draft.id}`)).status).toBe(403);
    expect((await cancel(ag2, draft.id)).status).toBe(200);
    const r = await api(admin).post("/api/sales/orders").send({ date: D, waybill: draft.waybill, closerName: "س", notes: "", lines: [{ productId: box.id, quantity: 1 }] });
    expect(r.status).toBe(409);
    const next = await mk(ag2); // العداد يتقدم ولا يعيد الرقم
    expect(next.waybill).not.toBe(draft.waybill);
  });

  it("إعادة محاولة التصدير بعد انقطاع لا تنشئ نسخة ثانية", async () => {
    const o = await mk(ag1);
    const rs = await Promise.all([exportIds(ag1, [o.id]), exportIds(ag1, [o.id])]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(await prisma().salesOrder.count({ where: { waybill: o.waybill } })).toBe(1);
  });

  it("أوردر يدوي قائم برقم يقع في نطاق الفتاة يُتخطّى عند التوليد ولا يتكرر", async () => {
    const taken = String(600 * 100 + (await prisma().salesAgentProfile.findUniqueOrThrow({ where: { userId: ag2Id } })).nextSeq);
    await prisma().salesOrder.create({ data: { date: D, waybill: taken, createdById: userId } });
    const o = await mk(ag2);
    expect(o.waybill).not.toBe(taken);
  });
});

describe("3.1/3.2 توحيد العدّادات وفلتر المسودات بالتاريخ", () => {
  it("إجمالي الأوردرات يشمل المسودات في كل الشاشات: العام = مجموع حسابات الفتيات", async () => {
    await mk(ag1, { date: "2026-03-01" }); // مسودة
    await mk(ag2, { date: "2026-03-02" });
    const agents = (await api(acct).get("/api/accounting/agents")).body;
    const general = (await api(acct).get("/api/accounting/general")).body.general;
    expect(general.totalOrders).toBe(agents.totals.total);
    expect(general.draftCount).toBe(agents.agents.reduce((a: number, r: { unexported: number }) => a + r.unexported, 0));
    // حساب كل فتاة منفرداً = صفها في الجدول المجمّع = لوحتها
    for (const [id, tok] of [[ag1Id, ag1], [ag2Id, ag2]] as const) {
      const one = (await api(acct).get(`/api/accounting/agents/${id}`)).body.summary;
      const row = agents.agents.find((r: { agentId: string }) => r.agentId === id);
      const dash = (await api(tok).get("/api/agent/dashboard")).body.summary;
      expect(one.total).toBe(row.total);
      expect(dash.total).toBe(row.total);
    }
  });

  it("المسودات فقط: تُعدّ في الإجمالي وفي عداد المسودات", async () => {
    const u = await makeUser("agent_only_drafts", "SALES_AGENT");
    await api(admin).put(`/api/sales-agents/${u.id}/prefix`).send({ prefix: 800 });
    const t = await login("agent_only_drafts");
    await mk(t);
    await mk(t);
    const one = (await api(acct).get(`/api/accounting/agents/${u.id}`)).body.summary;
    expect(one).toMatchObject({ total: 2, unexported: 2, delivered: 0, totalDue: 0 });
  });

  it("فلتر الفترة يطبَّق على المسودات في حساب الفتاة الفردي والعام والمجمّع بالتساوي", async () => {
    const u = await makeUser("agent_dates", "SALES_AGENT");
    await api(admin).put(`/api/sales-agents/${u.id}/prefix`).send({ prefix: 810 });
    const t = await login("agent_dates");
    await mk(t, { date: "2025-01-10" }); // قبل الفترة
    await mk(t, { date: "2025-02-10" }); // داخلها
    await mk(t, { date: "2025-02-11" }); // داخلها
    await mk(t, { date: "2025-03-10" }); // بعدها
    const q = "from=2025-02-01&to=2025-02-28";
    const one = (await api(acct).get(`/api/accounting/agents/${u.id}?${q}`)).body.summary;
    const row = (await api(acct).get(`/api/accounting/agents?${q}`)).body.agents.find((r: { agentId: string }) => r.agentId === u.id);
    expect(one.unexported).toBe(2);
    expect(row.unexported).toBe(2);
    expect(one.total).toBe(row.total);
    const all = (await api(acct).get(`/api/accounting/agents/${u.id}`)).body.summary;
    expect(all.unexported).toBe(4);
    const gAll = (await api(acct).get("/api/accounting/general")).body.general.draftCount;
    const gRange = (await api(acct).get(`/api/accounting/general?${q}`)).body.general.draftCount;
    expect(gAll - gRange).toBeGreaterThanOrEqual(2);
  });
});

describe("3.3 تجاوز 5000 أوردر: لا عيّنة صامتة", () => {
  it("المجاميع والمستحقات تشمل كل السجلات، والقائمة المعروضة محدودة مع عدد كلي دقيق", async () => {
    const before = (await api(acct).get(`/api/accounting/agents/${ag1Id}`)).body.summary;
    const N = 5100;
    const soIds = Array.from({ length: N }, (_, i) => `bulk_so_${i}`);
    await prisma().salesOrder.createMany({
      data: soIds.map((id, i) => ({ id, date: "2024-06-01", waybill: `BULK${i}`, createdById: userId, agentId: ag1Id, source: "AGENT", status: "DELIVERED" as const, stockDeducted: true })),
    });
    await prisma().agentOrder.createMany({
      data: soIds.map((id, i) => ({ agentId: ag1Id, seq: 100000 + i, waybill: `BULKA${i}`, date: "2024-06-01", sellPrice: "0", status: "EXPORTED" as const, salesOrderId: id })),
    });
    const after = await api(acct).get(`/api/accounting/agents/${ag1Id}?from=2024-06-01&to=2024-06-01`);
    expect(after.body.summary.delivered).toBe(N);
    expect(after.body.summary.fixedFee).toBe(N * 7);
    expect(after.body.summary.total).toBe(N);
    expect(after.body.ordersTotal).toBe(N);
    expect(after.body.orders.length).toBeLessThan(N);
    expect(after.body.hasMore).toBe(true);
    const full = (await api(acct).get(`/api/accounting/agents/${ag1Id}`)).body.summary;
    expect(full.delivered).toBe(before.delivered + N);
    const general = (await api(acct).get("/api/accounting/general?from=2024-06-01&to=2024-06-01")).body.general;
    expect(general.deliveredCount).toBe(N);
    expect(general.totalOrders).toBe(N);
    const follow = (await api(acct).get("/api/accounting/orders?from=2024-06-01&to=2024-06-01")).body;
    expect(follow.total).toBe(N);
    expect(follow.hasMore).toBe(true);
  }, 120_000);
});

describe("4 دورة المخزون: قبل/بعد لكل حالة (أوردر فتاة وأوردر قديم)", () => {
  const moves = async (type?: "OUT" | "RETURN") => prisma().inventoryMovement.count({ where: { itemId: watch.id, ...(type ? { type } : {}) } });

  it("أوردر فتاة: لا خصم عند الإدخال/التعديل/التصدير، خصم واحد عند التنفيذ حتى مع إعادة الإرسال، ولا خصم عند الشحن/التسليم، وعلامة المرتجع بلا RETURN", async () => {
    const s0 = await stock();
    const out0 = await moves("OUT");
    const o = await mk(ag1);
    await api(ag1).patch(`/api/agent/orders/${o.id}`).send({ notes: "تعديل" });
    expect(await stock()).toBe(s0);
    expect((await exportIds(ag1, [o.id])).status).toBe(200);
    const soId = await soOf(o.id);
    expect(await stock()).toBe(s0);
    expect(await moves("OUT")).toBe(out0);

    expect((await execute(soId)).status).toBe(200);
    expect((await execute(soId)).status).toBe(200); // إعادة إرسال التنفيذ
    expect(await stock()).toBe(s0 - 1);
    expect(await moves("OUT")).toBe(out0 + 1);
    expect((await sendToAcct([o.id])).status).toBe(200);

    expect((await acctStatus(soId, "SHIPPED")).status).toBe(200);
    expect((await acctStatus(soId, "DELIVERED")).status).toBe(200);
    expect(await stock()).toBe(s0 - 1);
    expect(await moves("OUT")).toBe(out0 + 1);

    const ret0 = await moves("RETURN");
    expect((await api(acct).patch(`/api/accounting/orders/${soId}/return-flag`).send({ flagged: true })).status).toBe(200);
    expect(await moves("RETURN")).toBe(ret0);
    expect(await stock()).toBe(s0 - 1);
  });

  it("المرتجع المخزني الفعلي يبقى من مساره الحالي (الإدارة) ويُنشئ RETURN، والمحاسب لا يستطيعه", async () => {
    const o = await exported();
    expect((await execute(o.soId)).status).toBe(200);
    const s = await stock();
    expect((await api(acct).patch(`/api/sales/orders/${o.soId}`).send({ status: "RETURNED" })).status).toBe(403);
    expect(await stock()).toBe(s);
    const ret0 = await moves("RETURN");
    expect((await api(admin).patch(`/api/sales/orders/${o.soId}`).send({ status: "RETURNED" })).status).toBe(200);
    expect(await moves("RETURN")).toBe(ret0 + 1);
    expect(await stock()).toBe(s + 1);
  });

  it("أوردر قديم (يدوي) يعمل بنفس سلوكه: خصم عند التنفيذ مرة واحدة، والانتقال المباشر إلى الشحن لا يخصم مرتين", async () => {
    const mkOld = async () => (await api(admin).post("/api/sales/orders").send({ date: D, waybill: "", closerName: "س", notes: "", lines: [{ productId: box.id, quantity: 1 }] })).body.order.id as string;
    const s0 = await stock();
    const a = await mkOld();
    expect(await stock()).toBe(s0); // الإدخال لا يخصم
    expect((await execute(a)).status).toBe(200);
    expect((await api(admin).patch(`/api/sales/orders/${a}`).send({ status: "SHIPPED" })).status).toBe(200);
    expect((await api(admin).patch(`/api/sales/orders/${a}`).send({ status: "DELIVERED" })).status).toBe(200);
    expect(await stock()).toBe(s0 - 1);

    // انتقال مباشر REGISTERED → SHIPPED لأوردر قديم: السلوك القديم (خصم واحد عبر stockDeducted) دون تغيير
    const b = await mkOld();
    const before = await stock();
    expect((await api(admin).patch(`/api/sales/orders/${b}`).send({ status: "SHIPPED" })).status).toBe(200);
    expect(await stock()).toBe(before - 1);
    expect((await api(admin).patch(`/api/sales/orders/${b}`).send({ status: "DELIVERED" })).status).toBe(200);
    expect(await stock()).toBe(before - 1);

    // أوردر فتاة: الانتقال المباشر إلى الشحن قبل التنفيذ مرفوض بالكامل (عبر المبيعات والمحاسب)
    const g = await exported();
    const gBefore = await stock();
    expect((await api(admin).patch(`/api/sales/orders/${g.soId}`).send({ status: "SHIPPED" })).status).toBe(409);
    expect((await acctStatus(g.soId, "SHIPPED")).status).toBe(409);
    expect(await stock()).toBe(gBefore);
  });
});

describe("متابعة أوردرات المبيعات: كل أوردر «تم التنفيذ» (يدوي + فتيات)، وقفل بوليصة الفتاة", () => {
  const mkManual = async (waybill: string) => {
    const r = await api(admin).post("/api/sales/orders").send({ date: D, waybill, closerName: "عبدالرحمن", lines: [{ productId: box.id, quantity: 1 }] });
    expect(r.status).toBe(201);
    return r.body.order.id as string;
  };
  const followIds = async (token = acct) => {
    const r = await api(token).get("/api/accounting/orders");
    expect(r.status).toBe(200);
    return r.body.orders as { id: string; source: string; status: string; counted: boolean }[];
  };

  it("الأوردر اليدوي يظهر في المتابعة بعد «تم التنفيذ» فقط، ويشحنه المحاسب دون خصم ثانٍ", async () => {
    const id = await mkManual("MAN-1001");
    expect((await followIds()).some((x) => x.id === id)).toBe(false);
    const s0 = await stock();
    expect((await execute(id)).status).toBe(200);
    expect(await stock()).toBe(s0 - 1);

    const row = (await followIds()).find((x) => x.id === id);
    expect(row?.source).toBe("MANUAL");
    expect(row?.status).toBe("EXECUTED");
    expect(row?.counted).toBe(false); // لا فتاة ← لا يدخل في مستحقاتها

    const returnsBefore = await prisma().inventoryMovement.count({ where: { type: "RETURN" } });
    expect((await acctStatus(id, "SHIPPED")).status).toBe(200);
    expect((await acctStatus(id, "DELIVERED")).status).toBe(200);
    expect((await api(acct).put(`/api/accounting/orders/${id}/shipping`).send({ shippingPrice: 30 })).body.order.shippingPrice).toBe(30);
    expect((await api(acct).patch(`/api/accounting/orders/${id}/return-flag`).send({ flagged: true })).status).toBe(200);
    expect(await stock()).toBe(s0 - 1); // لا خصم ولا إرجاع إضافي
    expect(await prisma().inventoryMovement.count({ where: { type: "RETURN" } })).toBe(returnsBefore);
  });

  it("الأوردر اليدوي لا يدخل في حسابات الفتيات ولا الإجمالي العام", async () => {
    const before = (await api(acct).get("/api/accounting/general")).body.general;
    const id = await mkManual("MAN-1002");
    await execute(id);
    await acctStatus(id, "DELIVERED");
    const after = (await api(acct).get("/api/accounting/general")).body.general;
    expect(after).toEqual(before);
  });

  it("أوردر الفتاة المؤكَّد يذهب لصفحة المبيعات «مسجل» بيوم التصدير، ويظهر في المتابعة بعد التنفيذ، وبوليصته مقفلة", async () => {
    const o = await exported(ag2);
    // في المبيعات الرئيسية بحالة مسجل وبوليصة من تسلسل الفتاة وبتاريخ يوم التصدير
    const list = await api(admin).get(`/api/sales/orders?date=${workDateOf(new Date())}`);
    const row = (list.body.orders as { id: string; status: string; waybill: string; fromAgent: boolean }[]).find((x) => x.id === o.soId);
    expect(row?.status).toBe("REGISTERED");
    expect(row?.fromAgent).toBe(true);
    expect(row?.waybill).toBe(o.waybill);
    expect((await followIds()).some((x) => x.id === o.soId)).toBe(false);

    // لا أحد يدخل/يعدّل البوليصة يدوياً (الإدارة، المشرف) — فرض من الباكند
    expect((await api(admin).patch(`/api/sales/orders/${o.soId}`).send({ waybill: "999999" })).status).toBe(409);
    expect((await api(admin).patch(`/api/sales/orders/${o.soId}`).send({ waybill: "" })).status).toBe(409);
    expect((await prisma().salesOrder.findUniqueOrThrow({ where: { id: o.soId } })).waybill).toBe(o.waybill);
    // إرسال نفس الرقم (بلا تغيير) لا يُرفض، وبقية الحقول قابلة للتعديل
    expect((await api(admin).patch(`/api/sales/orders/${o.soId}`).send({ waybill: o.waybill, notes: "ملاحظة" })).status).toBe(200);

    expect((await execute(o.soId)).status).toBe(200);
    expect((await sendToAcct([o.id])).status).toBe(200);
    const f = (await followIds()).find((x) => x.id === o.soId);
    expect(f?.source).toBe("AGENT");
    expect(f?.counted).toBe(false); // مُنفَّذ فقط ولم يُسلَّم بعد
  });

  it("بوليصة الأوردر اليدوي تبقى قابلة للإدخال والتعديل", async () => {
    const id = await mkManual("MAN-1003");
    const r = await api(admin).patch(`/api/sales/orders/${id}`).send({ waybill: "MAN-1003-B" });
    expect(r.status).toBe(200);
    expect(r.body.order.waybill).toBe("MAN-1003-B");
    expect(r.body.order.fromAgent).toBe(false);
  });
  it("رقم البدء: يُضبط قبل أول أوردر فقط، وتبدأ أول بوليصة منه، ويُرفض خارج النطاق", async () => {
    const u = await makeUser("agent_start_seq", "SALES_AGENT");
    const put = (body: object) => api(admin).put(`/api/sales-agents/${u.id}/prefix`).send(body);
    expect((await put({ prefix: 820, startSeq: 50 })).status).toBe(200);
    expect((await put({ prefix: 820, startSeq: 120 })).status).toBe(200); // قابل للتصحيح قبل أي أوردر
    expect((await put({ prefix: 820, startSeq: 0 })).status).toBe(400);
    const list = (await api(admin).get("/api/sales-agents")).body.agents.find((a: { id: string }) => a.id === u.id);
    expect(list).toMatchObject({ nextSeq: 120, nextWaybill: 820120, hasOrders: false });
    const t = await login("agent_start_seq");
    const o = await mk(t);
    expect(o.waybill).toBe("820120");
    expect((await put({ prefix: 820, startSeq: 200 })).status).toBe(409); // بعد أول أوردر
    expect((await put({ prefix: 830 })).status).toBe(409);
  });

  it("تغيير دور فتاة المبيعات لاحقاً لا يُسقط أوردراتها التاريخية من حسابات الفتيات ولا يكسر التطابق مع العام", async () => {
    const u = await makeUser("agent_promoted", "SALES_AGENT");
    await api(admin).put(`/api/sales-agents/${u.id}/prefix`).send({ prefix: 840 });
    const t = await login("agent_promoted");
    const o = await mk(t);
    await exportIds(t, [o.id]);
    const so = await soOf(o.id);
    await execute(so);
    await sendToAcct([o.id]);
    await acctStatus(so, "DELIVERED");
    // ترقية الفتاة لدور مدير
    expect((await api(admin).patch(`/api/users/${u.id}`).send({ role: "manager" })).status).toBe(200);
    const list = await api(acct).get("/api/accounting/agents");
    const row = list.body.agents.find((a: { agentId: string }) => a.agentId === u.id);
    expect(row).toBeDefined();
    expect(row.delivered).toBe(1);
    const detail = await api(acct).get(`/api/accounting/agents/${u.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.summary.delivered).toBe(1);
    const gen = (await api(acct).get("/api/accounting/general")).body.general;
    expect(list.body.totals.deliveredSales).toBe(gen.deliveredSales);
  });
});
