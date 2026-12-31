import { nextPeriodReset, periodKey, reportWindowRange } from "../../../src/lib/domain.js";
import { ensureColumn, id, normalizeCompletionStandards, notify, nowIso, oncePerDb, timezoneOffsetMinutes } from "../utils.js";

async function ensureTaskSetSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_sets (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon_type TEXT NOT NULL DEFAULT 'emoji',
  icon_value TEXT NOT NULL DEFAULT '🧩',
  is_active INTEGER NOT NULL DEFAULT 1,
  settlement_mode TEXT NOT NULL DEFAULT 'window',
  window_type TEXT NOT NULL DEFAULT 'daily',
  window_start TEXT,
  window_end TEXT,
  window_weekdays TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  bonus_points INTEGER NOT NULL DEFAULT 0,
  recurrence_started_at TEXT,
  recurrence_stopped_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "task_sets", "settlement_mode", "settlement_mode TEXT NOT NULL DEFAULT 'window'");
    await ensureColumn(env, "task_sets", "window_type", "window_type TEXT NOT NULL DEFAULT 'daily'");
    await ensureColumn(env, "task_sets", "window_start", "window_start TEXT");
    await ensureColumn(env, "task_sets", "window_end", "window_end TEXT");
    await ensureColumn(env, "task_sets", "window_weekdays", "window_weekdays TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]'");
    await ensureColumn(env, "task_sets", "bonus_points", "bonus_points INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "task_sets", "recurrence_started_at", "recurrence_started_at TEXT");
    await ensureColumn(env, "task_sets", "recurrence_stopped_at", "recurrence_stopped_at TEXT");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_set_members (
  task_set_id TEXT NOT NULL REFERENCES task_sets(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (task_set_id, task_id),
  UNIQUE(task_id)
)`).run();
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_set_settlements (
  id TEXT PRIMARY KEY,
  task_set_id TEXT NOT NULL REFERENCES task_sets(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  parent_id TEXT NOT NULL REFERENCES users(id),
  round_number INTEGER NOT NULL DEFAULT 1,
  total_points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'settled',
  cycle_key TEXT,
  cycle_start_at TEXT,
  cycle_end_at TEXT,
  resolved_at TEXT,
  resolved_by_type TEXT,
  resolved_by_id TEXT,
  resolved_by_label TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "task_set_settlements", "status", "status TEXT NOT NULL DEFAULT 'settled'");
    await ensureColumn(env, "task_set_settlements", "cycle_key", "cycle_key TEXT");
    await ensureColumn(env, "task_set_settlements", "cycle_start_at", "cycle_start_at TEXT");
    await ensureColumn(env, "task_set_settlements", "cycle_end_at", "cycle_end_at TEXT");
    await ensureColumn(env, "task_set_settlements", "resolved_at", "resolved_at TEXT");
    await ensureColumn(env, "task_set_settlements", "resolved_by_type", "resolved_by_type TEXT");
    await ensureColumn(env, "task_set_settlements", "resolved_by_id", "resolved_by_id TEXT");
    await ensureColumn(env, "task_set_settlements", "resolved_by_label", "resolved_by_label TEXT");
    await ensureColumn(env, "task_submissions", "task_set_id", "task_set_id TEXT REFERENCES task_sets(id)");
    await ensureColumn(env, "task_submissions", "approved_points", "approved_points INTEGER");
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_sets_parent ON task_sets(parent_id, is_active, deleted_at, created_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_set_members_set ON task_set_members(task_set_id, sort_order)").run();
    await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_task_set_settlements_cycle ON task_set_settlements(task_set_id, child_id, cycle_key) WHERE cycle_key IS NOT NULL").run();
}

export function ensureTaskSetSchema(env) {
    return oncePerDb(env, "task-set-schema", () => ensureTaskSetSchemaNow(env));
}

export function taskSetWindowInput(input, tasks) {
    const windowType = ["daily", "weekly", "monthly"].includes(input.windowType ?? input.window_type)
        ? (input.windowType ?? input.window_type)
        : "daily";
    const allowed = windowType === "daily" ? ["daily"] : windowType === "weekly" ? ["daily", "weekly"] : ["daily", "weekly", "monthly"];
    if (tasks.some((task) => !allowed.includes(task.period))) {
        const label = windowType === "daily" ? "每日" : windowType === "weekly" ? "每周" : "每月";
        return { error: `${label}任务集不能包含该周期的任务` };
    }
    const rawBonus = input.bonusPoints ?? input.bonus_points ?? 0;
    const bonusPoints = Number(rawBonus);
    if (!Number.isInteger(bonusPoints) || bonusPoints < 0 || bonusPoints > 999999) {
        return { error: "集齐额外奖励分必须为 0–999999 的整数" };
    }
    return {
        settlementMode: "window",
        windowType,
        bonusPoints,
        windowWeekdays: [0, 1, 2, 3, 4, 5, 6]
    };
}

function taskPointsRange(task) {
    if (task.grading_mode === "completion") {
        let standards = [];
        try {
            standards = normalizeCompletionStandards(JSON.parse(task.completion_standards_json || "[]"));
        } catch {}
        const pts = standards.map((item) => Number(item.points || 0));
        if (pts.length) return { min: Math.min(...pts), max: Math.max(...pts) };
    }
    const value = Math.max(0, Number(task.points || 0));
    return { min: value, max: value };
}

export async function taskSetEligibleChildIds(env, parentId, taskIds) {
    if (!taskIds.length) return [];
    const placeholders = taskIds.map(() => "?").join(",");
    const rows = (await env.DB.prepare(`SELECT ta.child_id
FROM task_assignees ta
JOIN tasks t ON t.id=ta.task_id
JOIN children c ON c.id=ta.child_id
WHERE t.parent_id=? AND c.parent_id=? AND c.deleted_at IS NULL AND ta.task_id IN (${placeholders})
GROUP BY ta.child_id
HAVING COUNT(DISTINCT ta.task_id)=?`)
        .bind(parentId, parentId, ...taskIds, taskIds.length)
        .all()).results;
    return rows.map((row) => row.child_id);
}

export async function listTaskSets(env, parentId) {
    await ensureTaskSetSchema(env);
    const sets = (await env.DB.prepare(`SELECT * FROM task_sets
WHERE parent_id=? AND deleted_at IS NULL AND settlement_mode='window' AND window_type IN ('daily','weekly','monthly')
ORDER BY is_active DESC, created_at DESC`).bind(parentId).all()).results;
    if (!sets.length) return [];
    const setIds = sets.map((s) => s.id);
    const placeholders = setIds.map(() => "?").join(",");
    const memberRows = (await env.DB.prepare(`SELECT m.task_set_id, m.task_id, m.sort_order,
  t.title, t.period, t.points, t.grading_mode, t.completion_standards_json, t.is_required, t.required_count, t.is_active, t.deleted_at
FROM task_set_members m
JOIN tasks t ON t.id=m.task_id
WHERE m.task_set_id IN (${placeholders})
ORDER BY m.sort_order ASC`).bind(...setIds).all()).results;
    const allTaskIds = [...new Set(memberRows.map((row) => row.task_id))];
    const assigneeMap = new Map();
    if (allTaskIds.length) {
        const tp = allTaskIds.map(() => "?").join(",");
        const assigneeRows = (await env.DB.prepare(`SELECT ta.task_id, ta.child_id
FROM task_assignees ta
JOIN children c ON c.id=ta.child_id
WHERE c.parent_id=? AND c.deleted_at IS NULL AND ta.task_id IN (${tp})`)
            .bind(parentId, ...allTaskIds).all()).results;
        for (const row of assigneeRows) {
            const list = assigneeMap.get(row.task_id) || [];
            list.push(row.child_id);
            assigneeMap.set(row.task_id, list);
        }
    }
    const membersBySet = new Map();
    for (const row of memberRows) {
        if (row.deleted_at) continue;
        const list = membersBySet.get(row.task_set_id) || [];
        list.push(row);
        membersBySet.set(row.task_set_id, list);
    }
    return sets.map((set) => {
        const members = membersBySet.get(set.id) || [];
        const taskIds = members.map((m) => m.task_id);
        let eligible = null;
        for (const taskId of taskIds) {
            const kids = new Set(assigneeMap.get(taskId) || []);
            eligible = eligible === null ? kids : new Set([...eligible].filter((cid) => kids.has(cid)));
        }
        const bonusPoints = Math.max(0, Number(set.bonus_points || 0));
        const baseMin = members.reduce((sum, m) => sum + taskPointsRange(m).min, 0);
        const baseMax = members.reduce((sum, m) => sum + taskPointsRange(m).max, 0);
        return {
            ...set,
            windowType: set.window_type || "daily",
            settlementMode: "window",
            bonusPoints,
            taskIds,
            members,
            eligibleChildIds: eligible ? [...eligible] : [],
            minPoints: baseMin + bonusPoints,
            maxPoints: baseMax + bonusPoints,
            baseMinPoints: baseMin,
            baseMaxPoints: baseMax
        };
    });
}

function memberRequiredCount(member) {
    return Number(member.is_required || 0) === 1 ? Math.max(1, Number(member.required_count || 1)) : 1;
}

export async function taskSetForSubmission(env, parentId, childId, taskId) {
    await ensureTaskSetSchema(env);
    const set = await env.DB.prepare(`SELECT ts.*
FROM task_set_members m
JOIN task_sets ts ON ts.id=m.task_set_id
WHERE m.task_id=? AND ts.parent_id=? AND ts.deleted_at IS NULL AND ts.is_active=1
  AND ts.settlement_mode='window' AND ts.window_type IN ('daily','weekly','monthly')
LIMIT 1`).bind(taskId, parentId).first();
    if (!set) return null;
    const members = (await env.DB.prepare("SELECT task_id FROM task_set_members WHERE task_set_id=?").bind(set.id).all()).results;
    const eligible = await taskSetEligibleChildIds(env, parentId, members.map((m) => m.task_id));
    return eligible.includes(childId) ? set : null;
}

export async function childTaskSetsWithProgress(env, sets, child, offset, at = nowIso()) {
    const activeSets = sets.filter((set) => Number(set.is_active || 0) === 1 && set.eligibleChildIds.includes(child.id) && set.members.length > 0);
    if (!activeSets.length) return [];
    const results = [];
    for (const set of activeSets) {
        const windowType = set.windowType || "daily";
        const range = reportWindowRange(windowType, at, offset);
        const cycleKey = periodKey(windowType, at, offset);
        const taskIds = set.taskIds;
        const tp = taskIds.map(() => "?").join(",");
        const subRows = (await env.DB.prepare(`SELECT task_id, status, COUNT(*) cnt
FROM task_submissions
WHERE child_id=? AND parent_id=? AND task_id IN (${tp})
  AND datetime(submitted_at)>=datetime(?) AND datetime(submitted_at)<datetime(?)
  AND status IN ('approved', 'pending')
GROUP BY task_id, status`).bind(child.id, child.parent_id, ...taskIds, range.start, range.end).all()).results;
        const approvedMap = new Map();
        const pendingMap = new Map();
        for (const row of subRows) {
            if (row.status === "approved") approvedMap.set(row.task_id, Number(row.cnt || 0));
            if (row.status === "pending") pendingMap.set(row.task_id, Number(row.cnt || 0));
        }
        const settledRow = await env.DB.prepare("SELECT id, total_points FROM task_set_settlements WHERE task_set_id=? AND child_id=? AND cycle_key=? LIMIT 1")
            .bind(set.id, child.id, cycleKey).first();
        let completedMembers = 0;
        const memberProgress = set.members.map((member) => {
            const target = memberRequiredCount(member);
            const approved = approvedMap.get(member.task_id) || 0;
            const pending = pendingMap.get(member.task_id) || 0;
            const done = approved >= target;
            if (done) completedMembers++;
            return { taskId: member.task_id, title: member.title, target, approved, pending, done };
        });
        results.push({
            ...set,
            progress: {
                cycleKey,
                completed: completedMembers,
                total: set.members.length,
                allCompleted: completedMembers >= set.members.length,
                bonusAwarded: Boolean(settledRow),
                bonusPoints: Number(set.bonusPoints || 0),
                nextResetAt: nextPeriodReset(windowType, at, offset),
                members: memberProgress
            }
        });
    }
    return results;
}

export async function awardTaskSetBonusIfReady(env, submission, audit) {
    await ensureTaskSetSchema(env);
    const set = await env.DB.prepare(`SELECT ts.*
FROM task_set_members m
JOIN task_sets ts ON ts.id=m.task_set_id
WHERE m.task_id=? AND ts.parent_id=? AND ts.deleted_at IS NULL AND ts.is_active=1
  AND ts.settlement_mode='window' AND ts.window_type IN ('daily','weekly','monthly')
LIMIT 1`).bind(submission.task_id, submission.parent_id).first();
    if (!set) return null;
    const members = (await env.DB.prepare(`SELECT m.task_id, t.is_required, t.required_count
FROM task_set_members m
JOIN tasks t ON t.id=m.task_id
WHERE m.task_set_id=? AND t.deleted_at IS NULL AND t.is_active=1`).bind(set.id).all()).results;
    if (!members.length) return null;
    const eligible = await taskSetEligibleChildIds(env, submission.parent_id, members.map((m) => m.task_id));
    if (!eligible.includes(submission.child_id)) return null;
    const offset = await timezoneOffsetMinutes(env);
    const windowType = set.window_type || "daily";
    const anchor = submission.submitted_at || nowIso();
    const range = reportWindowRange(windowType, anchor, offset);
    const cycleKey = periodKey(windowType, anchor, offset);
    const existing = await env.DB.prepare("SELECT id FROM task_set_settlements WHERE task_set_id=? AND child_id=? AND cycle_key=? LIMIT 1")
        .bind(set.id, submission.child_id, cycleKey).first();
    if (existing) return null;
    const taskIds = members.map((m) => m.task_id);
    const tp = taskIds.map(() => "?").join(",");
    const approvedRows = (await env.DB.prepare(`SELECT task_id, COUNT(*) cnt
FROM task_submissions
WHERE child_id=? AND parent_id=? AND task_id IN (${tp})
  AND status='approved'
  AND datetime(submitted_at)>=datetime(?) AND datetime(submitted_at)<datetime(?)
GROUP BY task_id`).bind(submission.child_id, submission.parent_id, ...taskIds, range.start, range.end).all()).results;
    const approvedMap = new Map(approvedRows.map((row) => [row.task_id, Number(row.cnt || 0)]));
    const allMet = members.every((member) => (approvedMap.get(member.task_id) || 0) >= memberRequiredCount(member));
    if (!allMet) return null;
    const maxRound = await env.DB.prepare("SELECT COALESCE(MAX(round_number), 0) v FROM task_set_settlements WHERE task_set_id=? AND child_id=?")
        .bind(set.id, submission.child_id).first();
    const nextRound = Number(maxRound?.v || 0) + 1;
    const bonus = Math.max(0, Number(set.bonus_points || 0));
    const settlementId = id();
    const now = nowIso();
    const inserted = await env.DB.prepare(`INSERT OR IGNORE INTO task_set_settlements
(id, task_set_id, child_id, parent_id, round_number, total_points, status, cycle_key, cycle_start_at, cycle_end_at, resolved_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, 'settled', ?, ?, ?, ?, ?)`)
        .bind(settlementId, set.id, submission.child_id, submission.parent_id, nextRound, bonus, cycleKey, range.start, range.end, now, now)
        .run();
    if (!inserted.meta.changes) return null;
    if (bonus > 0) {
        await env.DB.prepare(`INSERT INTO point_ledger
(id, child_id, parent_id, amount, source_type, source_id, period_key, note, actor_type, actor_id, actor_label_snapshot, created_at)
VALUES (?, ?, ?, ?, 'task_set', ?, ?, ?, ?, ?, ?, ?)`)
            .bind(id(), submission.child_id, submission.parent_id, bonus, settlementId, cycleKey, `完成任务集「${set.title}」满额奖励`, audit?.type || "system", audit?.id || "", audit?.label || "", now)
            .run();
    }
    await notify(env, {
        recipientType: "child",
        recipientId: submission.child_id,
        actorType: audit?.type || "system",
        actorId: audit?.id || null,
        actorLabel: audit?.label || "",
        title: `任务集「${set.title}」已达成`,
        body: bonus > 0 ? `已完成本周期全部成员任务，额外获得 +${bonus} 积分奖励！` : "已完成本周期全部成员任务，继续加油！",
        eventType: "task_set_completed",
        relatedType: "task_set_settlement",
        relatedId: settlementId
    });
    return { settlementId, bonusPoints: bonus, cycleKey };
}

export async function settleTaskSetWindows() {
    return { settled: 0, awaiting: 0 };
}
