import { periodKey, isWeekdayAllowed, toDate } from "../../src/lib/domain.js";
import { body, fail, ok, nowIso, localTimeText, timezoneOffsetMinutes, requireRole } from "./utils.js";
import { leaveDays } from "./leave.js";

const shop = [
  ["苹果", 2, "食物", null, 1],
  ["胡萝卜", 5, "食物", null, 2],
  ["小蛋糕", 10, "食物", null, 3],
  ["豪华便当", null, "食物", null, 5],
  ["小球", 10, "玩具"],
  ["星星帽", 20, "头饰"],
  ["花环", 25, "头饰"],
  ["龙角星冠", 30, "头饰", "龙"],
  ["摇椅", 30, "家具"],
  ["小床", 40, "家具"],
  ["极光", 100, "天空"],
  ["花瓣", 50, "天空"],
];
const clean = (v, max = 80) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const check = (value, msg = "状态已变化，请刷新后重试") => {
  if (!value) throw fail("GROWTH", msg, 409);
};
const dateBack = (day, n) => new Date(Date.parse(day) - 86400000 * n).toISOString().slice(0, 10);
// Early milestones arrive quickly, later evolutions span a school year.
const level = (xp) => Math.min(100, 1 + Math.floor(Math.sqrt(xp / 4)));
const bind =
  (env, p, c) =>
  (sql, ...args) =>
    env.DB.prepare(sql).bind(p, c, ...args);
async function profile(q) {
  const row = await q("SELECT state FROM growth_profiles WHERE parent_id=? AND child_id=?").first();
  return row
    ? JSON.parse(row.state)
    : {
        settings: {
          after: "17:00",
          end: "21:00",
          weekend: "09:00",
          rest: "21:00",
          groups: {},
          caps: [100, 30, 10],
        },
        pets: [],
        days: {},
        items: {},
        wear: {},
        plans: [],
      };
}
const save = (q, s) =>
  q(
    "INSERT INTO growth_profiles VALUES(?,?,?) ON CONFLICT(parent_id,child_id) DO UPDATE SET state=excluded.state",
    JSON.stringify(s),
  ).run();
const totals = (q, where = "", ...args) =>
  q(
    "SELECT coalesce(sum(xp),0) xp,coalesce(sum(coins),0) coins,coalesce(sum(bond),0) bond FROM growth_events WHERE parent_id=? AND child_id=? " +
      where,
    ...args,
  ).first();
async function award(q, s, day, key, label, values, pet = s.active, bonus = false) {
  if (!pet || s.settings.off) return;
  const t = await totals(q, "AND day=? AND event NOT LIKE 'extra:%' AND coins>=0", day);
  const result = values.map((v, i) =>
    bonus ? v : Math.max(0, Math.min(v, s.settings.caps[i] - [t.xp, t.coins, t.bond][i])),
  );
  const inserted = await q(
    "INSERT OR IGNORE INTO growth_events VALUES(?,?,?,?,?,?,?,?,?,?)",
    bonus ? "extra:" + key : key,
    day,
    pet,
    ...result,
    label,
    nowIso(),
  ).run();
  return inserted.meta.changes > 0;
}

