import { periodKey, reportWindowRange } from "../../../src/lib/domain.js";
import { activeAiChild, nowIso, balance, timezoneOffsetMinutes, ensureRequiredTaskSchema, withLedgerSources } from "../utils.js";
import { getParentAiServiceConfig, aiConfigHash, aiReportConfigHash, ensureAiReportCommentaries } from "./cache.js";
import { buildDailyGreetingPrompt, buildReportAiPrompt, previousDayReportSummary } from "./prompt.js";
import { callParentAiService, callParentAiServiceForReport, callParentImageService } from "./providers.js";

function privateTitles() {
    const labels = new Map();
    return (kind, key) => {
        if (!labels.has(kind)) labels.set(kind, new Map());
        const names = labels.get(kind);
        if (!names.has(key)) names.set(key, kind + " " + (names.size + 1));
        return names.get(key);
    };
}

function hideReportText(report) {
    const label = privateTitles();
    for (const row of [...report.tasks, ...(report.requiredEvents || [])]) {
        row.title = label("任务", row.task_id);
        row.review_note = "";
    }
    for (const row of report.rewards) row.title = label("奖励", row.reward_id);
    report.achievements.forEach((row, i) => { row.title = label("成就", i); });
    report.categoryCounts = report.categoryCounts?.map(([name, n]) => [label("分类", name), n]);
    report.aiCommentary = "";
}

export class NonRetryableError extends Error {
    constructor(message) {
        super(message);
        this.name = "NonRetryableError";
    }
}

export function previousCompletedReportRange(periodType, input, offset) {
    const current = reportWindowRange(periodType, input, offset);
    const previousAnchor = new Date(new Date(current.start).getTime() - 1).toISOString();
    return reportWindowRange(periodType, previousAnchor, offset);
}

function reportSummary(tasks, ledger, feedback, achievements) {
    const approved = tasks.filter((row) => row.status === "approved").length;
    const rejected = tasks.filter((row) => row.status === "rejected").length;
    const pending = tasks.filter((row) => row.status === "pending").length;
    const reviewed = approved + rejected;
    return {
        approved,
        rejected,
        pending,
        reviewed,
        approvalRate: reviewed ? Math.round(approved / reviewed * 100) : null,
        netPoints: ledger.reduce((sum, row) => sum + Number(row.amount || 0), 0),
        praiseCount: feedback.filter((row) => row.source_type === "praise").length,
        criticismCount: feedback.filter((row) => row.source_type === "criticism").length,
        achievementCount: achievements.length,
    };
}

function reportPeriodKeys(range, offset) {
    const keys = new Set();
    for (let at = new Date(range.start).getTime(); at < new Date(range.end).getTime(); at += 86400000) {
        const input = new Date(at).toISOString();
        keys.add(periodKey("daily", input, offset));
        for (const period of ["weekly", "monthly"]) {
            const itemRange = reportWindowRange(period, input, offset);
            if (itemRange.start >= range.start && itemRange.end <= range.end) keys.add(itemRange.label);
        }
    }
    return [...keys];
}

