import { ensureRedemptionAmountSchema } from "../utils.js";
import { leaveDays } from "../leave.js";
import { rotations,onDuty } from "../rotation.js";
import { ensureTrial, familyGoal, weeklyProgress } from "../trial.js";
import { isWeekdayAllowed, nextPeriodReset, normalizeWeekdays, periodKey, taskSubmissionDeadlineState } from "../../../src/lib/domain.js";
import { ok, fail, body, id, nowIso, requireRole, timezoneOffsetMinutes, localTimeText, childUsageForPeriod, childUsageCountsForPeriods, childLatestTaskStatuses, rewardLockedByAchievement, lockedRewardIdsByAchievement, missingRewardTasks, balance, frozenPointsForChild, recalcAchievements, notify, settleExpiredCriticismFreezes, settleRequiredTaskPenalties, activeRemedyCriticisms, activeRequiredPenaltyRemedies, ensureChildScheduleSchema, ensureChildTaskWallOrderSchema, sanitizeSchedulePlanHtml, ensureAchievementSchema, ensureRequiredTaskSchema, childDailyReview, childDailyReviewRequired, acknowledgeChildDailyReview, ensureTaskSetSchema, taskSetForSubmission, listTaskSets, childTaskSetsWithProgress } from "../utils.js";
import { loadAiGreetingSnapshot } from "../ai/index.js";

