import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetTestEnv } from "./helpers/setup";
import { handleParentRoutes } from "../server/api/routes/parent.js";
import { handleChildRoutes } from "../server/api/routes/child.js";
import { growthRoute } from "../server/api/growth.js";

let env: any, child: any, day: string, tasks: any[];
const parent = { id: "p", role: "parent", type: "user", displayName: "家长" };
const req = (data?: any, method = data ? "POST" : "GET") =>
  new Request("http://localhost/api/growth", { method, body: JSON.stringify(data) });
const change = async (data: any, actor = child) => {
  try {
    return await growthRoute(
      req({ day, ...data }),
      env,
      actor,
      new URL("http://localhost/api/growth?child=" + child.id),
    );
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
};
const dashboard = async () =>
  (await (await handleChildRoutes("/dashboard/child", "GET", req(), env, child))!.json()).data;
const submit = (data: any) => handleChildRoutes("/task-submissions", "POST", req(data), env, child);
const approve = (id: string) =>
  handleParentRoutes(
    "/task-submissions/" + id + "/review",
    "PATCH",
    req({ approved: true }, "PATCH"),
    env,
    parent,
  );
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-04T08:00:00Z"));
  env = resetTestEnv();
  env.DB.exec("INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P')");
  await handleParentRoutes(
    "/parent/starter",
    "POST",
    req({ username: "c", password: "test-only", displayName: "C", token: "f".repeat(32) }),
    env,
    parent,
  );
  child = { ...env.DB.dump("children")[0], type: "child", role: "child" };
  tasks = env.DB.dump("tasks");
  day = (await dashboard()).growth.day;
});
const adopt = () => change({ action: "adopt", kind: "猫", name: "奶糖" });
it("keeps wallet separate and serializes concurrent purchases and adoption", async () => {
  expect((await adopt()).ok).toBe(true);
  expect((await adopt()).ok).toBe(false);
  const purchase = { action: "buy", item: "星星帽", quantity: 0 };
  const responses = await Promise.all([change(purchase), change(purchase)]);
  expect(responses.filter((r) => r.ok)).toHaveLength(1);
  const d = await dashboard();
  expect(d.growth.coins).toBe(0);
  expect(d.growth.items.星星帽).toBe(1);
  expect(d.balance).toBe(0);
});
it("resumes marks and only awards one close per day", async () => {
  await adopt();
  const { slots } = (await dashboard()).growth;
  expect((await change({ action: "close" })).ok).toBe(false);
  for (const { key } of slots) expect((await change({ action: "mark", key, mark: "未完成" })).ok).toBe(true);
  for (let i = 0; i < 2; i++) expect((await change({ action: "close" })).ok).toBe(true);
  expect((await dashboard()).growth.d.close).toBe(true);
  expect((await dashboard()).growth.coins).toBe(22);
  expect(env.DB.dump("task_submissions")).toHaveLength(0);
});
it("binds approved XP to original pet and counts a task only once", async () => {
  await adopt();
  expect((await submit({ taskId: tasks[0].id, day, expectedUsed: 0 }))!.ok).toBe(true);
  expect((await submit({ taskId: tasks[0].id, day, expectedUsed: 0 }))!.ok).toBe(false);
  expect((await dashboard()).growth.pets[0].xp).toBe(0);
  const { id } = env.DB.dump("task_submissions")[0];
  expect((await approve(id))!.ok).toBe(true);
  expect((await approve(id))!.ok).toBe(false);
  expect((await dashboard()).growth.pets[0].xp).toBeGreaterThanOrEqual(3);
  expect(env.DB.dump("growth_events").filter((e: any) => e.event === "task:" + id)).toHaveLength(1);
});
it("limits child permissions, isolates households and caps daily XP", async () => {
  const settings = (await dashboard()).growth.settings;
  settings.caps = [1, 1, 1];
  expect((await change({ action: "settings", settings })).ok).toBe(false);
  expect((await change({ action: "settings", settings }, { ...parent, id: "other" })).ok).toBe(false);
  expect((await change({ action: "settings", settings }, parent)).ok).toBe(true);
  await adopt();
  await change({ action: "visit" });
  await change({ action: "pat" });
  expect((await dashboard()).growth.pets[0]).toMatchObject({ xp: 1, bond: 1 });
});
it("records yesterday separately while enforcing day and duplicate limits", async () => {
  env.DB.exec("UPDATE tasks SET period='daily', created_at='2020-01-01',limit_count=1");
  const yesterday = (await dashboard()).growth.yesterday;
  const input = { taskId: tasks[0].id, makeupDay: yesterday, detail: "早上做完忘记交" };
  expect((await submit({ ...input, makeupDay: "2000-01-01" }))!.ok).toBe(false);
  expect((await submit(input))!.ok).toBe(true);
  expect((await submit(input))!.ok).toBe(false);
  expect(env.DB.dump("task_submissions")[0].period_key).toBe(yesterday);
  expect((await submit({ taskId: tasks[0].id }))!.ok).toBe(true);
});
afterEach(() => {
  vi.useRealTimers();
});
it("keeps a timely supplement open across midnight, then reviews the original request", async () => {
  env.DB.exec("UPDATE tasks SET period='daily',created_at='2020-01-01'");
  const input = { taskId: tasks[0].id, makeupDay: (await dashboard()).growth.yesterday, detail: "昨天上午" };
  expect((await submit(input))!.ok).toBe(true);
  const id = env.DB.dump("task_submissions")[0].id;
  expect((await change({ action: "ask", id, question: "什么时候完成？" }, parent)).ok).toBe(true);
  expect((await approve(id))!.ok).toBe(false);
  vi.setSystemTime(new Date("2027-01-05T08:00:00Z"));
  day = (await dashboard()).growth.day;
  expect((await change({ action: "answer", id, answer: "早餐后" })).ok).toBe(true);
  expect((await approve(id))!.ok).toBe(true);
  expect(env.DB.dump("task_submissions")).toHaveLength(1);
});
it("requires verification for a plan and lets parents confirm only closed days", async () => {
  await adopt();
  expect((await change({ action: "confirm", date: day, count: 0 }, parent)).ok).toBe(false);
  await change({ action: "plan", topic: "阅读", reason: "忘记做了", todo: "吃完晚饭打开书" });
  const id = (await dashboard()).growth.plans[0].id;
  expect((await change({ action: "attempt", id, done: true })).ok).toBe(false);
  env.DB.exec("INSERT INTO child_leave VALUES ('p','" + child.id + "','2027-01-05')");
  vi.setSystemTime(new Date("2027-01-05T08:00:00Z"));
  day = "2027-01-05";
  expect((await change({ action: "attempt", id, done: true })).ok).toBe(false);
  vi.setSystemTime(new Date("2027-01-06T08:00:00Z"));
  day = "2027-01-06";
  expect((await change({ action: "attempt", id, done: true })).ok).toBe(true);
  expect((await change({ action: "verify", id, ok: true })).ok).toBe(false);
  expect((await change({ action: "verify", id, ok: true }, parent)).ok).toBe(true);
  expect((await dashboard()).growth.pets[0].xp).toBe(5);
});
it("handles the 12 + 8 example with 18 approvals, 2 honest misses, and exactly 66 XP", async () => {
  const category = tasks[0].category_id;
  env.DB.exec("UPDATE tasks SET is_active=0");
  const groups: Record<string, string> = {};
  for (let i = 0; i < 20; i++) {
    const key = "sample" + i;
    env.DB.exec(
      `INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points,limit_count) VALUES ('${key}','p','${category}','${key}','daily','earn',2,1);INSERT INTO task_assignees VALUES ('${key}','${child.id}')`,
    );
    groups[key] = i < 12 ? "早晨" : "晚间";
  }
  const settings = { ...(await dashboard()).growth.settings, groups };
  expect((await change({ action: "settings", settings }, parent)).ok).toBe(true);
  await adopt();
  await change({ action: "visit" });
  const slots = (await dashboard()).growth.slots;
  expect(slots.filter((x: any) => !x.late)).toHaveLength(12);
  for (let i = 0; i < 10; i++) expect((await submit({ taskId: "sample" + i }))!.ok).toBe(true);
  await change({ action: "mark", mark: "稍后做", key: "sample10:0" });
  await change({ action: "mark", mark: "求助", key: "sample11:0" });
  expect((await change({ action: "first" })).ok).toBe(true);
  expect((await change({ action: "close" })).ok).toBe(false);
  for (let i = 10; i < 18; i++) expect((await submit({ taskId: "sample" + i }))!.ok).toBe(true);
  for (let i = 18; i < 20; i++) await change({ action: "mark", mark: "未完成", key: "sample" + i + ":0" });
  expect((await change({ action: "close" })).ok).toBe(true);
  for (const row of env.DB.dump("task_submissions")) expect((await approve(row.id))!.ok).toBe(true);
  const { growth: g, balance } = await dashboard();
  expect(g.slots.filter((x: any) => x.sent === "approved")).toHaveLength(18);
  expect(Object.keys(g.d.marks)).toHaveLength(2);
  expect(g.pets[0]).toMatchObject({ xp: 66, bond: 4 });
  expect(g.coins).toBe(42);
  expect(g.items).toMatchObject({苹果:5,胡萝卜:1});
  expect(balance).toBe(36);
});