export async function collectReportData(env, child, parentId, range, offset = 480) {
    await ensureRequiredTaskSchema(env);
    const requiredKeys = reportPeriodKeys(range, offset);
    const requiredQuery = requiredKeys.length
        ? env.DB.prepare(`SELECT trp.*, t.title, t.period FROM task_required_penalties trp
JOIN tasks t ON t.id=trp.task_id
WHERE trp.child_id=? AND trp.parent_id=? AND trp.period_key IN (${requiredKeys.map(() => "?").join(",")})
ORDER BY trp.period_key DESC, t.title`).bind(child.id, parentId, ...requiredKeys).all()
        : Promise.resolve({ results: [] });
    const [ledgerRows, taskRows, rewardRows, achievementRows, assignedTasks, assignedRewards, feedbackTemplates, requiredRows] = await Promise.all([
        env.DB.prepare("SELECT * FROM point_ledger WHERE child_id=? AND parent_id=? AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?) ORDER BY datetime(created_at) DESC, created_at DESC, id DESC")
            .bind(child.id, parentId, range.start, range.end).all(),
        env.DB.prepare(`SELECT s.*, t.title, t.is_required, t.required_count, tc.name category_name,
  (SELECT pl.amount FROM point_ledger pl WHERE pl.parent_id=s.parent_id AND pl.source_type='task' AND pl.source_id=s.id ORDER BY datetime(pl.created_at) DESC LIMIT 1) awarded_points,
  (SELECT pl.note FROM point_ledger pl WHERE pl.parent_id=s.parent_id AND pl.source_type='task' AND pl.source_id=s.id ORDER BY datetime(pl.created_at) DESC LIMIT 1) award_note
FROM task_submissions s JOIN tasks t ON t.id=s.task_id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE s.child_id=? AND s.parent_id=? AND datetime(s.submitted_at)>=datetime(?) AND datetime(s.submitted_at)<datetime(?) ORDER BY datetime(s.submitted_at) DESC, s.submitted_at DESC`)
            .bind(child.id, parentId, range.start, range.end).all(),
        env.DB.prepare(`SELECT rr.*, r.title, r.cost_points
FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id
WHERE rr.child_id=? AND rr.parent_id=? AND datetime(rr.requested_at)>=datetime(?) AND datetime(rr.requested_at)<datetime(?) ORDER BY datetime(rr.requested_at) DESC, rr.requested_at DESC`)
            .bind(child.id, parentId, range.start, range.end).all(),
        env.DB.prepare(`SELECT a.title, ca.unlocked_at
FROM child_achievements ca JOIN achievements a ON a.id=ca.achievement_id
WHERE ca.child_id=? AND a.parent_id=? AND datetime(ca.unlocked_at)>=datetime(?) AND datetime(ca.unlocked_at)<datetime(?) ORDER BY datetime(ca.unlocked_at) DESC`)
            .bind(child.id, parentId, range.start, range.end).all(),
        env.DB.prepare(`SELECT t.title, tc.name category_name, t.period, t.limit_count, t.points, t.enabled_weekdays, t.is_active, t.description, t.is_required, t.required_count, t.required_penalty_points, t.grading_mode, t.completion_standards_json
FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE ta.child_id=? AND t.parent_id=? AND t.deleted_at IS NULL
ORDER BY tc.name, t.created_at DESC`).bind(child.id, parentId).all(),
        env.DB.prepare(`SELECT r.title, r.cost_points, r.limit_period, r.limit_count, r.redeem_weekdays, r.is_active, r.description
FROM rewards r JOIN reward_assignees ra ON ra.reward_id=r.id
WHERE ra.child_id=? AND r.parent_id=? AND r.deleted_at IS NULL
ORDER BY r.cost_points, r.created_at DESC`).bind(child.id, parentId).all(),
        env.DB.prepare("SELECT kind, title, points, is_active, description FROM feedback_templates WHERE parent_id=? AND deleted_at IS NULL ORDER BY kind, created_at DESC").bind(parentId).all(),
        requiredQuery,
    ]);
    const ledger = await withLedgerSources(env, ledgerRows.results, offset);
    const awards = new Map(ledger.filter((row) => row.source_type === "task").map((row) => [row.source_id, row]));
    const tasks = taskRows.results.map((row) => ({
        ...row,
        awardedPoints: Number(row.awarded_points ?? awards.get(row.id)?.amount ?? 0),
        awardNote: row.award_note || awards.get(row.id)?.note || "",
    }));
    const feedback = ledger.filter((row) => (row.source_type === "praise" || row.source_type === "criticism") && !row.revoked_at);
    const achievements = achievementRows.results;
    const summary = reportSummary(tasks, ledger, feedback, achievements);
    const currentBalance = await balance(env, child.id);
    const categoryCounts = [...tasks.filter((row) => row.status === "approved").reduce((map, row) => map.set(row.category_name || "未分类", (map.get(row.category_name || "未分类") || 0) + 1), new Map()).entries()];
    const pointBreakdown = [...ledger.reduce((map, row) => {
        const key = row.sourceTypeLabel || row.source_type;
        const item = map.get(key) || { label: key, count: 0, points: 0 };
        item.count += 1;
        item.points += Number(row.amount || 0);
        map.set(key, item);
        return map;
    }, new Map()).values()];
    return {
        tasks,
        rewards: rewardRows.results,
        ledger,
        feedback,
        achievements,
        requiredEvents: requiredRows.results,
        summary,
        netPoints: summary.netPoints,
        currentBalance,
        categoryCounts,
        pointBreakdown,
        range,
        assignments: {
            tasks: assignedTasks.results,
            rewards: assignedRewards.results,
            feedbackTemplates: feedbackTemplates.results,
        },
    };
}

export async function collectReportComparison(env, child, periodType, range, offset) {
    const previousRange = previousCompletedReportRange(periodType, range.start, offset);
    const [current, previous] = await Promise.all([
        collectReportData(env, child, child.parent_id, range, offset),
        collectReportData(env, child, child.parent_id, previousRange, offset),
    ]);
    current.previousSummary = previous.summary;
    current.previousRange = previousRange;
    return current;
}

function truncatePrompt(userPrompt, summary, maxLength = 1800) {
    const prefix = String(userPrompt || "").trim();
    if (!prefix) return "";
    const separator = "\n\n报表内容：\n";
    const budget = maxLength - prefix.length - separator.length;
    if (budget <= 0) return prefix.slice(0, maxLength);
    return `${prefix}${separator}${summary.slice(0, budget)}`;
}