async function dropFood(q, s, day, key, food, pet) {
  if (s.settings.disableDrops) return;
  if (await award(q, s, day, "food:" + key, "获得" + food, [0, 0, 0], pet, true))
    s.items[food] = (s.items[food] || 0) + 1;
}
async function remainingBond(q, s, day) {
  const earned = await totals(q, "AND day=? AND event NOT LIKE 'extra:%' AND coins>=0", day);
  return Math.max(0, s.settings.caps[2] - earned.bond);
}
function times(settings, day) {
  if (settings.override === day) return [settings.startToday, settings.endToday];
  const weekend = [0, 6].includes(new Date(day).getUTCDay());
  return weekend ? [settings.weekend, settings.rest] : [settings.after, settings.end];
}
export async function submissionInfo(env, a, input, task, received, offset) {
  const q = bind(env, a.parent_id, a.id),
    s = await profile(q);
  const today = periodKey("daily", received, offset),
    day = input.makeupDay || today;
  const makeup = !!input.makeupDay;
  let at = received;
  if (input.day) check(input.day === today, "日期已变，请重新检查");
  if (makeup) {
    check(!s.settings.pauseMakeup, "补报入口已关闭，原申请仍可处理");
    check(
      task.period === "daily" && [today, dateBack(today, 1)].includes(day) && clean(input.detail),
      "请填写当天或昨天的完成情况",
    );
    const end = times(s.settings, day)[1];
    const limit = Date.parse(day + "T" + end + "Z") + (1500 - offset) * 60000;
    check(Date.parse(received) <= limit, "已超过补报时间，请联系家长");
    at = day === today ? received : new Date(Date.parse(day + "T23:59:59Z") - offset * 60000).toISOString();
    check(!task.created_at || toDate(task.created_at).getTime() <= Date.parse(at), "任务当时不存在");
  }
  const pet = s.settings.off ? "" : (makeup && day !== today ? s.days[day]?.pet : s.active) || "";
  return {
    at,
    record: async (id, used) => {
      if (day === today && s.days[day]) {
        const history = s.days[day];
        delete history.marks[task.id + ":" + used];
        await save(q, s);
      }
      await q(
        "INSERT INTO growth_submissions VALUES(?,?,?,?,?,?,?,?)",
        id,
        day,
        received,
        clean(input.detail),
        +makeup,
        pet,
      ).run();
    },
  };
}
export async function approvedGrowth(env, sub) {
  const q = bind(env, sub.parent_id, sub.child_id);
  const meta = await q(
    "SELECT * FROM growth_submissions WHERE parent_id=? AND child_id=? AND submission=?",
    sub.id,
  ).first();
  if (!meta?.pet) return;
  const s = await profile(q);
  if (!(await award(q, s, meta.day, "task:" + sub.id, sub.title, [3, 1, 0], meta.pet))) return;
  const { n } = await q(
    "SELECT count(*) n FROM growth_events WHERE parent_id=? AND child_id=? AND day=? AND event LIKE 'task:%'",
    meta.day,
  ).first();
  if ([1, 3, 5].includes(n))
    await dropFood(q, s, meta.day, meta.day + ":" + n, n === 5 ? "胡萝卜" : "苹果", meta.pet);
  const required = (
    await env.DB.prepare(
      `SELECT t.id,t.required_count,t.enabled_weekdays,
 (SELECT count(*) FROM task_submissions x WHERE x.parent_id=t.parent_id AND x.child_id=ta.child_id AND x.task_id=t.id AND x.period_key=? AND x.status='approved') n
 FROM tasks t JOIN task_assignees ta ON t.id=ta.task_id WHERE t.parent_id=? AND ta.child_id=? AND t.is_required=1 AND t.period='daily' AND t.is_active=1 AND t.deleted_at IS NULL`,
    )
      .bind(meta.day, sub.parent_id, sub.child_id)
      .all()
  ).results.filter((t) => isWeekdayAllowed(t.enabled_weekdays, meta.day + "T12:00:00Z", 0));
  if (required.length && required.every((t) => t.n >= Number(t.required_count || 1)))
    if (await award(q, s, meta.day, "all:" + meta.day, "必做达标", [10, 3, 2], meta.pet))
      await dropFood(q, s, meta.day, "all:" + meta.day, "小蛋糕", meta.pet);
  await save(q, s);
}
async function context(env, p, c, source = {}) {
  const offset = source.offset ?? (await timezoneOffsetMinutes(env)),
    now = source.at ?? nowIso(),
    day = periodKey("daily", now, offset),
    clock = localTimeText(now, offset).slice(11, 16);
  const q = bind(env, p, c),
    s = await profile(q),
    [after, end] = times(s.settings, day);
  const tasks =
    source.tasks ??
    (
      await q(
        "SELECT t.id,t.title,t.category_id,t.period,t.limit_count,t.required_count,t.is_required,t.enabled_weekdays,t.submission_deadline_json FROM tasks t JOIN task_assignees a ON a.task_id=t.id WHERE t.parent_id=? AND a.child_id=? AND t.deleted_at IS NULL AND t.is_active=1 ORDER BY t.title",
      ).all()
    ).results;
  const leave = source.days ?? (await leaveDays(env, p, c));
  const yesterday = dateBack(day, 1);
  const enabled = tasks.filter((t) => !leave.has(day) && isWeekdayAllowed(t.enabled_weekdays, now, offset));
  const weekday = new Date(day).getUTCDay();
  const slots = enabled
    .filter((t) => t.is_required || s.settings.groups[t.id] !== "仅清单")
    .filter(
      (t) =>
        t.period === "daily" ||
        !s.settings.schedule?.[t.id]?.length ||
        s.settings.schedule[t.id].includes(weekday),
    )
    .flatMap((t) =>
      Array.from({ length: t.is_required ? Number(t.required_count || 1) : 1 }, (_, i) => ({
        id: t.id,
        key: t.id + ":" + i,
        i,
        late: s.settings.groups[t.id] === "晚间",
      })),
    );
  const d = s.days[day] || { marks: {} };
  return { s, q, env, p, c, day, d, slots, tasks, clock, after, end, offset, yesterday, leave };
}
export async function growthView(env, p, c, source = {}) {
  const { q, s, day, d, slots, tasks, clock, after, end, offset, yesterday, leave } = await context(
    env,
    p,
    c,
    source,
  );
  const events = (
    await q("SELECT * FROM growth_events WHERE parent_id=? AND child_id=? ORDER BY rowid DESC LIMIT 60").all()
  ).results;
  const balances = (
    await q(
      `WITH timeline AS (
 SELECT pet,coins,day,event,xp,bond,created,
 sum(xp) OVER (PARTITION BY pet ORDER BY rowid) total,
 sum(bond) OVER (PARTITION BY pet ORDER BY rowid) affection
 FROM growth_events WHERE parent_id=? AND child_id=?
 ) SELECT pet,sum(xp) xp,sum(bond) bond,sum(coins) coins,
 min(case when affection>=100 then created end) friendship,
 min(case when total>=100 then created end) lv6,
 min(case when total>=900 then created end) lv16,
 min(case when total>=3600 then created end) lv31,
 min(case when total>=10000 then created end) lv51,
 min(case when total>=25600 then created end) lv81
 FROM timeline GROUP BY pet`,
    ).all()
  ).results;
  const pets = s.pets.map((pet) => {
    const t = balances.find((x) => x.pet === pet.id) ?? { xp: 0, bond: 0 };
    const album = [6, 16, 31, 51, 81]
      .filter((n) => t["lv" + n])
      .map((n) => ({ level: n, date: periodKey("daily", t["lv" + n], offset) }));
    return { ...pet, album, friendship: t.friendship, xp: t.xp, bond: t.bond, level: level(t.xp) };
  });
  const makeups = (
    await q(
      "SELECT g.submission,g.day,g.detail,r.question,r.answer,x.task_id,x.status,t.title,x.review_note FROM growth_submissions g LEFT JOIN growth_queries r ON r.parent_id=g.parent_id AND r.child_id=g.child_id AND r.submission=g.submission JOIN task_submissions x ON x.id=g.submission JOIN tasks t ON t.id=x.task_id AND t.parent_id=g.parent_id WHERE g.parent_id=? AND g.child_id=? AND g.makeup=1 ORDER BY g.received DESC",
    ).all()
  ).results;
  const rows = (
    await q(
      "SELECT x.id,x.task_id,x.status,x.period_key FROM task_submissions x WHERE x.parent_id=? AND x.child_id=? AND x.period_key IN (?,?,?,?,?) ORDER BY x.submitted_at",
      day,
      periodKey("weekly", nowIso(), offset),
      day.slice(0, 7),
      "once",
      "none",
    ).all()
  ).results;
  for (const slot of slots) {
    const task = tasks.find((t) => t.id === slot.id);
    const key = periodKey(task.period, source.at || nowIso(), offset);
    const list = rows.filter((x) => x.task_id === slot.id && x.period_key === key);
    const sent = list.filter((x) => x.status !== "rejected")[slot.i];
    slot.sent = sent?.status;
    slot.submission = sent?.id;
    if (
      !slot.sent &&
      list.at(-1)?.status === "rejected" &&
      list.filter((x) => x.status !== "rejected").length === slot.i
    ) {
      slot.rejected = true;
      slot.issue = list.at(-1).id;
    }
  }
  const yesterdayTasks = leave.has(yesterday)
    ? []
    : tasks.filter(
        (t) => t.period === "daily" && isWeekdayAllowed(t.enabled_weekdays, yesterday + "T12:00:00Z", 0),
      );
  // A newly assigned or returned item must be checked even after an earlier close.
  if (d.close && slots.some((x) => !x.sent && !["未完成", "家长跟进"].includes(d.marks[x.key]))) {
    d.close = false;
    delete d.count;
    delete d.auto;
  }
  const recent = s.days[dateBack(day, 1)]?.tomorrow;
  if (!d.goals && recent) d.goals = recent;
  const inactive = Array.from(leave);
  let streak = 0;
  for (let n = d.close ? 0 : 1; n <= 92; n++) {
    const date = dateBack(day, n);
    if (leave.has(date)) continue;
    if (!s.days[date]?.close) break;
    streak++;
  }
  const stats = source.tasks ? undefined : await growthReport(q, s, day, offset, leave, makeups);
  const badges = [
    ["初次相遇", pets.length ? 1 : 0, 1],
    ["最好的朋友", Math.max(0, ...pets.map((p) => p.bond)), 100],
    ["检查小能手", s.closeCount || 0, 14],
    ["自主小达人", s.autonomousDays || 0, 7],
    ["坚持的力量", s.closeCount || 0, 30],
    ["勇于改进", s.plans.filter((p) => p.state === "已改进").length, 5],
    ["百日伙伴", s.closeCount || 0, 100],
    [
      "一周年伙伴",
      pets.length ? 1 + Math.floor((Date.parse(day) - Date.parse(pets[0].since)) / 86400000) : 0,
      365,
    ],
  ].map(([name, progress, goal]) => ({ name, progress: Math.min(goal, progress), goal }));
  return {
    ...s,
    bondLeft: s.active ? await remainingBond(q, s, day) : 0,
    stats,
    badges,
    inactive,
    streak,
    unavailableWish: !!source.unavailableWish,
    day,
    d,
    clock,
    after,
    end,
    slots,
    tasks: source.tasks ? undefined : tasks,
    yesterday,
    yesterdayTasks: yesterdayTasks.map(({ id, title }) => ({ id, title })),
    makeups,
    events,
    pets,
    shop,
    coins: balances.reduce((n, x) => n + x.coins, 0),
    week: periodKey("weekly", nowIso(), offset),
  };
}
async function finish(ctx, round) {
  const { q, s, d, day, slots, tasks, offset, clock, end } = ctx;
  const list = slots.filter((x) => round === "close" || !x.late);
  check(list.length, "没有要检查的任务");
  const counts = (
    await q(
      "SELECT task_id,period_key,count(*) n FROM task_submissions WHERE parent_id=? AND child_id=? AND status IN ('pending','approved') GROUP BY task_id,period_key",
    ).all()
  ).results;
  for (const slot of list) {
    const task = tasks.find((t) => t.id === slot.id);
    const used =
      counts.find((x) => x.task_id === slot.id && x.period_key === periodKey(task.period, nowIso(), offset))
        ?.n || 0;
    if (slot.i < used) continue;
    const mark = d.marks[slot.key];
    check(round === "close" ? ["未完成", "家长跟进"].includes(mark) : mark, "还有任务需要确认");
  }
  if (round === "first") check(!d.close && clock < end, "请直接完成晚间检查");
  if (round === "close" && !d.counted) {
    d.counted = true;
    s.closeCount = (s.closeCount ?? Object.values(s.days).filter((x) => x.close && x !== d).length) + 1;
  }
  d[round] = true;
  d.planned = list.length;
  d.declaredMissing = list.filter((x) => ["未完成", "家长跟进"].includes(d.marks[x.key])).length;
  d.checkedAt = nowIso();
  await award(
    q,
    s,
    day,
    round + day,
    round === "first" ? "放学检查" : "今日收尾",
    round === "first" ? [5, 2, 1] : [5, 2, 2],
  );
}
async function parentAction(ctx, b) {
  const { q, s, day, offset, tasks } = ctx;
  if (b.action === "ask") {
    check(
      clean(b.question) &&
        (await q(
          "SELECT 1 FROM growth_submissions g JOIN task_submissions x ON x.id=g.submission WHERE g.parent_id=? AND g.child_id=? AND g.submission=? AND g.makeup=1 AND x.status='pending'",
          b.id,
        ).first()),
    );
    await q(
      "INSERT INTO growth_queries(parent_id,child_id,submission,question) VALUES(?,?,?,?) ON CONFLICT(submission) DO UPDATE SET question=excluded.question,answer=''",
      b.id,
      clean(b.question),
    ).run();
  } else if (b.action === "settings") {
    const v = b.settings;
    check(
      v &&
        [v.after, v.end, v.weekend, v.rest].every(
          (x) => typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x),
        ) &&
        v.after < v.end &&
        v.weekend < v.rest,
      "请检查打卡时间",
    );
    check(
      Array.isArray(v.caps) &&
        v.caps.length === 3 &&
        v.caps.every((n) => Number.isInteger(n) && n >= 0 && n <= 500),
      "上限应为 0 到 500 的整数",
    );
    if (v.override)
      check(
        /^\d{4}-\d{2}-\d{2}$/.test(v.override) &&
          [v.startToday, v.endToday].every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)) &&
          v.startToday < v.endToday,
        "请检查临时安排",
      );
    const groups = Object.fromEntries(tasks.map((t) => [t.id, clean(v.groups?.[t.id], 10)]));
    const schedule = Object.fromEntries(
      tasks
        .filter((t) => t.period !== "daily")
        .map((t) => [
          t.id,
          [0, 1, 2, 3, 4, 5, 6].filter(
            (i) => Array.isArray(v.schedule?.[t.id]) && v.schedule[t.id].includes(i),
          ),
        ]),
    );
    s.settings = {
      disableDrops: !!v.disableDrops,
      disableFoodShop: !!v.disableFoodShop,
      feedLimit: [0, 1, 2, 3, 4, 5].includes(v.feedLimit) ? v.feedLimit : 3,
      pauseGuide: !!v.pauseGuide,
      pauseMakeup: !!v.pauseMakeup,
      schedule,
      override: clean(v.override, 10),
      startToday: clean(v.startToday, 5),
      endToday: clean(v.endToday, 5),
      minutes: [5, 10, 15, 30].includes(v.minutes) ? v.minutes : 0,
      after: v.after,
      end: v.end,
      weekend: v.weekend,
      rest: v.rest,
      groups,
      caps: v.caps,
      off: !!v.off,
      still: !!v.still,
      locked: !!v.locked,
      remind: !!v.remind,
      ai: !!v.ai,
    };
  } else if (b.action === "confirm") {
    const log = s.days[b.date];
    check(log?.close && Number.isInteger(b.count) && b.count >= 0 && b.count <= 99);
    check(!ctx.leave.has(b.date));
    log.count = b.count;
    log.auto = !b.count && log.start === "自己想起" && log.finish === "自己想起";
    if (log.auto && !log.countedAuto) {
      s.autonomousDays = (s.autonomousDays || 0) + 1;
      log.countedAuto = true;
    }
    if (log.auto && log.pet) {
      await award(q, s, b.date, "auto" + b.date, "自主打卡", [5, 3, 3], log.pet);
      const week = (x) => periodKey("weekly", x + "T12:00:00Z", 0);
      if (Object.keys(s.days).filter((x) => s.days[x].auto && week(x) === week(b.date)).length >= 3)
        if (await award(q, s, b.date, "week" + week(b.date), "本周自主三天", [20, 10, 5], log.pet, true))
          await dropFood(q, s, b.date, "week:" + week(b.date), "豪华便当", log.pet);
    }
  } else {
    const plan = s.plans.find((x) => x.id === b.id);
    check(b.action === "verify" && plan?.state === "待核实");
    if (plan.disputed) {
      plan.disputed = false;
      plan.state = b.ok ? "已核对" : "再试试";
      return;
    }
    plan.verifiedAt = day;
    plan.state = b.ok ? "已改进" : "再试试";
    if (b.ok)
      await award(
        q,
        s,
        day,
        "better:" + periodKey("weekly", nowIso(), offset) + ":" + plan.topic,
        "成功改进",
        [5, 2, 3],
      );
  }
}
async function childAction(ctx, b) {
  const { q, s, day, d, slots } = ctx;
  check(day === b.day, "日期已变，请刷新");
  s.days[day] = d;
  for (const k of Object.keys(s.days)) if (k < dateBack(day, 92)) delete s.days[k];
  if (s.active && !s.settings.off) d.pet = s.active;
  const a = b.action;
  if (a === "correct") {
    const row = await q(
      "SELECT id FROM task_submissions WHERE parent_id=? AND child_id=? AND id=? AND task_id=? AND period_key=? AND status='pending'",
      clean(b.id),
      b.task,
      b.period,
    ).first();
    check(row && clean(b.note), "仅能更正待审核的提交");
    await q(
      "INSERT OR IGNORE INTO growth_submissions VALUES (?,?,?,?,?,?,0,'')",
      row.id,
      day,
      nowIso(),
      "",
    ).run();
    await ctx.env.DB.prepare(
      "UPDATE growth_submissions SET detail=? WHERE parent_id=? AND child_id=? AND submission=?",
    )
      .bind("孩子申请纠正 · " + clean(b.note), ctx.p, ctx.c, row.id)
      .run();
  } else if (a === "answer") {
    check(
      clean(b.answer) &&
        (await q(
          "SELECT 1 FROM growth_queries r JOIN task_submissions x ON r.submission=x.id WHERE r.parent_id=? AND r.child_id=? AND r.submission=? AND x.status='pending' AND r.answer=''",
          b.id,
        ).first()),
    );
    await ctx.env.DB.prepare(
      "UPDATE growth_queries SET answer=? WHERE parent_id=? AND child_id=? AND submission=?",
    )
      .bind(clean(b.answer), ctx.p, ctx.c, b.id)
      .run();
  } else if (a === "mark") {
    check(
      slots.some((x) => x.key === b.key) &&
        ["稍后做", "没做", "求助", "未完成", "家长跟进", ""].includes(b.mark),
    );
    d.marks[b.key] = b.mark;
    if (!["未完成", "家长跟进"].includes(b.mark)) d.close = false;
  } else if (a === "start" || a === "finish") {
    check(["自己想起", "家人提醒", "记不清"].includes(b.value));
    d[a] = b.value;
  } else if (a === "first" || a === "close") {
    await finish(ctx, a);
  } else if (a === "goals") {
    check(Array.isArray(b.goals));
    d[b.tomorrow ? "tomorrow" : "goals"] = b.goals
      .map((x) => clean(x, 30))
      .filter(Boolean)
      .slice(0, 3);
  } else if (a === "plan") {
    const topic = clean(b.topic).replace(/^任务[：:]/, ""),
      reason = clean(b.reason),
      todo = clean(b.todo);
    check(topic && reason && todo, "请选择原因并写下行动");
    check(
      s.plans.filter((x) => x.date === day).length < 3 &&
        !s.plans.some((x) => x.topic === topic && !["已核对", "已改进"].includes(x.state)),
      "已有计划或今天已记录三项",
    );
    const source = clean(b.source);
    let linkedTask;
    if (source) {
      const loss = await q(
        "SELECT source_type,source_id FROM point_ledger WHERE parent_id=? AND child_id=? AND id=? AND amount<0 AND source_type IN ('criticism','task_required_penalty') AND revoked_at IS NULL",
        source,
      ).first();
      const rejected = loss
        ? null
        : await q(
            "SELECT task_id FROM task_submissions WHERE parent_id=? AND child_id=? AND id=? AND status='rejected'",
            source,
          ).first();
      check(loss || rejected, "事项已变化，请重新选择");
      linkedTask = loss?.source_type === "task_required_penalty" ? loss.source_id : rejected?.task_id;
      check(!s.plans.some((x) => x.source === source), "已经为这件事记录过计划");
    }
    s.plans.unshift({
      id: crypto.randomUUID(),
      date: day,
      topic,
      source,
      taskId: linkedTask || ctx.tasks.find((t) => t.title === topic)?.id,
      disputed: reason === "请家长核对",
      reason,
      todo,
      state: reason === "请家长核对" ? "待核实" : "进行中",
    });
  } else if (a === "attempt") {
    const x = s.plans.find((x) => x.id === b.id);
    check(x && ["进行中", "再试试"].includes(x.state));
    if (b.done && x.taskId)
      check(day > x.date && slots.some((slot) => slot.id === x.taskId), "等下次有这项任务时再验证");
    if (b.done) x.attemptDate = day;
    x.state = b.done ? "待核实" : "再试试";
    if (clean(b.todo)) x.todo = clean(b.todo);
  } else {
    check(!s.settings.off);
    const pet = s.pets.find((x) => x.id === s.active);
    if (a === "minute") {
      d.played = Math.min(1440, (d.played || 0) + 1);
      return;
    }
    if (s.settings.minutes && d.played >= s.settings.minutes) check(a === "visit", "今天的家园互动已结束");
    if (a === "adopt") {
      check(
        !s.settings.locked &&
          ["猫", "狗", "兔", "狐", "熊猫", "龙"].includes(b.kind) &&
          clean(b.name, 12) &&
          !s.pets.some((x) => x.id === b.kind),
        "请选择未领养的伙伴并填写昵称",
      );
      if (pet) check((await totals(q)).xp >= 400, "累计 400 经验解锁新伙伴");
      if (pet) {
        pet.wear = s.wear;
        s.wear = {};
      }
      s.active = b.kind;
      d.pet = s.active;
      s.pets.push({ id: s.active, name: clean(b.name, 12), since: day });
      if (s.pets.length === 1) s.items.苹果 = (s.items.苹果 || 0) + 3;
      await award(q, s, day, "gift", "相遇礼包", [0, 20, 0], s.active, true);
    } else {
      check(pet);
      if (a === "rename") {
        check(!s.settings.locked && clean(b.name, 12));
        pet.name = clean(b.name, 12);
      } else if (a === "switch") {
        check(s.pets.some((x) => x.id === b.kind));
        pet.wear = s.wear;
        s.active = b.kind;
        d.pet = b.kind;
        s.wear = s.pets.find((x) => x.id === b.kind).wear || {};
      } else if (a === "path") {
        check(
          level((await totals(q, "AND pet=?", pet.id)).xp) >= 31 &&
            ["冰雪", "星空", "雷电", "火焰"].includes(b.value),
        );
        pet.path = b.value;
      } else if (a === "visit" || a === "pat") {
        if (slots.length)
          await award(
            q,
            s,
            day,
            a + day,
            a === "visit" ? "每日见面" : "互动",
            a === "visit" ? [2, 0, 1] : [0, 0, 1],
          );
      } else if (a === "scene") {
        check(
          Number.isInteger(b.index) &&
            [1, 5, 10, 20, 30, 50, 80][b.index] <= level((await totals(q, "AND pet=?", pet.id)).xp),
        );
        pet.scene = b.index;
      } else {
        const item = shop.find((x) => x[0] === b.item);
        check(item);
        const [name, cost, type, species] = item;
        check(!species || species === pet.id, "需要切换到" + species + "伙伴");
        if (a === "buy") {
          check(cost !== null && !(type === "食物" && s.settings.disableFoodShop), "该食物不可购买");
          check(!s.items[name] || type === "食物", "已拥有");
          check((await totals(q)).coins >= cost, "星星币不足");
          check(Number(b.quantity) === (s.items[name] || 0));
          await award(q, s, day, crypto.randomUUID(), "购买" + name, [0, -cost, 0], s.active, true);
          s.items[name] = (s.items[name] || 0) + 1;
        } else {
          check(a === "use" && s.items[name] > 0);
          if (type === "食物") {
            check(b.quantity === s.items[name], "食物数量已变化");
            const feeds = d.feeds || 0;
            check(feeds < (s.settings.feedLimit ?? 3), "今天的喂食次数已用完");
            const gain = Math.min(item[4], await remainingBond(q, s, day));
            check(gain > 0, "今日亲密度已达上限");
            check(await award(q, s, day, "feed:" + day + ":" + feeds, "喂食" + name, [0, 0, gain]));
            d.feeds = feeds + 1;
            s.items[name]--;
          } else s.wear[type] = s.wear[type] === name ? "" : name;
          if (slots.length && type === "玩具") await award(q, s, day, "pat" + day, "互动", [0, 0, 1]);
        }
      }
    }
  }
}
export async function growthRoute(request, env, actor, url) {
  const a = requireRole(actor, ["parent", "parent_delegate", "child"]);
  const parent = a.role !== "child",
    p = parent ? a.id : a.parent_id,
    c = parent ? url.searchParams.get("child") : a.id;
  check(
    c &&
      (await env.DB.prepare("SELECT id FROM children WHERE parent_id=? AND id=? AND deleted_at IS NULL")
        .bind(p, c)
        .first()),
    "未找到孩子",
  );
  if (request.method === "GET") return ok(await growthView(env, p, c));
  check(request.method === "POST");
  const b = await body(request);
  return env.DB.transaction(async () => {
    const ctx = await context(env, p, c);
    if (parent) await parentAction(ctx, b);
    else await childAction(ctx, b);
    await save(ctx.q, ctx.s);
    return ok(true);
  });
}