const g = async () => (await dashboard()).growth;
const settings = async (patch: any) =>
  expect((await change({ action: "settings", settings: { ...(await g()).settings, ...patch } }, parent)).ok).toBe(
    true,
  );
const reject = (id: string) =>
  handleParentRoutes(
    "/task-submissions/" + id + "/review",
    "PATCH",
    req({ approved: false, note: "请补齐" }, "PATCH"),
    env,
    parent,
  );
const seed = (xp: number, coins = 0, pet = "猫") =>
  env.DB.prepare("INSERT INTO growth_events VALUES(?,?,?,?,?,?,?,?,?,?)")
    .bind("p", child.id, "fixture" + xp, day, pet, xp, coins, 0, "fixture", day)
    .run();
const buy = (item: string, quantity = 0) => change({ action: "buy", item, quantity });
const use = (item: string, quantity = 1) => change({ action: "use", item, quantity });
const tick = (date: string, hour = "08") => {
  day = date;
  vi.setSystemTime(new Date(day + "T" + hour + ":00:00Z"));
};
const report = async () =>
  (await (await growthRoute(req(), env, parent, new URL("http://localhost/api/growth?child=" + child.id))).json())
    .data;

it("A04 A09 B06 R02 retries by token, reopens only the rejected slot and does not double pay", async () => {
  await adopt();
  for (const t of tasks)
    for (let i = 0; i < 2; i++) expect((await submit({ taskId: t.id, token: t.id }))!.ok).toBe(true);
  expect(env.DB.dump("task_submissions")).toHaveLength(tasks.length);
  await change({ action: "close" });
  const record = env.DB.dump("task_submissions")[0];
  await reject(record.id);
  const state = await g();
  expect(state.d.close).toBe(false);
  expect(state.slots.filter((s: any) => s.rejected)).toHaveLength(1);
  expect(state.pets[0].xp).toBe(5);
  await submit({ taskId: record.task_id });
  await approve(env.DB.dump("task_submissions").at(-1).id);
  await change({ action: "close" });
  expect((await g()).pets[0].xp).toBe(8);
});
it("A07 B08 E01 empty and leave days do not pay, late return pays close only", async () => {
  await adopt();
  env.DB.exec("INSERT INTO child_leave VALUES('p','" + child.id + "','" + day + "')");
  expect((await g()).slots).toEqual([]);
  await change({ action: "visit" });
  expect((await change({ action: "close" })).ok).toBe(false);
  tick("2027-01-05", "14");
  for (const s of (await g()).slots) await change({ action: "mark", key: s.key, mark: "未完成" });
  expect((await change({ action: "first" })).ok).toBe(false);
  expect((await change({ action: "close" })).ok).toBe(true);
  tick("2027-02-01");
  expect((await g()).pets[0].xp).toBe(5);
});
it("B05 B07 D05 E05 applies original-day caps to the original pet and retains a single evolution", async () => {
  await adopt();
  seed(400);
  await settings({ caps: [100, 30, 10] });
  await submit({ taskId: tasks[0].id });
  const id = env.DB.dump("task_submissions")[0].id;
  expect((await change({ action: "adopt", kind: "龙", name: "火苗" })).ok).toBe(true);
  tick("2027-01-05");
  await approve(id);
  expect((await g()).pets.map((x: any) => x.xp)).toEqual([400, 0]);
  expect((await g()).events.find((e: any) => e.event === "task:" + id)).toMatchObject({
    day: "2027-01-04",
    xp: 0,
    coins: 1,
    pet: "猫",
  });
  await change({ action: "visit" });
  expect((await g()).pets[1].xp).toBe(2);
  expect((await g()).pets[0].album).toEqual([{ level: 6, date: "2027-01-04" }]);
  expect((await g()).pets[0].album).toHaveLength(1);
});
it("B05 B09 E06 clips only XP at 99 and stops at level 100", async () => {
  await adopt();
  seed(99);
  await submit({ taskId: tasks[0].id });
  tick("2027-01-05");
  await approve(env.DB.dump("task_submissions")[0].id);
  expect((await g()).events.find((e: any) => e.event.startsWith("task:"))).toMatchObject({ xp: 1, coins: 1 });
  seed(50000);
  for (const value of ["雷电", "冰雪", "星空", "火焰"])
    expect((await change({ action: "path", value })).ok).toBe(true);
  await change({ action: "pat" });
  expect((await g()).pets[0]).toMatchObject({ level: 100, bond: 1, path: "火焰" });
});
it("D01 D02 D03 D04 D06 B03 buys, equips, isolates wear and limits only garden", async () => {
  await adopt();
  seed(400, 10);
  await buy("星星帽");
  await use("星星帽");
  expect((await g()).coins).toBe(10);
  const results = await Promise.all([buy("小球"), buy("小球")]);
  expect(results.filter((x) => x.ok)).toHaveLength(1);
  expect((await g()).coins).toBe(0);
  expect((await buy("苹果")).ok).toBe(false);
  await change({ action: "adopt", kind: "狗", name: "豆豆" });
  expect((await g()).wear).toEqual({});
  await change({ action: "switch", kind: "猫" });
  expect((await g()).wear.头饰).toBe("星星帽");
  seed(1, 2);
  await buy("苹果",3);
  await use("苹果",4);
  expect((await use("苹果")).ok).toBe(false);
  await settings({ minutes: 5 });
  for (let i = 0; i < 5; i++) await change({ action: "minute" });
  expect((await change({ action: "pat" })).ok).toBe(false);
  expect((await submit({ taskId: tasks[0].id }))!.ok).toBe(true);
  await settings({ off: true });
  await settings({ off: false });
  expect((await g()).wear.头饰).toBe("星星帽");
  expect((await dashboard()).balance).toBe(0);
});
it("C02 C05 E04 disputed findings grant nothing, unknowns stay unknown", async () => {
  await adopt();
  await change({ action: "plan", topic: "书包", reason: "请家长核对", todo: "查看记录" });
  const id = (await g()).plans[0].id;
  await change({ action: "verify", id, ok: true }, parent);
  expect((await g()).pets[0].xp).toBe(0);
  for (const slot of (await g()).slots) await change({ action: "mark", key: slot.key, mark: "未完成" });
  for (const action of ["start", "finish"]) await change({ action, value: "自己想起" });
  await change({ action: "close" });
  expect((await report()).stats[0].count).toBeUndefined();
  await change({ action: "confirm", date: day, count: 1 }, parent);
  const r = await report();
  expect(r.stats[0].count).toBe(1);
  expect(r.stats[1].observed).toBe(false);
  expect(r.days[day].auto).toBe(false);
  expect(r.coins).toBe(22);
});
it("C07 C08 R04 R05 credits a makeup to yesterday, only net refund and one set bonus", async () => {
  env.DB.exec("UPDATE tasks SET period='daily',created_at='2027-01-01',limit_count=1");
  const set = {
    title: "两项",
    taskIds: tasks.map((x) => x.id),
    windowType: "daily",
    bonusPoints: 4,
    iconType: "emoji",
    iconValue: "🧩",
    isActive: true,
  };
  expect((await handleParentRoutes("/task-sets", "POST", req(set), env, parent))!.status).toBe(200);
  const prev = (await g()).yesterday;
  env.DB.prepare(
    "INSERT INTO task_required_penalties(id,task_id,child_id,parent_id,period_key,required_count,actual_count,penalty_points) VALUES('penalty',?,?,'p',?,1,0,5)",
  )
    .bind(tasks[1].id, child.id, prev)
    .run();
  env.DB.prepare(
    "INSERT INTO point_ledger(id,child_id,parent_id,amount,source_type,source_id,period_key) VALUES('penalty',?,'p',-2,'task_required_penalty',?,?)",
  )
    .bind(child.id, tasks[1].id, prev)
    .run();
  for (const task of tasks)
    expect((await submit({ taskId: task.id, makeupDay: prev, detail: "昨天忘交" }))!.ok).toBe(true);
  for (const r of env.DB.dump("task_submissions")) {
    expect((await approve(r.id))!.ok).toBe(true);
    await approve(r.id);
  }
  const ledger = env.DB.dump("point_ledger");
  expect(ledger.filter((r: any) => r.source_type === "task_required_penalty").map((x: any) => x.amount)).toEqual([
    -2, 2,
  ]);
  expect(ledger.filter((r: any) => r.source_type === "task_set")).toMatchObject([{ amount: 4 }]);
});
it("C09 C10 R09 denies leave, duplicate, disabled, expired and keeps existing appeals", async () => {
  env.DB.exec("UPDATE tasks SET period='daily',created_at='2027-01-01',limit_count=1");
  const yesterday = (await g()).yesterday;
  const input = { taskId: tasks[0].id, makeupDay: yesterday, detail: "忘交" };
  env.DB.exec("INSERT INTO child_leave VALUES('p','" + child.id + "','" + yesterday + "')");
  expect((await submit(input))!.ok).toBe(false);
  env.DB.exec("DELETE FROM child_leave");
  const pair = await Promise.all([submit(input), submit(input)]);
  expect(pair.filter((r) => r!.ok)).toHaveLength(1);
  await settings({ pauseGuide: true, pauseMakeup: true, off: true, remind: false });
  expect((await submit({ ...input, taskId: tasks[1].id }))!.ok).toBe(false);
  expect((await reject(env.DB.dump("task_submissions")[0].id))!.ok).toBe(true);
  await settings({ pauseMakeup: false });
  tick(day, "15");
  expect((await submit(input))!.ok).toBe(false);
  expect((await dashboard()).balance).toBe(0);
});