function compactList(items, limit, format, empty) {
    if (!items.length) return empty;
    const shown = items.slice(0, limit).map(format).join("；");
    return items.length > limit ? `${shown}；另有${items.length - limit}项未列出` : shown;
}

export function buildCartoonReportPrompt(child, reportData, config, periodType) {
    const userPrompt = config?.imagePrompt || "";
    const current = reportData.summary || {};
    const previous = reportData.previousSummary || {};
    const categories = reportData.categoryCounts?.length ? reportData.categoryCounts.map(([name, count]) => `${name}${count}项`).join("，") : "暂无分类完成";
    const rejected = compactList(reportData.tasks.filter((row) => row.status === "rejected"), 3, (row) => row.title, "暂无驳回任务");
    const required = compactList(reportData.requiredEvents || [], 3, (row) => `${row.title}${Number(row.penalty_points) > 0 ? `扣${row.penalty_points}分` : "已记录未扣分"}`, "暂无必做异常");
    const rewards = compactList(reportData.rewards || [], 5, (row) => row.title, "暂无奖励兑换");
    const achievements = compactList(reportData.achievements || [], 5, (row) => row.title, "暂无新成就");
    const commentary = String(reportData.aiCommentary || "暂无AI评语").slice(0, 240);
    const periodLabel = periodType === "monthly" ? "上月月报" : "上周周报";
    const summary = [
        `孩子：${child.display_name}`,
        `报告：${periodLabel}，周期 ${reportData.range?.label || ""}`,
        `亮点：通过${current.approved || 0}项，已审核通过率${current.approvalRate === null || current.approvalRate === undefined ? "暂无" : `${current.approvalRate}%`}，分类${categories}，成就${achievements}`,
        `对比：上期通过${previous.approved || 0}项、净积分${previous.netPoints > 0 ? "+" : ""}${previous.netPoints || 0}`,
        `问题：待审${current.pending || 0}项，驳回${current.rejected || 0}项（${rejected}），${required}`,
        `品德：表扬${current.praiseCount || 0}次，批评${current.criticismCount || 0}次`,
        `积分：本期${current.netPoints >= 0 ? "+" : ""}${current.netPoints || 0}，当前余额${reportData.currentBalance}`,
        `奖励：${rewards}`,
        `下一步参考：${commentary}`,
        "画面按“成长亮点、需要关注、下一步”三块组织；适合孩子阅读，可显示昵称，不显示账号等敏感信息，短标签必须清晰。"
    ].join("\n");
    return truncatePrompt(userPrompt, summary);
}

export async function generateParentAiGreeting(env, child, offset, forceRefresh = false, options = {}) {
    if (!await activeAiChild(env, child.parent_id, child.id)) throw new NonRetryableError("child_inactive");
    if (!child.ai_enabled)
        throw new NonRetryableError("ai_disabled");
    const config = await getParentAiServiceConfig(env, child.parent_id);
    if (config.nickname) child = { ...child, display_name: config.nickname };
    if (!config.baseUrl || !config.apiKey || !config.model || !config.prompt)
        throw new NonRetryableError("ai_config_incomplete");
    const hash = aiConfigHash(config);
    const now = nowIso();
    const dayKey = options.periodKey || periodKey("daily", now, offset);
    const cached = await env.DB.prepare("SELECT greeting FROM ai_child_greetings WHERE child_id=? AND previous_week_key=? AND config_hash=?")
        .bind(child.id, dayKey, hash)
        .first();
    if (cached?.greeting && !forceRefresh)
        return cached.greeting;
    const report = await previousDayReportSummary(env, child.id, offset, options.input || now);
    const [assignedTasks, assignedRewards, feedbackTemplates] = await Promise.all([
        env.DB.prepare(`SELECT t.title, tc.name category_name, t.period, t.limit_count, t.points, t.enabled_weekdays, t.is_active, t.description
FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE ta.child_id=? AND t.parent_id=? AND t.deleted_at IS NULL
ORDER BY tc.name, t.created_at DESC`).bind(child.id, child.parent_id).all(),
        env.DB.prepare(`SELECT r.title, r.cost_points, r.limit_period, r.limit_count, r.redeem_weekdays, r.is_active, r.description
FROM rewards r JOIN reward_assignees ra ON ra.reward_id=r.id
WHERE ra.child_id=? AND r.parent_id=? AND r.deleted_at IS NULL
ORDER BY r.cost_points, r.created_at DESC`).bind(child.id, child.parent_id).all(),
        env.DB.prepare("SELECT kind, title, points, is_active, description FROM feedback_templates WHERE parent_id=? AND deleted_at IS NULL ORDER BY kind, created_at DESC").bind(child.parent_id).all(),
    ]);
    const assignments = { tasks: assignedTasks.results, rewards: assignedRewards.results, feedbackTemplates: feedbackTemplates.results };
    if (config.hideFreeText) hideReportText(report);
    const aiPrompt = buildDailyGreetingPrompt(child, report, config, assignments);
    if (!aiPrompt)
        return "";
    const greeting = await callParentAiService(env, aiPrompt, config, options.ai || {});
    if (greeting && options.cache !== false) {
        const write = () => env.DB.prepare("INSERT OR REPLACE INTO ai_child_greetings (child_id, previous_week_key, config_hash, greeting, generated_at) VALUES (?, ?, ?, ?, ?)")
            .bind(child.id, dayKey, hash, greeting, now)
            .run();
        await (options.commitCache ? options.commitCache(write) : env.DB.transaction(async () => {
            if (!await activeAiChild(env, child.parent_id, child.id)) throw new NonRetryableError("child_inactive");
            return write();
        }));
    }
    return greeting;
}