export async function handleChildRoutes(path, method, request, env, actor, ctx) {
    const run = () => handleChildRoutesInner(path, method, request, env, actor, ctx);
    if (!["GET", "HEAD"].includes(method) && /^\/(task-submissions|reward-redemptions|child-schedule|child-achievements)(\/|$)/.test(path)) {
        try {
            return await env.DB.transaction(async () => {
                const result = await run();
                if (result instanceof Response && !result.ok) throw result;
                return result;
            });
        } catch (error) {
            if (error instanceof Response) return error;
            throw error;
        }
    }
    return run();
}
async function handleChildRoutesInner(path, method, request, env, actor, ctx) {
    if (path === "/child-daily-review/acknowledge" && method === "PATCH") {
        const a = requireRole(actor, ["child"]);
        const input = await body(request);
        const result = await acknowledgeChildDailyReview(env, a.id, await timezoneOffsetMinutes(env), input.reviewDate);
        if (result.status === "invalid")
            return fail("DAILY_REVIEW_NOT_FOUND", "昨日回顾不存在或已过期", 404);
        if (result.status === "countdown")
            return fail("DAILY_REVIEW_COUNTDOWN", "请等待倒计时结束后再签收", 409);
        return ok(true);
    }
    if (path === "/child-progress" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        const taskId = new URL(request.url).searchParams.get("taskId");
        const task = await env.DB.prepare(`SELECT t.id FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id
            WHERE ta.child_id=? AND t.parent_id=? AND t.id=? AND t.is_active=1 AND t.deleted_at IS NULL`)
            .bind(a.id,a.parent_id,taskId).first();
        if (!task) return fail("NOT_ASSIGNED","任务不可用",404);
        return ok(await weeklyProgress(env,a,taskId,await timezoneOffsetMinutes(env)));
    }
    if ((path === "/task-submissions" || path === "/task-submissions/help") && method === "POST") {
        const a = requireRole(actor, ["child"]);
        await Promise.all([ensureRequiredTaskSchema(env), ensureTaskSetSchema(env)]);
        const input = await body(request);
        if (typeof input?.taskId !== "string") return fail("INVALID_TASK","请选择任务");
        const task = await env.DB.prepare("SELECT t.* FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id WHERE t.id=? AND ta.child_id=? AND t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL")
            .bind(input.taskId, a.id, a.parent_id)
            .first();
        if (!task)
            return fail("NOT_ASSIGNED", "任务不存在或未分配给当前孩子", 404);
        await ensureTrial(env);
        const submittedAt = nowIso();
        const canAct=async()=>onDuty(await rotations(env,a.parent_id,task.id),task,a.id,periodKey(task.period,submittedAt,await timezoneOffsetMinutes(env)));
        if (path === "/task-submissions/help") {
            if(!await canAct())return fail("NOT_ASSIGNED","本期未轮到你",409);
            if (!["看不懂步骤","缺少物品","需要一起做"].includes(input.reason)) return fail("INVALID_REASON","请选择求助原因");
            const existing = await env.DB.prepare("SELECT acknowledged_at FROM task_help WHERE parent_id=? AND child_id=? AND task_id=?")
                .bind(a.parent_id,a.id,task.id).first();
            if (existing && !existing.acknowledged_at) return ok(true);
            const helpId = id();
            await env.DB.prepare(`INSERT INTO task_help(id,parent_id,child_id,task_id,reason,created_at) VALUES(?,?,?,?,?,?)
                ON CONFLICT(parent_id,child_id,task_id) DO UPDATE SET id=excluded.id,reason=excluded.reason,created_at=excluded.created_at,acknowledged_at=NULL`)
                .bind(helpId,a.parent_id,a.id,task.id,input.reason,submittedAt).run();
            await notify(env,{ recipientType:"user",recipientId:a.parent_id,actorType:"child",actorId:a.id,
                title:"孩子需要帮忙",body:a.displayName+" · "+task.title+" · "+input.reason,
                eventType:"help_requested",relatedType:"task_help",relatedId:helpId });
            return ok(true);
        }
        if (input.token !== undefined) {
            if (typeof input.token !== "string" || !/^[a-f0-9-]{32,36}$/i.test(input.token)) return fail("INVALID_TOKEN","无效的提交标识");
            const prior = await env.DB.prepare("SELECT task_id FROM submission_requests WHERE parent_id=? AND child_id=? AND token=?")
                .bind(a.parent_id,a.id,input.token).first();
            if (prior) return prior.task_id===task.id ? ok(true) : fail("REQUEST_CONFLICT","提交标识已使用",409);
            await env.DB.prepare("INSERT INTO submission_requests(parent_id,child_id,token,task_id) VALUES(?,?,?,?)")
                .bind(a.parent_id,a.id,input.token,task.id).run();
        }
        const offset = await timezoneOffsetMinutes(env);
        if((await leaveDays(env,a.parent_id,a.id)).has(periodKey("daily",submittedAt,offset)))return fail("ON_LEAVE","今天请假，暂停提交",409);
        const pkey = periodKey(task.period, submittedAt, offset);
        if(!await canAct())return fail("NOT_ASSIGNED","本期未轮到你",409);
        const deadlineExempted = await env.DB.prepare("SELECT 1 FROM task_submission_deadline_exemptions WHERE task_id=? AND child_id=? AND parent_id=? AND period_key=?")
            .bind(task.id, a.id, a.parent_id, pkey)
            .first();
        if (taskSubmissionDeadlineState(task.period, task.submission_deadline_json, submittedAt, offset).locked && !deadlineExempted)
            return fail("TASK_SUBMISSION_DEADLINE_EXCEEDED", "已超过任务提交截止时间", 409);
        if (!isWeekdayAllowed(task.enabled_weekdays, submittedAt, offset))
            return fail("TASK_NOT_ENABLED_TODAY", "该任务今天未启用", 409);
        const used = await childUsageForPeriod(env, "task_submissions", "task_id", task.id, a.id, pkey, ["pending", "approved"]);
        if (used >= Number(task.limit_count || 1))
            return fail("LIMIT_REACHED", "已达到本周期提交次数限制", 409);
        const submissionId = id();
        const taskSet = await taskSetForSubmission(env, a.parent_id, a.id, task.id, submittedAt);
        await env.DB.prepare("INSERT INTO task_submissions (id, task_id, child_id, parent_id, period_key, submitted_at, status, task_set_id) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)")
            .bind(submissionId, task.id, a.id, a.parent_id, pkey, submittedAt, taskSet?.id || null)
            .run();
        await notify(env, {
            recipientType: "user",
            recipientId: a.parent_id,
            actorType: "child",
            actorId: a.id,
            title: "有新的任务待审核",
            body: `${a.displayName} 提交了「${task.title}」${taskSet ? `（任务集：${taskSet.title}）` : ""}。`,
            eventType: "task_submitted",
            relatedType: "task_submission",
            relatedId: submissionId
        });
        return ok(true);
    }
    if (path === "/reward-redemptions" && method === "POST") {
        const a = requireRole(actor, ["child"]);
        await settleExpiredCriticismFreezes(env);
        const input = await body(request);
        const reward = await env.DB.prepare("SELECT r.* FROM rewards r JOIN reward_assignees ra ON ra.reward_id=r.id WHERE r.id=? AND ra.child_id=? AND r.parent_id=? AND r.is_active=1 AND r.deleted_at IS NULL")
            .bind(input.rewardId, a.id, a.parent_id)
            .first();
        if (!reward)
            return fail("NOT_ASSIGNED", "奖励不存在或未分配给当前孩子", 404);
        if ((await balance(env, a.id)) < Number(reward.cost_points))
            return fail("LOW_BALANCE", "积分不足", 409);
        if (await rewardLockedByAchievement(env, reward.id, a.id))
            return fail("REWARD_LOCKED", "该奖励需要先解锁对应成就称号", 409);
        if (reward.stock !== null) {
            const used = Number((await env.DB.prepare("SELECT COUNT(*) v FROM reward_redemptions WHERE reward_id=? AND status IN ('pending','redeemed')").bind(reward.id).first())?.v || 0);
            if (used >= Number(reward.stock))
                return fail("OUT_OF_STOCK", "奖励库存不足", 409);
        }
        const requestedAt = nowIso();
        const offset = await timezoneOffsetMinutes(env);
        const pkey = periodKey(reward.limit_period, requestedAt, offset);
        const unmet = (await missingRewardTasks(env, [reward.id], a, offset, requestedAt)).get(reward.id) || [];
        if (unmet.length)
            return fail("PREREQUISITE_NOT_MET", `前置任务未完成：${unmet.map((item) => `${item.title} ${item.completed}/${item.required_count}`).join("；")}`, 409);
        if (reward.limit_period !== "none" && reward.limit_count !== null) {
            const count = await childUsageForPeriod(env, "reward_redemptions", "reward_id", reward.id, a.id, pkey, ["pending", "redeemed"]);
            if (count >= Number(reward.limit_count))
                return fail("LIMIT_REACHED", "已达到本周期兑换次数限制", 409);
        }
        await ensureRedemptionAmountSchema(env);
        const redemptionId = id();
        const ledgerId = id();
        await env.DB.batch([
            env.DB.prepare("INSERT INTO reward_redemptions (id, reward_id, child_id, parent_id, period_key, requested_at, status, charged_points) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)")
                .bind(redemptionId, reward.id, a.id, a.parent_id, pkey, requestedAt, Number(reward.cost_points)),
            env.DB.prepare("INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note) VALUES (?, ?, ?, ?, 'reward', ?, ?, ?)")
                .bind(ledgerId, a.id, a.parent_id, -Number(reward.cost_points), redemptionId, pkey, "兑换奖励")
        ]);
        await recalcAchievements(env, a.parent_id, a.id);
        await notify(env, {
            recipientType: "user",
            recipientId: a.parent_id,
            actorType: "child",
            actorId: a.id,
            title: "有新的奖励待核销",
            body: `${a.displayName} 兑换了「${reward.title}」。`,
            eventType: "reward_requested",
            relatedType: "reward_redemption",
            relatedId: redemptionId
        });
        return ok(true);
    }
    const childPin = path.match(/^\/child-pins\/(task|reward)$/);
    if (childPin && method === "PATCH") {
        const a = requireRole(actor, ["child"]);
        const input = await body(request);
        const itemType = childPin[1];
        const itemId = input.itemId === null ? null : String(input.itemId || "").trim();
        if (!itemId) {
            await env.DB.prepare("DELETE FROM child_pins WHERE child_id=? AND item_type=?").bind(a.id, itemType).run();
            return ok({ itemType, itemId: null });
        }
        const found = itemType === "task"
            ? await env.DB.prepare("SELECT t.id FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id WHERE t.id=? AND ta.child_id=? AND t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL").bind(itemId, a.id, a.parent_id).first()
            : await env.DB.prepare("SELECT r.id FROM rewards r JOIN reward_assignees ra ON ra.reward_id=r.id WHERE r.id=? AND ra.child_id=? AND r.parent_id=? AND r.is_active=1 AND r.deleted_at IS NULL").bind(itemId, a.id, a.parent_id).first();
        if (!found)
            return fail("NOT_ASSIGNED", itemType === "task" ? "任务不存在或未分配给当前孩子" : "奖励不存在或未分配给当前孩子", 404);
        const now = nowIso();
        await env.DB.prepare(`INSERT INTO child_pins (child_id, item_type, item_id, created_at, updated_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(child_id, item_type) DO UPDATE SET item_id=excluded.item_id, updated_at=excluded.updated_at`)
            .bind(a.id, itemType, itemId, now, now)
            .run();
        return ok({ itemType, itemId });
    }
    if (path === "/warehouse" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        await ensureRedemptionAmountSchema(env);
        return ok((await env.DB.prepare(`SELECT rr.*, r.title, r.description, r.icon_type, r.icon_value, rr.charged_points AS cost_points, r.redeem_weekdays
FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id
WHERE rr.parent_id=? AND r.parent_id=rr.parent_id AND rr.child_id=? AND rr.status IN ('pending','redeemed') AND rr.hidden_from_child_at IS NULL
ORDER BY rr.requested_at DESC`).bind(a.parent_id,a.id).all()).results);
    }
    if (path === "/warehouse/achievements" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        await Promise.all([ensureAchievementSchema(env), ensureRequiredTaskSchema(env)]);
        return ok((await env.DB.prepare(`SELECT a.*, ca.unlocked_at, ca.hidden_from_child_at
FROM child_achievements ca JOIN achievements a ON a.id=ca.achievement_id
WHERE ca.child_id=? AND ca.hidden_from_child_at IS NOT NULL
ORDER BY ca.unlocked_at DESC`).bind(a.id).all()).results);
    }
    const achievementVisibility = path.match(/^\/child-achievements\/([^/]+)\/visibility$/);
    if (achievementVisibility && method === "PATCH") {
        const a = requireRole(actor, ["child"]);
        await ensureAchievementSchema(env);
        const input = await body(request);
        const row = await env.DB.prepare("SELECT achievement_id, hidden_from_child_at FROM child_achievements WHERE child_id=? AND achievement_id=?")
            .bind(a.id, achievementVisibility[1])
            .first();
        if (!row) return fail("NOT_FOUND", "成就称号不存在", 404);
        if (!input.hidden && row.hidden_from_child_at !== null) {
            const displayed = await env.DB.prepare("SELECT COUNT(*) count FROM child_achievements WHERE child_id=? AND hidden_from_child_at IS NULL")
                .bind(a.id)
                .first();
            if (Number(displayed?.count || 0) >= 3)
                return fail("ACHIEVEMENT_DISPLAY_LIMIT", "最多展示 3 个成就，请先隐藏一个", 409);
        }
        await env.DB.prepare("UPDATE child_achievements SET hidden_from_child_at=? WHERE child_id=? AND achievement_id=?")
            .bind(input.hidden ? nowIso() : null, a.id, achievementVisibility[1])
            .run();
        return ok(true);
    }
    if (path === "/warehouse/clear-redeemed" && method === "PATCH") {
        const a = requireRole(actor, ["child"]);
        await env.DB.prepare("UPDATE reward_redemptions SET hidden_from_child_at=? WHERE child_id=? AND status='redeemed' AND hidden_from_child_at IS NULL")
            .bind(nowIso(), a.id)
            .run();
        return ok(true);
    }
    if (path === "/child-task-wall-order" && method === "PATCH") {
        const a = requireRole(actor, ["child"]);
        await ensureChildTaskWallOrderSchema(env);
        const input = await body(request);
        if (!Array.isArray(input.taskIds)) return fail("BAD_REQUEST", "任务排序格式无效", 400);
        const taskIds = input.taskIds.map((value) => String(value || "").trim());
        if (taskIds.some((value) => !value) || new Set(taskIds).size !== taskIds.length)
            return fail("BAD_REQUEST", "任务排序包含重复或无效任务", 400);
        const rows = (await env.DB.prepare("SELECT t.id, t.is_required, wall.sort_order FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id LEFT JOIN child_task_wall_orders wall ON wall.child_id=ta.child_id AND wall.task_id=t.id WHERE ta.child_id=? AND t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL ORDER BY t.is_required DESC, CASE WHEN wall.sort_order IS NULL THEN 1 ELSE 0 END, wall.sort_order, t.created_at DESC").bind(a.id, a.parent_id).all()).results;
        const byId = new Map(rows.map((row) => [row.id, row]));
        if (taskIds.some((taskId) => !byId.has(taskId))) return fail("NOT_ASSIGNED", "任务不存在或未分配给当前孩子", 404);
        const requested = new Set(taskIds);
        const normalized = [
            ...taskIds.filter((taskId) => Number(byId.get(taskId).is_required) !== 0),
            ...taskIds.filter((taskId) => Number(byId.get(taskId).is_required) === 0)
        ];
        let index = 0;
        const merged = rows.map((row) => requested.has(row.id) ? normalized[index++] : row.id);
        const updatedAt = nowIso();
        await env.DB.transaction(async () => {
            for (let sortOrder = 0; sortOrder < merged.length; sortOrder++)
                await env.DB.prepare("INSERT INTO child_task_wall_orders (child_id, task_id, sort_order, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(child_id, task_id) DO UPDATE SET sort_order=excluded.sort_order, updated_at=excluded.updated_at")
                    .bind(a.id, merged[sortOrder], sortOrder, updatedAt).run();
        });
        return ok({ taskIds: merged });
    }
    if (path === "/dashboard/child-summary" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        await settleExpiredCriticismFreezes(env);
        const offset = await timezoneOffsetMinutes(env);
        const childRow = await env.DB.prepare("SELECT id, parent_id, display_name, ai_enabled, gender, birth_date FROM children WHERE id=?")
            .bind(a.id)
            .first();
        if (!childRow)
            return fail("NOT_FOUND", "孩子账号不存在", 404);
        const snapshot = await loadAiGreetingSnapshot(env, childRow, offset);
        return ok({
            balance: await balance(env, a.id),
            frozenPoints: await frozenPointsForChild(env, a.id),
            aiGreeting: snapshot.greeting,
            aiGreetingDate: snapshot.greetingDate,
            aiRefreshPending: snapshot.aiRefreshPending,
            child: a
        });
    }
    if (path === "/dashboard/child" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        await Promise.all([ensureAchievementSchema(env), ensureTaskSetSchema(env), ensureChildTaskWallOrderSchema(env)]);
        await settleExpiredCriticismFreezes(env);
        const offset = await timezoneOffsetMinutes(env);
        const reviewAt = nowIso();
        const dailyReviewEntry = new URL(request.url).searchParams.get("dailyReviewEntry") === "1";
        const dailyReviewRequired = await childDailyReviewRequired(env, a.id, offset, reviewAt);
        if (dailyReviewRequired)
            await settleRequiredTaskPenalties(env, reviewAt, a.id);
        const pins = (await env.DB.prepare("SELECT item_type, item_id FROM child_pins WHERE child_id=?").bind(a.id).all()).results;
        const pinnedTaskId = pins.find((pin) => pin.item_type === "task")?.item_id || null;
        const pinnedRewardId = pins.find((pin) => pin.item_type === "reward")?.item_id || null;
        const currentTasks = await env.DB.prepare("SELECT t.*, tc.name category_name, tc.icon_type category_icon_type, tc.icon_value category_icon_value, wall.sort_order wall_sort_order FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id LEFT JOIN child_task_wall_orders wall ON wall.child_id=ta.child_id AND wall.task_id=t.id JOIN task_categories tc ON tc.id=t.category_id WHERE ta.child_id=? AND t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL ORDER BY tc.name, t.created_at DESC")
            .bind(a.id, a.parent_id)
            .all();
        const days=await leaveDays(env,a.parent_id,a.id);
        const onLeave=days.has(periodKey("daily",undefined,offset));
        const rules=await rotations(env,a.parent_id);
        const enabledTasks = currentTasks.results.filter(task=>isWeekdayAllowed(task.enabled_weekdays,undefined,offset)
            && onDuty(rules,task,a.id,periodKey(task.period,undefined,offset)));
        const taskPeriods = enabledTasks.map((task) => ({ itemId: task.id, periodKey: periodKey(task.period, undefined, offset) }));
        const periodKeys = [...new Set(taskPeriods.map((task) => task.periodKey))];
        const [taskUsageCounts, taskStatuses, exemptionRows, deadlineExemptionRows] = await Promise.all([
            childUsageCountsForPeriods(env, "task_submissions", "task_id", a.id, taskPeriods, ["pending", "approved"]),
            childLatestTaskStatuses(env, a.id, taskPeriods),
            periodKeys.length
                ? env.DB.prepare(`SELECT task_id, period_key FROM task_required_penalties WHERE child_id=? AND penalty_points=0 AND period_key IN (${periodKeys.map(() => "?").join(",")})`).bind(a.id, ...periodKeys).all()
                : { results: [] },
            periodKeys.length
                ? env.DB.prepare(`SELECT task_id, period_key FROM task_submission_deadline_exemptions WHERE child_id=? AND parent_id=? AND period_key IN (${periodKeys.map(() => "?").join(",")})`).bind(a.id, a.parent_id, ...periodKeys).all()
                : { results: [] }
        ]);
        const exempted = new Set(exemptionRows.results.map((row) => `${row.task_id}:${row.period_key}`));
        const deadlineExempted = new Set(deadlineExemptionRows.results.map((row) => `${row.task_id}:${row.period_key}`));
        const taskSets = (await listTaskSets(env, a.parent_id)).filter((set) => Number(set.is_active) !== 0 && set.eligibleChildIds.includes(a.id));
        const taskSetByTaskId = new Map(taskSets.flatMap((set) => set.taskIds.map((taskId) => [taskId, set])));
        const goal = await familyGoal(env,a.parent_id,a.id);
        const help = new Map((await env.DB.prepare("SELECT task_id,acknowledged_at FROM task_help WHERE parent_id=? AND child_id=?")
            .bind(a.parent_id,a.id).all()).results.map(row => [row.task_id,row.acknowledged_at ? "received" : "pending"]));
        const taskRows = enabledTasks.map((task, index) => {
            const pkey = taskPeriods[index].periodKey;
            const key = `${task.id}:${pkey}`;
            const activeCount = taskUsageCounts.get(key) || 0;
            const latest = taskStatuses.latest.get(key);
            const rejected = taskStatuses.rejected.get(key);
            const limitCount = Number(task.limit_count || 1);
            const deadline = taskSubmissionDeadlineState(task.period, task.submission_deadline_json, undefined, offset);
            const submissionDeadlineExempted = deadlineExempted.has(key);
            const limitReached = activeCount >= limitCount;
            const taskSet = taskSetByTaskId.get(task.id);
            return {
                ...task,
                wallSortOrder: task.wall_sort_order === null || task.wall_sort_order === undefined ? null : Number(task.wall_sort_order),
                enabledWeekdays: normalizeWeekdays(task.enabled_weekdays),
                periodKey: pkey,
                onDuty: rules.some(r=>r.task_id===task.id && r.period===task.period && r.start_key<=pkey && (!r.stop_key||r.stop_key>pkey)),
                limitCount,
                usedCount: activeCount,
                remainingCount: Math.max(0, limitCount - activeCount),
                onLeave, canSubmit: !onLeave && !limitReached && (!deadline.locked || submissionDeadlineExempted),
                deadlineAt: deadline.deadlineAt,
                localDeadlineAt: deadline.deadlineAt ? localTimeText(deadline.deadlineAt, offset) : "",
                resetAt: deadline.locked ? deadline.unlockAt : nextPeriodReset(task.period, undefined, offset),
                submitLockReason: deadline.locked && !submissionDeadlineExempted ? "deadline" : limitReached ? "limit" : null,
                helpStatus: help.get(task.id),
                submissionStatus: latest?.status || null,
                rejectionNote: rejected?.review_note || "",
                requiredPenaltyExempted: exempted.has(key),
                submissionDeadlineExempted,
                isPinned: task.id === pinnedTaskId,
                taskSetId: taskSet?.id || null,
                taskSetTitle: taskSet?.title || ""
            };
        });
        const rewardRows = await env.DB.prepare(`SELECT r.*, CASE WHEN r.stock IS NOT NULL THEN r.stock <=
            (SELECT COUNT(*) FROM reward_redemptions rr WHERE rr.parent_id=r.parent_id AND rr.reward_id=r.id AND rr.status IN ('pending','redeemed')) ELSE 0 END soldOut
            FROM rewards r JOIN reward_assignees ra ON ra.reward_id=r.id WHERE ra.child_id=? AND r.parent_id=? AND r.is_active=1 AND r.deleted_at IS NULL ORDER BY r.cost_points`)
            .bind(a.id, a.parent_id)
            .all();
        const lockedRewardIds = await lockedRewardIdsByAchievement(env, rewardRows.results.map((reward) => reward.id), a.id);
        const rewardsWithLocks = rewardRows.results.filter((reward) => !lockedRewardIds.has(reward.id));
        const missing = await missingRewardTasks(env, rewardsWithLocks.map(r => r.id), a, offset);
        const rewardPeriods = rewardsWithLocks.map((reward) => ({ itemId: reward.id, periodKey: periodKey(reward.limit_period, undefined, offset) }));
        const rewardUsageCounts = await childUsageCountsForPeriods(env, "reward_redemptions", "reward_id", a.id, rewardPeriods, ["pending", "redeemed"]);
        const rewards = rewardsWithLocks.map((reward, index) => {
            const pkey = rewardPeriods[index].periodKey;
            const limitCount = reward.limit_period === "none" || reward.limit_count === null ? null : Number(reward.limit_count);
            const usedCount = limitCount === null ? 0 : rewardUsageCounts.get(`${reward.id}:${pkey}`) || 0;
            return {
                ...reward,
                missingTasks: (missing.get(reward.id) || []).map(({task_id,...item}) =>
                    enabledTasks.some(t=>t.id===task_id) ? {...item, taskId:task_id} : item),
                redeemWeekdays: normalizeWeekdays(reward.redeem_weekdays),
                periodKey: pkey,
                limitCount,
                usedCount,
                remainingCount: limitCount === null ? null : Math.max(0, limitCount - usedCount),
                canRedeem: limitCount === null || usedCount < limitCount,
                resetAt: nextPeriodReset(reward.limit_period, undefined, offset),
                isPinned: reward.id === pinnedRewardId
            };
        });
        const visiblePinnedTaskId = taskRows.some((task) => task.id === pinnedTaskId) ? pinnedTaskId : null;
        const visiblePinnedRewardId = rewards.some((reward) => reward.id === pinnedRewardId) ? pinnedRewardId : null;
        const childRow = await env.DB.prepare("SELECT id, parent_id, display_name, ai_enabled, gender, birth_date FROM children WHERE id=?").bind(a.id).first();
        const snapshot = childRow ? await loadAiGreetingSnapshot(env, childRow, offset) : { greeting: "", aiRefreshPending: false };
        return ok({
            child: a,
            balance: await balance(env, a.id),
            frozenPoints: await frozenPointsForChild(env, a.id),
            pinnedTaskId: visiblePinnedTaskId,
            pinnedRewardId: visiblePinnedRewardId,
            tasks: taskRows,
            familyGoal: goal ? {...goal,...await weeklyProgress(env,a,goal.task_id,offset,true)} : null,
            taskSets: await childTaskSetsWithProgress(env, taskSets, a, offset, undefined, days),
            rewards,
            remedyCriticisms: await activeRemedyCriticisms(env, a.id, offset),
            requiredPenaltyRemedies: await activeRequiredPenaltyRemedies(env, a.id, offset),
            aiGreeting: snapshot.greeting,
            aiGreetingDate: snapshot.greetingDate,
            aiRefreshPending: snapshot.aiRefreshPending,
            dailyReview: dailyReviewRequired ? await childDailyReview(env, a.id, offset, reviewAt, dailyReviewEntry) : null,
            achievements: (await env.DB.prepare("SELECT a.*, ca.unlocked_at FROM achievements a JOIN child_achievements ca ON ca.achievement_id=a.id WHERE ca.child_id=? AND ca.hidden_from_child_at IS NULL ORDER BY ca.unlocked_at DESC").bind(a.id).all()).results
        });
    }
    if (path === "/child-schedule" && method === "GET") {
        const a = requireRole(actor, ["child"]);
        await ensureChildScheduleSchema(env);
        const slots = (await env.DB.prepare("SELECT * FROM child_schedule_slots WHERE child_id=? ORDER BY sort_order, created_at")
            .bind(a.id).all()).results;
        let items = slots.length
            ? (await env.DB.prepare(`SELECT csi.*, t.title, t.points, t.period, t.limit_count, t.is_required, t.required_count, t.description, tc.name category_name
FROM child_schedule_items csi
JOIN tasks t ON t.id=csi.task_id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE csi.child_id=? ORDER BY csi.sort_order, csi.created_at`).bind(a.id).all()).results
            : [];
        if (items.length) {
            const offset = await timezoneOffsetMinutes(env);
            const taskPeriods = items.map((item) => ({ taskId: item.task_id, periodKey: periodKey(item.period, undefined, offset) }));
            const periodKeys = [...new Set(taskPeriods.map((item) => item.periodKey))];
            const rows = await env.DB.prepare(`SELECT task_id, period_key FROM task_required_penalties WHERE child_id=? AND penalty_points=0 AND period_key IN (${periodKeys.map(() => "?").join(",")})`)
                .bind(a.id, ...periodKeys)
                .all();
            const exempted = new Set(rows.results.map((row) => `${row.task_id}:${row.period_key}`));
            items = items.map((item, index) => ({ ...item, requiredPenaltyExempted: exempted.has(`${item.task_id}:${taskPeriods[index].periodKey}`) }));
        }
        return ok({ slots, items });
    }
    if (path === "/child-schedule" && method === "PUT") {
        const a = requireRole(actor, ["child"]);
        await ensureChildScheduleSchema(env);
        const input = await body(request);
        const incomingSlots = Array.isArray(input.slots) ? input.slots : [];
        const incomingItems = Array.isArray(input.items) ? input.items : [];
        const offset = await timezoneOffsetMinutes(env);
        for (const slot of incomingSlots) {
            const start = Number(slot.startMinutes);
            const end = Number(slot.endMinutes);
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 1440 || end <= start)
                return fail("BAD_REQUEST", "时段时间不合法", 400);
        }
        for (let i = 0; i < incomingSlots.length; i++) {
            for (let j = i + 1; j < incomingSlots.length; j++) {
                const a1 = Number(incomingSlots[i].startMinutes), b1 = Number(incomingSlots[i].endMinutes);
                const a2 = Number(incomingSlots[j].startMinutes), b2 = Number(incomingSlots[j].endMinutes);
                if (a1 < b2 && a2 < b1)
                    return fail("BAD_REQUEST", "时段不能重叠", 400);
            }
        }
        const taskIds = [...new Set(incomingItems.map((item) => String(item.taskId || "").trim()).filter(Boolean))];
        if (taskIds.length) {
            const placeholders = taskIds.map(() => "?").join(",");
            const valid = await env.DB.prepare(`SELECT id FROM tasks t
JOIN task_assignees ta ON ta.task_id=t.id
WHERE t.id IN (${placeholders}) AND ta.child_id=? AND t.parent_id=? AND t.deleted_at IS NULL`)
                .bind(...taskIds, a.id, a.parent_id).all();
            const validSet = new Set(valid.results.map((r) => r.id));
            const invalid = taskIds.filter((id) => !validSet.has(id));
            if (invalid.length) return fail("FORBIDDEN", `任务未分配给当前孩子: ${invalid.join(", ")}`, 403);
        }
        const itemTaskIds = new Set(incomingItems.map((item) => item.taskId));
        const slotIdsInItems = new Set(incomingItems.map((item) => item.slotId));
        const incomingSlotIds = new Set(incomingSlots.filter((s) => s.id).map((s) => s.id));
        for (const slotId of slotIdsInItems) {
            if (!incomingSlotIds.has(slotId) && slotId)
                return fail("BAD_REQUEST", "日程项引用了不存在的时段", 400);
        }
        const now = nowIso();
        await env.DB.transaction(async () => {
            await env.DB.prepare("DELETE FROM child_schedule_items WHERE child_id=?").bind(a.id).run();
            await env.DB.prepare("DELETE FROM child_schedule_slots WHERE child_id=?").bind(a.id).run();
            for (let i = 0; i < incomingSlots.length; i++) {
                const slot = incomingSlots[i];
                const slotId = slot.id || id();
                await env.DB.prepare("INSERT INTO child_schedule_slots (id, child_id, title, plan_html, start_minutes, end_minutes, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
                    .bind(slotId, a.id, String(slot.title || "").slice(0, 100), sanitizeSchedulePlanHtml(slot.planHtml ?? slot.plan_html ?? ""), Number(slot.startMinutes), Number(slot.endMinutes), i, now, now)
                    .run();
                const itemsForSlot = incomingItems.filter((item) => (item.slotId || item.slot_id) === (slot.id || slotId));
                for (let j = 0; j < itemsForSlot.length; j++) {
                    const item = itemsForSlot[j];
                    const itemId = item.id || id();
                    await env.DB.prepare("INSERT INTO child_schedule_items (id, slot_id, child_id, task_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                        .bind(itemId, slotId, a.id, String(item.taskId || "").trim(), j, now, now)
                        .run();
                }
            }
        });
        return ok(true);
    }
    return null;
}