it("A08 R03 uses hard cutoffs, validates counts and refuses stale dates", async () => {
  const taskId = tasks[0].id;
  env.DB.prepare("UPDATE tasks SET limit_count=1, period='daily', submission_deadline_json=? WHERE id=?")
    .bind('{"time":"09:00"}', taskId)
    .run();
  expect((await submit({ taskId, detail: "早晨" }))!.ok).toBe(false);
  const path = "/tasks/" + taskId + "/submission-deadline-exemptions";
  expect((await handleParentRoutes(path, "POST", req({ childId: child.id }), env, parent))!.ok).toBe(true);
  expect((await submit({ taskId, detail: "早晨", day }))!.ok).toBe(true);
  expect((await submit({ taskId }))!.ok).toBe(false);
  const old = day;
  tick("2027-01-05");
  expect((await submit({ taskId, day: old }))!.ok).toBe(false);
  expect(env.DB.dump("growth_submissions")[0].detail).toBe("早晨");
});
it("R03 repeats only required counts and respects scheduled weekdays", async () => {
  env.DB.exec("UPDATE tasks SET period='weekly',limit_count=4,required_count=2,is_required=1");
  const schedule = Object.fromEntries(tasks.map((t) => [t.id, [1]]));
  await settings({ schedule });
  expect((await g()).slots).toHaveLength(4);
  tick("2027-01-05");
  expect((await g()).slots).toHaveLength(0);
});
it("C01 R01 pinning and disabling a wish never redeems or touches the family ledger", async () => {
  const reward = env.DB.dump("rewards")[0];
  const path = "/child-pins/reward";
  expect((await handleChildRoutes(path, "PATCH", req({ itemId: reward.id }, "PATCH"), env, child))!.ok).toBe(true);
  await adopt();
  expect((await dashboard()).rewards[0].isPinned).toBe(true);
  env.DB.exec("UPDATE rewards SET is_active=0");
  expect((await g()).unavailableWish).toBe(true);
  expect(env.DB.dump("reward_redemptions")).toEqual([]);
  expect(env.DB.dump("point_ledger")).toEqual([]);
});
it("B08 leave pauses a consecutive check streak without a missed day", async () => {
  for (const slot of (await g()).slots) await change({ action: "mark", key: slot.key, mark: "未完成" });
  await change({ action: "close" });
  env.DB.exec("INSERT INTO child_leave VALUES('p','" + child.id + "','2027-01-05')");
  tick("2027-01-06");
  expect((await g()).streak).toBe(1);
  for (const slot of (await g()).slots) await change({ action: "mark", key: slot.key, mark: "未完成" });
  await change({ action: "close" });
  expect((await g()).streak).toBe(2);
});
it("R06 B03 another child receives neither pet nor private diary", async () => {
  await adopt();
  await change({ action: "plan", topic: "书包", reason: "忘了", todo: "晚上整理" });
  env.DB.exec(
    "INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('second','p','second','x','Second')",
  );
  const original = child;
  child = { ...child, id: "second" };
  expect((await g()).pets).toEqual([]);
  expect((await g()).plans).toEqual([]);
  expect((await g()).coins).toBe(0);
  child = original;
  expect((await report()).pets[0].name).toBe("奶糖");
});
it("C03 R04 excludes recalled criticism and reversed required-task loss on the real review", async () => {
  env.DB.exec("UPDATE children SET daily_review_enabled=1");
  const key = tasks[0].id;
  for (const [id, kind, value] of [
    ["loss", "task_required_penalty", -2],
    ["undo", "task_required_penalty", 2],
    ["note", "criticism", -1],
  ]) {
    env.DB.prepare(
      "INSERT INTO point_ledger(id,parent_id,child_id,amount,source_id,source_type,period_key,created_at) VALUES(?,'p',?,?,?,?,'2027-01-03','2027-01-03T12:00:00Z')",
    )
      .bind(id, child.id, value, key, kind)
      .run();
  }
  env.DB.exec("UPDATE point_ledger SET revoked_at='2027-01-03T12:10:00Z' WHERE id='note'");
  const rows = (await dashboard()).dailyReview.items;
  expect(rows.find((x: any) => x.id === "loss").reversed).toBe(1);
  expect(rows.find((x: any) => x.id === "note").revoked_at).toBeTruthy();
  expect((await report()).stats[1].issues).toEqual([]);
});
it("D03 D05 incompatibility does not charge, close badge survives repeated reads", async () => {
  await adopt();
  seed(500, 30);
  expect((await buy("龙角星冠")).ok).toBe(false);
  expect((await g()).coins).toBe(50);
  for (let i = 4; i <= 17; i++) {
    tick("2027-01-" + String(i).padStart(2, "0"));
    for (const slot of (await g()).slots) await change({ action: "mark", key: slot.key, mark: "未完成" });
    await change({ action: "close" });
    await change({ action: "close" });
  }
  const badges = (await g()).badges;
  expect(badges.filter((x: any) => x.name === "检查小能手")).toMatchObject([{ progress: 14, goal: 14 }]);
  expect((await g()).badges).toEqual(badges);
});
it("E04 links a next-day reflection to the original rejection", async () => {
  const task = tasks[0];
  await submit({ taskId: task.id });
  const id = env.DB.dump("task_submissions")[0].id;
  await reject(id);
  expect((await g()).slots.find((x: any) => x.id === task.id).issue).toBe(id);
  tick("2027-01-05");
  expect(
    (await change({ action: "plan", source: id, topic: task.title, reason: "忘记做了", todo: "晚饭前完成" })).ok,
  ).toBe(true);
  const rows = (await report()).stats;
  expect(rows[0].reviewed).toBe(0);
  expect(rows[1].reviewed).toBe(1);
  expect(rows[1].reasons[0].reason).toBe("忘记做了");
});
it("E05 posted task earns XP on the submitting pet after switching", async () => {
  await adopt();
  seed(400);
  tick("2027-01-05");
  expect((await submit({ taskId: tasks[0].id }))!.ok).toBe(true);
  await change({ action: "adopt", kind: "狗", name: "豆豆" });
  const id = env.DB.dump("task_submissions")[0].id;
  await approve(id);
  await approve(id);
  const state = await g();
  expect(state.pets[0].xp).toBe(403);
  expect(state.pets[1].xp).toBe(0);
  expect(state.events.filter((x: any) => x.event === "task:" + id)).toHaveLength(1);
});