export async function generateReportCommentary(env, child, periodType, periodKey, offset, forceRefresh = false, options = {}) {
    if (!await activeAiChild(env, child.parent_id, child.id)) throw new NonRetryableError("child_inactive");
    if (!child?.ai_enabled) throw new NonRetryableError("ai_disabled");
    const config = await getParentAiServiceConfig(env, child.parent_id);
    if (config.nickname) child = { ...child, display_name: config.nickname };
    if (!config.baseUrl || !config.apiKey || !config.model) throw new NonRetryableError("ai_config_incomplete");
    const hash = aiReportConfigHash(config, periodType);
    const now = nowIso();
    if (options.cache !== false) {
        await ensureAiReportCommentaries(env);
        const cached = await env.DB.prepare("SELECT commentary FROM ai_report_commentaries WHERE child_id=? AND period_key=? AND period_type=? AND config_hash=?")
            .bind(child.id, periodKey, periodType, hash)
            .first();
        if (cached?.commentary && !forceRefresh) return cached.commentary;
    }
    const range = options.range || reportWindowRange(periodType, now, offset);
    const reportData = await collectReportComparison(env, child, periodType, range, offset);
    if (config.hideFreeText) hideReportText(reportData);
    const aiPrompt = buildReportAiPrompt(child, reportData, config, periodType, offset);
    if (!aiPrompt) return "";
    const commentary = options.ai
        ? await callParentAiService(env, aiPrompt, config, { maxTokens: 600, noTruncate: true, ...options.ai })
        : await callParentAiServiceForReport(env, aiPrompt, config);
    if (commentary && options.cache !== false) {
        const write = () => env.DB.prepare("INSERT OR REPLACE INTO ai_report_commentaries (child_id, parent_id, period_key, period_type, config_hash, commentary, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(child.id, child.parent_id, periodKey, periodType, hash, commentary, now)
            .run();
        await (options.commitCache ? options.commitCache(write) : env.DB.transaction(async () => {
            if (!await activeAiChild(env, child.parent_id, child.id)) throw new NonRetryableError("child_inactive");
            return write();
        }));
    }
    return commentary;
}

export async function generateCartoonReportImage(env, child, periodType, range, options = {}) {
    if (!child?.ai_enabled) throw new NonRetryableError("ai_disabled");
    const config = await getParentAiServiceConfig(env, child.parent_id);
    if (config.nickname) child = { ...child, display_name: config.nickname };
    if (!config.imageBaseUrl || !config.imageApiKey || !config.imageModel || !config.imagePrompt) {
        throw new NonRetryableError("ai_image_config_incomplete");
    }
    const offset = await timezoneOffsetMinutes(env);
    const reportData = await collectReportComparison(env, child, periodType, range, offset);
    let aiCommentary = "";
    if (config.hideFreeText) hideReportText(reportData);
    else try {
        const textConfig = await getParentAiServiceConfig(env, child.parent_id);
        if (textConfig.baseUrl && textConfig.apiKey && textConfig.model) {
            aiCommentary = await generateReportCommentary(env, child, periodType, range.label, offset, false, { range, commitCache: options.commitCache });
        }
    } catch {
        aiCommentary = "";
    }
    reportData.aiCommentary = aiCommentary;
    const prompt = buildCartoonReportPrompt(child, reportData, config, periodType);
    if (!prompt) throw new NonRetryableError("ai_image_prompt_empty");
    const imageUrl = await callParentImageService(env, prompt, config);
    return {
        imageUrl,
        format: config.imageFormat || "jpeg",
        filename: `${child.display_name}-${periodType === "monthly" ? "monthly" : "weekly"}-cartoon-report.${config.imageFormat || "jpeg"}`,
        promptPreview: prompt.slice(0, 240)
    };
}