// Parent-only observations. A missing day or an unverified claim is not a failure.
async function growthReport(q, s, day, offset, leave, makeups) {
  const first = dateBack(day, 59);
  const submissions = (
    await q(
      `SELECT g.day, s.id,s.task_id,s.status FROM growth_submissions g JOIN task_submissions s
 ON s.id=g.submission AND s.parent_id=g.parent_id AND s.child_id=g.child_id
 WHERE g.parent_id=? AND g.child_id=? AND g.day>=?`,
      first,
    ).all()
  ).results;
  const losses = (
    await q(`SELECT min(CASE WHEN amount<0 THEN id END) id,source_type,source_id,period_key,note,min(created_at) stamp,sum(amount) net FROM point_ledger
 WHERE parent_id=? AND child_id=? AND source_type IN ('criticism','task_required_penalty') AND revoked_at IS NULL
 GROUP BY source_type,source_id,period_key,CASE WHEN source_type='criticism' THEN id END HAVING sum(amount)<0`).all()
  ).results;
  const days = Array.from({ length: 60 }, (_, i) => {
    const date = dateBack(day, i),
      log = s.days[date];
    const accepted = submissions.filter((x) => x.day === date && x.status === "approved").length;
    const missed = makeups.filter((x) => x.day === date && x.status === "approved").length;
    const issues = new Map(
      losses
        .filter((x) => periodKey("daily", x.stamp, offset) === date)
        .map((x) => [
          (x.source_type === "criticism" ? "feedback:" : "task:") + (x.source_id || x.note),
          x.id,
        ]),
    );
    submissions
      .filter((x) => x.day === date && x.status === "rejected")
      .forEach((x) => issues.set("task:" + x.task_id, x.id));
    const reasons = [];
    for (const [key, id] of issues) {
      const plan = s.plans.find((x) => x.source === id && x.source && !x.disputed && x.state !== "已核对");
      if (plan) reasons.push({ key, reason: plan.reason, topic: plan.topic });
    }
    return {
      date,
      reviewed: reasons.length,
      reasons,
      opportunities: [...new Set(submissions.filter((x) => x.day === date).map((x) => "task:" + x.task_id))],
      leave: leave.has(date),
      observed: !!(
        issues.size ||
        log?.planned ||
        submissions.some((x) => x.day === date) ||
        Object.keys(log?.marks || {}).length
      ),
      count: log?.count,
      start: log?.start,
      finish: log?.finish,
      close: !!log?.close,
      accepted,
      missed,
      issues: [...issues.keys()],
    };
  });
  return days;
}

// Invalidate the same day's self-check, including the parent confirmation, inside the review transaction.
export async function reopenGrowth(env, sub) {
  const q = bind(env, sub.parent_id, sub.child_id);
  const meta = await q(
    "SELECT day,makeup FROM growth_submissions WHERE parent_id=? AND child_id=? AND submission=?",
    sub.id,
  ).first();
  if (!meta || meta.makeup || meta.day !== periodKey("daily", nowIso(), await timezoneOffsetMinutes(env)))
    return;
  const s = await profile(q),
    d = s.days[meta.day];
  if (!d?.close) return;
  d.close = false;
  delete d.count;
  delete d.auto;
  await save(q, s);
}