it("limits feeding across pets independently of play, stock and purchases", async () => {
  await adopt();
  expect((await g()).items.苹果).toBe(3);
  await change({action:"pat"});
  const pair=await Promise.all([use("苹果",3),use("苹果",3)]);
  expect(pair.filter(r=>r.ok)).toHaveLength(1);
  expect((await g()).pets[0].bond).toBe(2);
  seed(400);
  await change({action:"adopt",kind:"狗",name:"小白"});
  expect((await g()).items.苹果).toBe(2);
  await settings({feedLimit:1, disableFoodShop:true});
  expect((await use("苹果",2)).ok).toBe(false);
  expect((await buy("苹果",2)).ok).toBe(false);
  expect((await g()).items.苹果).toBe(2);
  tick("2027-01-05");
  await settings({disableFoodShop:false,caps:[100,30,1]});
  expect((await buy("豪华便当")).ok).toBe(false);
  expect((await buy("小蛋糕")).ok).toBe(true);
  expect((await use("小蛋糕")).ok).toBe(true);
  expect((await g()).pets.find((x:any)=>x.id==="狗").bond).toBe(1);
  await settings({feedLimit:3});
  expect((await use("苹果",2)).ok).toBe(false);
  expect((await g()).items.苹果).toBe(2);
});
it("credits late approvals only once to the task day and respects disabled drops", async()=>{
  await adopt();
  env.DB.exec("UPDATE tasks SET is_required=0,period='daily'");
  await submit({taskId:tasks[0].id});
  const {id}=env.DB.dump("task_submissions")[0];
  const original=day;
  tick("2027-01-05");
  await approve(id);
  await approve(id);
  expect((await g()).items.苹果).toBe(4);
  expect((await g()).events.find((e:any)=>e.label==="获得苹果").day).toBe(original);
  await settings({disableDrops:true});
  await submit({taskId:tasks[0].id});
  expect((await approve(env.DB.dump("task_submissions").at(-1).id))!.ok).toBe(true);
  expect((await g()).items.苹果).toBe(4);
});

it("grants one cake per completed required day and one lunch per verified week", async () => {
  await adopt();
  env.DB.exec("UPDATE tasks SET period='daily',is_required=1,required_count=1");
  for (const date of ["2027-01-04","2027-01-05","2027-01-06"]) {
    tick(date);
    for (const t of tasks) {
      expect((await submit({taskId:t.id}))!.ok).toBe(true);
      expect((await approve(env.DB.dump("task_submissions").at(-1).id))!.ok).toBe(true);
    }
    for (const action of ["start","finish"]) await change({action,value:"自己想起"});
    expect((await change({action:"close"})).ok).toBe(true);
    for (let i=0;i<2;i++) await change({action:"confirm",date,count:0},parent);
  }
  expect((await g()).items).toMatchObject({小蛋糕:3,豪华便当:1});
});
