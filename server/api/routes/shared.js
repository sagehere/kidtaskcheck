import { periodKey } from "../../../src/lib/domain.js";
import { ensureTrial } from "../trial.js";
import {
    DAY_MS,
    actorAudit,
    balancesForChildren,
    body,
    childIdsForParent,
    clearCurrentConfig,
    ensureRequiredTaskSchema,
    ensureRewardOnceSchema,
    ensureTaskSetSchema,
    exportFamilyConfig,
    fail,
    historicalActivityIncomplete,
    id,
    importConfig,
    notificationRecipient,
    notify,
    nowIso,
    ok,
    recalcAchievements,
    redemptionChargedPoints,
    requireRole,
    settingNumber,
    timezoneLabel,
    timezoneOffsetMinutes,
    withLedgerSources,
    withNotificationSources
} from "../utils.js";

export async function handleSharedRoutes(path, method, request, env, actor, url) {
    const run = () => handleSharedRoutesInner(path, method, request, env, actor, url);
    if (!["GET", "HEAD"].includes(method) && /^\/(config|reward-redemptions|feedback-events)(\/|$)/.test(path)) {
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

async function handleSharedRoutesInner(path, method, request, env, actor, url) {
    if (path === "/notifications" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate", "child"]);
        const recipient = notificationRecipient(a);
        const unread = Number((await env.DB.prepare("SELECT COUNT(*) v FROM notifications WHERE recipient_type=? AND recipient_id=? AND read_at IS NULL")
            .bind(recipient.type, recipient.id).first())?.v || 0);
        if (url.searchParams.get("summary") === "1") return ok({ unread });
        const rows = (await env.DB.prepare(`SELECT * FROM notifications
WHERE recipient_type=? AND recipient_id=? AND read_at IS NULL
ORDER BY CASE WHEN related_type IN ('task_submission', 'reward_redemption', 'task_help') THEN 0 ELSE 1 END,
  created_at DESC,
  id DESC
LIMIT 50`).bind(recipient.type, recipient.id).all()).results;
        return ok({ items: await withNotificationSources(env, rows), unread });
    }
    if (path === "/notifications/read-all" && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate", "child"]);
        const recipient = notificationRecipient(a);
        await env.DB.prepare("UPDATE notifications SET read_at=? WHERE recipient_type=? AND recipient_id=? AND read_at IS NULL")
            .bind(nowIso(), recipient.type, recipient.id).run();
        return ok(true);
    }
    const notificationRead = path.match(/^\/notifications\/([^/]+)\/read$/);
    if (notificationRead && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate", "child"]);
        const recipient = notificationRecipient(a);
        await env.DB.prepare("UPDATE notifications SET read_at=? WHERE id=? AND recipient_type=? AND recipient_id=?")
            .bind(nowIso(), notificationRead[1], recipient.type, recipient.id).run();
        return ok(true);
    }
    if (path === "/config/export" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return ok(await exportFamilyConfig(env, a.id));
    }
    if (path === "/config/import" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureRewardOnceSchema(env);
        return ok(await importConfig(env, a.id, await body(request)));
    }
    if (path === "/config/clear-current" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return ok(await clearCurrentConfig(env, a.id));
    }
    const feedbackRecall = path.match(/^\/feedback-events\/([^/]+)\/recall$/);
    if (feedbackRecall && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const audit = actorAudit(a);
        const row = await env.DB.prepare(`SELECT pl.*, c.id child_id
FROM point_ledger pl
JOIN children c ON c.id=pl.child_id
WHERE pl.id=? AND pl.parent_id=? AND c.parent_id=? AND pl.source_type IN ('praise','criticism')`)
            .bind(feedbackRecall[1], a.id, a.id).first();
        if (!row) return fail("NOT_FOUND", "表扬或批评记录不存在", 404);
        if (row.revoked_at) return fail("ALREADY_RECALLED", "该记录已经撤回", 409);
        const shortDays = await settingNumber(env, "short_record_retention_days", 7);
        const cutoff = new Date(Date.now() - shortDays * DAY_MS).toISOString();
        if (row.created_at < cutoff) return fail("RECALL_EXPIRED", "只能撤回7天内的表扬或批评", 409);
        const now = nowIso();
        const retentionUntil = new Date(Date.now() + shortDays * DAY_MS).toISOString();
        const recallId = id();
        const label = row.source_type === "praise" ? "表扬" : "批评";
        const recallAmount = -Number(row.amount || 0);
        await env.DB.batch([
            env.DB.prepare("INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note, retention_until, actor_type, actor_id, actor_label_snapshot, created_at) VALUES (?, ?, ?, ?, 'feedback_recall', ?, NULL, ?, ?, ?, ?, ?, ?)")
                .bind(recallId, row.child_id, a.id, recallAmount, row.id, `${label}撤回冲正`, retentionUntil, audit.type, audit.id, audit.label, now),
            env.DB.prepare("UPDATE point_ledger SET revoked_at=?, revoke_ledger_id=?, retention_until=? WHERE id=? AND revoked_at IS NULL")
                .bind(now, recallId, retentionUntil, row.id),
            env.DB.prepare("UPDATE notifications SET title=?, body=?, read_at=COALESCE(read_at, ?) WHERE related_type='point_ledger' AND related_id=?")
                .bind(`${label}已撤回`, "家长已撤回这条反馈，积分已恢复。", now, row.id)
        ]);
        await notify(env, {
            recipientType: "child",
            recipientId: row.child_id,
            actorType: audit.type,
            actorId: audit.id || a.id,
            actorLabel: audit.label,
            title: `${label}已撤回`,
            body: "家长已撤回这条反馈，积分已恢复。",
            eventType: "feedback_recall",
            relatedType: "point_ledger",
            relatedId: row.id
        });
        await recalcAchievements(env, a.id, row.child_id);
        return ok(true);
    }
    const redemptionRefundWithRetention = path.match(/^\/reward-redemptions\/([^/]+)\/refund$/);
    if (redemptionRefundWithRetention && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const audit = actorAudit(a);
        const redemption = await env.DB.prepare("SELECT rr.*, r.cost_points FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id WHERE rr.id=? AND rr.parent_id=? AND rr.status='redeemed'")
            .bind(redemptionRefundWithRetention[1], a.id).first();
        if (!redemption) return fail("NOT_FOUND", "可退还的奖励兑换不存在", 404);
        const refunded = await env.DB.prepare("SELECT id FROM point_ledger WHERE source_type='reward_refund' AND source_id=?").bind(redemption.id).first();
        if (refunded) return fail("ALREADY_REFUNDED", "该奖励已经退还过积分", 409);
        const now = nowIso();
        const shortDays = await settingNumber(env, "short_record_retention_days", 7);
        const retentionUntil = new Date(Date.now() + shortDays * DAY_MS).toISOString();
        const refundLedgerId = id();
        const refundPoints = await redemptionChargedPoints(env, redemption);
        await env.DB.batch([
            env.DB.prepare("UPDATE reward_redemptions SET status='cancelled', cancelled_at=?, refunded_at=?, retention_until=? WHERE id=? AND status='redeemed'")
                .bind(now, now, retentionUntil, redemption.id),
            env.DB.prepare("INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note, retention_until, actor_type, actor_id, actor_label_snapshot, created_at) VALUES (?, ?, ?, ?, 'reward_refund', ?, ?, ?, ?, ?, ?, ?, ?)")
                .bind(refundLedgerId, redemption.child_id, a.id, refundPoints, redemption.id, redemption.period_key, "奖励退还积分", retentionUntil, audit.type, audit.id, audit.label, now)
        ]);
        await recalcAchievements(env, a.id, redemption.child_id);
        await notify(env, {
            recipientType: "child",
            recipientId: redemption.child_id,
            actorType: audit.type,
            actorId: audit.id || a.id,
            actorLabel: audit.label,
            title: "奖励已退还积分",
            body: "家长已退还该奖励兑换的积分。",
            eventType: "reward_refund",
            relatedType: "reward_redemption",
            relatedId: redemption.id
        });
        return ok(true);
    }
    if (path === "/testing/reset-parent-progress" && method === "POST") {
        if (env.ENVIRONMENT === "production")
            return fail("FORBIDDEN", "测试接口在生产环境不可用", 403);
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const children = await childIdsForParent(env, a.id);
        if (!children.length) return ok(true);
        const placeholders = children.map(() => "?").join(",");
        await env.DB.prepare(`DELETE FROM point_ledger WHERE child_id IN (${placeholders})`).bind(...children).run();
        await ensureTrial(env);
        await env.DB.prepare("DELETE FROM task_help WHERE parent_id=?").bind(a.id).run();
        await env.DB.prepare("DELETE FROM submission_requests WHERE parent_id=?").bind(a.id).run();
        for(const table of ["growth_profiles","growth_events","growth_submissions","growth_queries"]) await env.DB.prepare(`DELETE FROM ${table} WHERE child_id IN (${placeholders}) AND parent_id=?`).bind(...children,a.id).run();
        await env.DB.prepare(`DELETE FROM task_submissions WHERE child_id IN (${placeholders})`).bind(...children).run();
        await env.DB.prepare(`DELETE FROM reward_redemptions WHERE child_id IN (${placeholders})`).bind(...children).run();
        await env.DB.prepare(`DELETE FROM child_achievements WHERE child_id IN (${placeholders})`).bind(...children).run();
        return ok(true);
    }
    if (path === "/points/ledger" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate", "child"]);
        const childId = a.role === "child" ? a.id : url.searchParams.get("childId");
        if (!childId) return fail("BAD_REQUEST", "缺少 childId");
        if (a.role !== "child" && !(await childIdsForParent(env, a.id)).includes(childId)) {
            return fail("FORBIDDEN", "没有权限查看该孩子积分", 403);
        }
        const offset = await timezoneOffsetMinutes(env);
        const rows = (await env.DB.prepare("SELECT * FROM point_ledger WHERE child_id=? ORDER BY datetime(created_at) DESC, created_at DESC, id DESC LIMIT 100").bind(childId).all()).results;
        return ok({
            historyIncomplete: await historicalActivityIncomplete(env, a.role === "child" ? a.parent_id : a.id, childId),
            timezoneOffsetMinutes: offset,
            timezoneLabel: timezoneLabel(offset),
            items: await withLedgerSources(env, rows, offset)
        });
    }
    if (path === "/dashboard/parent" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await Promise.all([ensureRequiredTaskSchema(env), ensureTaskSetSchema(env), ensureTrial(env)]);
        // Only fetch full growth detail when the parent opens a pending item.
        const children = (await env.DB.prepare(`SELECT c.id,c.display_name,
          (SELECT count(*) FROM json_each(g.state,'$.plans') WHERE json_extract(value,'$.state')='待核实')
          + (SELECT count(*) FROM json_each(g.state,'$.days')
             WHERE json_extract(value,'$.close') AND json_extract(value,'$.count') IS NULL) AS growthPending
          FROM children c LEFT JOIN growth_profiles g ON g.child_id=c.id AND g.parent_id=c.parent_id
          WHERE c.parent_id=? AND c.deleted_at IS NULL`).bind(a.id).all()).results;
        const childIds = children.map((child) => child.id);
        const balances = await balancesForChildren(env, childIds);
        const offset = await timezoneOffsetMinutes(env);
        const requiredRows = (await env.DB.prepare(`SELECT t.id task_id, t.period, ta.child_id
FROM tasks t
JOIN task_assignees ta ON ta.task_id=t.id
JOIN children c ON c.id=ta.child_id AND c.parent_id=t.parent_id AND c.deleted_at IS NULL
WHERE t.parent_id=? AND t.is_required=1 AND t.is_active=1 AND t.deleted_at IS NULL`).bind(a.id).all()).results;
        const currentRequired = requiredRows.map((row) => ({ childId: row.child_id, taskId: row.task_id, periodKey: periodKey(row.period, undefined, offset) }));
        const penaltyRows = (await env.DB.prepare("SELECT child_id, task_id, period_key FROM task_required_penalties WHERE parent_id=? AND penalty_points=0").bind(a.id).all()).results;
        const exempted = new Set(penaltyRows.map((row) => `${row.child_id}:${row.task_id}:${row.period_key}`));
        const requiredPenaltyExemptions = currentRequired.filter((row) => exempted.has(`${row.childId}:${row.taskId}:${row.periodKey}`));
        const deadlineRows = (await env.DB.prepare(`SELECT t.id task_id, t.period, ta.child_id, e.period_key
FROM tasks t
JOIN task_assignees ta ON ta.task_id=t.id
JOIN children c ON c.id=ta.child_id AND c.parent_id=t.parent_id AND c.status='active' AND c.deleted_at IS NULL
JOIN task_submission_deadline_exemptions e ON e.task_id=t.id AND e.child_id=ta.child_id AND e.parent_id=t.parent_id
WHERE t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL`).bind(a.id).all()).results;
        const submissionDeadlineExemptions = deadlineRows
            .filter((row) => row.period_key === periodKey(row.period, undefined, offset))
            .map((row) => ({ childId: row.child_id, taskId: row.task_id, periodKey: row.period_key }));
        const childCards = children.map((child) => ({ ...child, balance: balances.get(child.id) || 0 }));
        const pendingSubmissions = (await env.DB.prepare(`SELECT s.*, g.day growth_day,g.detail,g.makeup,g.received,r.question,r.answer,t.title, t.points, t.grading_mode, t.completion_standards_json, c.display_name child_name, ts.title task_set_title
FROM task_submissions s
LEFT JOIN growth_submissions g ON g.submission=s.id AND g.parent_id=s.parent_id AND g.child_id=s.child_id
LEFT JOIN growth_queries r ON r.submission=s.id AND r.parent_id=s.parent_id AND r.child_id=s.child_id
JOIN tasks t ON t.id=s.task_id
JOIN children c ON c.id=s.child_id
LEFT JOIN task_sets ts ON ts.id=s.task_set_id
WHERE s.parent_id=? AND s.status='pending'
ORDER BY s.submitted_at`).bind(a.id).all()).results;
        const helpRequests = (await env.DB.prepare(`SELECT h.id, h.reason, c.display_name, t.title
FROM task_help h
JOIN children c ON c.id=h.child_id AND c.parent_id=h.parent_id
JOIN tasks t ON t.id=h.task_id AND t.parent_id=h.parent_id
WHERE h.parent_id=? AND h.acknowledged_at IS NULL AND c.deleted_at IS NULL
ORDER BY h.created_at`).bind(a.id).all()).results;
        const pendingRedemptions = (await env.DB.prepare(`SELECT rr.*, r.title, r.redeem_weekdays, c.display_name child_name
FROM reward_redemptions rr
JOIN rewards r ON r.id=rr.reward_id
JOIN children c ON c.id=rr.child_id
WHERE rr.parent_id=? AND rr.status='pending'
ORDER BY rr.requested_at`).bind(a.id).all()).results;
        return ok({
            children: childCards,
            helpRequests,
            requiredPenaltyExemptions,
            submissionDeadlineExemptions,
            pendingSubmissions,
            pendingRedemptions
        });
    }
    return null;
}
