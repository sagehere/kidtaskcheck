import { normalizeTaskSubmissionDeadline, normalizeWeekdays, reportWindowRange, submissionDeadlineText } from "../../../src/lib/domain.js";
import { aiReportConfigHash, collectReportComparison, ensureAiReportCommentaries, getParentAiServiceConfig, previousCompletedReportRange } from "../ai/index.js";
import {
    ensureChildScheduleSchema,
    ensureRequiredTaskSchema,
    escapeHtml,
    fail,
    getParentReportContentSettings,
    listTaskSets,
    localTimeText,
    normalizeCompletionStandards,
    nowIso,
    sanitizeSchedulePlanText,
    timezoneOffsetMinutes,
    withSecurityHeaders
} from "../utils.js";

const PRINT_A4_STYLE = '@page{size:A4;margin:12mm}*{box-sizing:border-box}body{font-family:"Microsoft YaHei",Arial,sans-serif;margin:32px;color:#1f2933;line-height:1.5}button{margin-bottom:16px}h1{margin:0 0 8px}h2{margin-top:24px;border-bottom:2px solid #111;padding-bottom:6px}table{width:100%;border-collapse:collapse;margin-top:12px;page-break-inside:auto}th,td{border:1px solid #999;padding:7px;text-align:left;vertical-align:top}th{background:#f0f0f0}tr{break-inside:avoid}.print-card-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px}.print-task-card{border:1px solid #a7b0c0;border-radius:6px;padding:8px;background:#f8fafc;break-inside:avoid;page-break-inside:avoid}.print-task-card strong{display:block}.print-task-card small{display:block;color:#64748b}.print-plan{border:1px solid #cbd5e1;border-radius:6px;padding:8px;min-height:36px;background:#fff;white-space:pre-wrap}.schedule-print-slot{break-inside:avoid;page-break-inside:avoid;margin-top:14px}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:18px 0}.summary div{border:1px solid #999;padding:10px}.summary strong{display:block;font-size:24px}.attention{background:#fff7ed;border-left:4px solid #f97316;padding:12px 16px;margin:18px 0}.ai-commentary{background:#f0f4ff;border-left:4px solid #6366f1;padding:16px 20px;margin:18px 0;border-radius:4px}.ai-commentary h2{margin:0 0 8px;border:none;padding:0}.ai-commentary p{margin:4px 0;line-height:1.8;white-space:pre-line}.ai-commentary .note{font-size:12px;color:#888;margin-top:8px}@media print{button{display:none}body{margin:0}.summary{grid-template-columns:repeat(3,1fr)}table,.print-task-card,.schedule-print-slot{break-inside:avoid;page-break-inside:avoid}}';

const PERIOD_LABELS = { none: "不限周期", daily: "每日", weekly: "每周", monthly: "每月", once: "一次性" };
const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const TASK_STATUS_LABELS = { approved: "通过", pending: "待审核", rejected: "未通过" };
const REWARD_STATUS_LABELS = { pending: "待核销", redeemed: "已核销", cancelled: "已取消" };

const periodText = (value) => PERIOD_LABELS[value] || String(value || "");
const weekdaysText = (value) => normalizeWeekdays(value).map((day) => WEEKDAY_LABELS[day]).join("、");
const signedText = (value) => `${Number(value || 0) > 0 ? "+" : ""}${Number(value || 0)}`;
const reportDateText = (value, offset) => localTimeText(value, offset).slice(0, 10);
const fmtTime = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function htmlResponse(html) {
    return new Response(html, {
        headers: withSecurityHeaders({ "content-type": "text/html; charset=utf-8" }, { isHtml: true })
    });
}

function completionStandards(row) {
    try {
        return normalizeCompletionStandards(JSON.parse(row.completion_standards_json || "[]"));
    } catch {
        return [];
    }
}

function scheduleTaskCardHtml(item) {
    const meta = `${escapeHtml(item.category_name || "未分类")} · ${escapeHtml(periodText(item.period))}最多${Number(item.limit_count || 1)}次 · ${Number(item.points || 0)}分${item.is_required ? ` · 必做${Number(item.required_count || 1)}次` : ""}`;
    const description = item.description ? `<small>${escapeHtml(item.description)}</small>` : "";
    return `<div class="print-task-card"><strong>${escapeHtml(item.title)}</strong><small>${meta}</small>${description}</div>`;
}

function schedulePlanBlockHtml(slot) {
    const plain = sanitizeSchedulePlanText(slot.plan_html || "");
    return plain
        ? `<div class="print-plan">${escapeHtml(plain)}</div>`
        : '<div class="print-plan"><span style="color:#777">暂无计划</span></div>';
}

export async function renderChildExportPrint(env, parentId, childId) {
    await ensureRequiredTaskSchema(env);
    const child = await env.DB.prepare("SELECT id, display_name FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL")
        .bind(childId, parentId).first();
    if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
    const reportSections = await getParentReportContentSettings(env, parentId);
    const [tasks, rewards, feedbackTemplates] = await Promise.all([
        env.DB.prepare(`SELECT t.*, tc.name category_name FROM tasks t
JOIN task_assignees ta ON ta.task_id=t.id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE ta.child_id=? AND t.parent_id=? AND t.deleted_at IS NULL AND t.is_active=1
ORDER BY t.is_required DESC, tc.name, t.created_at DESC`).bind(child.id, parentId).all(),
        env.DB.prepare(`SELECT r.*,
  (SELECT GROUP_CONCAT(t.title || '×' || rp.required_count, '、') FROM reward_prerequisites rp JOIN tasks t ON t.id=rp.task_id WHERE rp.reward_id=r.id) prerequisites,
  (SELECT a2.title FROM achievements a2 WHERE a2.unlock_reward_id=r.id AND a2.is_active=1 AND a2.deleted_at IS NULL LIMIT 1) required_achievement
FROM rewards r
JOIN reward_assignees ra ON ra.reward_id=r.id
WHERE ra.child_id=? AND r.parent_id=? AND r.deleted_at IS NULL AND r.is_active=1
ORDER BY r.cost_points, r.created_at DESC`).bind(child.id, parentId).all(),
        env.DB.prepare("SELECT * FROM feedback_templates WHERE parent_id=? AND deleted_at IS NULL AND is_active=1 ORDER BY kind, created_at DESC").bind(parentId).all()
    ]);
    const taskSets = (await listTaskSets(env, parentId)).filter((set) => Number(set.is_active) !== 0 && set.eligibleChildIds.includes(child.id));
    const table = (headers, rows) => `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const taskRule = (item) => {
        const grading = item.grading_mode === "completion"
            ? completionStandards(item).map((rule) => `${rule.label}${rule.points}分`).join("；")
            : `固定${item.points}分`;
        const required = item.is_required ? `；必做${item.required_count || 1}次，未达标扣${item.required_penalty_points || 0}分` : "";
        return `${periodText(item.period)}最多${item.limit_count || 1}次；${grading}${required}；${submissionDeadlineText(item.period, normalizeTaskSubmissionDeadline(item.period, item.submission_deadline_json)) || "无提交截止"}`;
    };
    const rewardRule = (item) => [
        `${periodText(item.limit_period)}${item.limit_count ? `最多${item.limit_count}次` : ""}`,
        item.prerequisites ? `前置任务：${item.prerequisites}` : "",
        item.required_achievement ? `所需成就：${item.required_achievement}` : ""
    ].filter(Boolean).join("；");
    const setRows = taskSets.map((set) => [
        set.title,
        set.members.map((member) => member.title).join("、"),
        set.bonusPoints > 0 ? `额外 +${set.bonusPoints} 分` : "无额外加分",
        `${set.windowType === "daily" ? "每日" : set.windowType === "weekly" ? "每周" : "每月"}全员达标自动发奖`,
        set.description || ""
    ]);
    const offset = await timezoneOffsetMinutes(env);
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(child.display_name)} 打印清单</title><style>${PRINT_A4_STYLE}</style></head><body><button onclick="window.print()">打印</button><h1>${escapeHtml(child.display_name)} 当前规则清单</h1><p>仅展示当前启用内容；导出时间：${escapeHtml(localTimeText(nowIso(), offset))}</p>${setRows.length ? `<h2>任务集</h2>${table(["任务集", "子任务", "集齐奖励", "周期规则", "说明"], setRows)}` : ""}<h2>任务目标</h2>${table(["任务", "分类", "规则与积分", "可做星期", "说明"], tasks.results.map((item) => [item.title, item.category_name || "未分类", taskRule(item), weekdaysText(item.enabled_weekdays), item.description || ""]))}<h2>可兑换奖励</h2>${table(["奖励", "所需积分", "兑换规则", "核销星期", "说明"], rewards.results.map((item) => [item.title, item.cost_points, rewardRule(item), weekdaysText(item.redeem_weekdays), item.description || ""]))}<h2>行为约定</h2>${table(["类型", "条款", "积分", "说明"], feedbackTemplates.results.map((item) => [item.kind === "praise" ? "表扬" : "批评", item.title, `${item.kind === "praise" ? "+" : "-"}${Math.abs(Number(item.points || 0))}`, item.description || ""]))}</body></html>`;
    const visibleHtml = [
        [reportSections.checklist.taskSets, /<h2>任务集<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.checklist.tasks, /<h2>任务目标<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.checklist.rewards, /<h2>可兑换奖励<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.checklist.feedback, /<h2>行为约定<\/h2><table>[\s\S]*?<\/table>/]
    ].reduce((output, [included, pattern]) => (included ? output : output.replace(pattern, "")), html);
    return htmlResponse(visibleHtml);
}

export async function renderChildSchedulePrint(env, parentId, childId) {
    await Promise.all([ensureRequiredTaskSchema(env), ensureChildScheduleSchema(env)]);
    const child = await env.DB.prepare("SELECT id, display_name FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL")
        .bind(childId, parentId).first();
    if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
    const slots = (await env.DB.prepare("SELECT * FROM child_schedule_slots WHERE child_id=? ORDER BY sort_order, created_at").bind(child.id).all()).results;
    const slotIds = slots.map((s) => s.id);
    let items = [];
    if (slotIds.length) {
        const placeholders = slotIds.map(() => "?").join(",");
        items = (await env.DB.prepare(`SELECT csi.*, t.title, t.points, t.period, t.limit_count, t.is_required, t.required_count, t.description, tc.name category_name
FROM child_schedule_items csi
JOIN tasks t ON t.id=csi.task_id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE csi.slot_id IN (${placeholders}) AND csi.child_id=?
ORDER BY csi.sort_order, csi.created_at`).bind(...slotIds, child.id).all()).results;
    }
    const scheduledTaskIds = new Set(items.map((item) => item.task_id));
    const unscheduled = (await env.DB.prepare(`SELECT t.id, t.title, t.points, t.period, t.limit_count, t.description, tc.name category_name
FROM tasks t
JOIN task_assignees ta ON ta.task_id=t.id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE ta.child_id=? AND t.parent_id=? AND t.deleted_at IS NULL AND t.is_active=1
ORDER BY tc.name, t.created_at DESC`).bind(child.id, parentId).all()).results.filter((t) => !scheduledTaskIds.has(t.id));
    const offset = await timezoneOffsetMinutes(env);
    const slotBlocks = slots.map((slot) => {
        const slotItems = items.filter((item) => item.slot_id === slot.id);
        const taskCards = slotItems.length ? `<div class="print-card-grid">${slotItems.map(scheduleTaskCardHtml).join("")}</div>` : '<p style="color:#777">暂无可完成任务</p>';
        return `<section class="schedule-print-slot"><h2>${escapeHtml(fmtTime(slot.start_minutes))} - ${escapeHtml(fmtTime(slot.end_minutes))} ${escapeHtml(slot.title || "未命名时段")}</h2><h3>计划</h3>${schedulePlanBlockHtml(slot)}<h3>可完成任务</h3>${taskCards}</section>`;
    });
    const unscheduledHtml = unscheduled.length ? `<h2>未安排任务</h2><div class="print-card-grid">${unscheduled.map(scheduleTaskCardHtml).join("")}</div>` : "";
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(child.display_name)} 当前日程模板</title><style>${PRINT_A4_STYLE}</style></head><body><button onclick="window.print()">打印</button><h1>${escapeHtml(child.display_name)} 当前日程模板</h1><p>这是当前每日安排模板，并非历史执行记录；导出时间：${escapeHtml(localTimeText(nowIso(), offset))}</p>${slots.length ? slotBlocks.join("") : "<p>暂无日程安排</p>"}${unscheduledHtml}</body></html>`;
    return htmlResponse(html);
}

export async function renderChildGrowthReport(env, parentId, childId, url) {
    const child = await env.DB.prepare("SELECT id, display_name, ai_enabled, gender, birth_date, parent_id FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL")
        .bind(childId, parentId).first();
    if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
    const offset = await timezoneOffsetMinutes(env);
    const period = url.searchParams.get("period") === "monthly" ? "monthly" : "weekly";
    const reportSections = (await getParentReportContentSettings(env, parentId))[period];
    const anchor = url.searchParams.get("anchor");
    const range = anchor ? reportWindowRange(period, anchor, offset) : previousCompletedReportRange(period, nowIso(), offset);
    const periodKey = range.label;
    const reportData = await collectReportComparison(env, child, period, range, offset);
    const { ledger, tasks, rewards, feedback, achievements, requiredEvents, summary, previousSummary, pointBreakdown } = reportData;
    await ensureChildScheduleSchema(env);
    const scheduleSlots = (await env.DB.prepare("SELECT * FROM child_schedule_slots WHERE child_id=? ORDER BY sort_order, created_at").bind(child.id).all()).results;
    const scheduleItems = scheduleSlots.length
        ? (await env.DB.prepare(`SELECT csi.*, t.title, t.points, t.period, t.limit_count, t.is_required, t.required_count, t.description, tc.name category_name
FROM child_schedule_items csi
JOIN tasks t ON t.id=csi.task_id
LEFT JOIN task_categories tc ON tc.id=t.category_id
WHERE csi.child_id=? ORDER BY csi.sort_order, csi.created_at`).bind(child.id).all()).results
        : [];
    const scheduleSection = scheduleSlots.length ? `<h2>当前日程模板（参考）</h2><p>以下为当前每日安排，不代表本报告周期的历史执行记录。</p>${scheduleSlots.map((slot) => {
        const slotItems = scheduleItems.filter((item) => item.slot_id === slot.id);
        const taskCards = slotItems.length ? `<div class="print-card-grid">${slotItems.map(scheduleTaskCardHtml).join("")}</div>` : '<p style="color:#777">暂无可完成任务</p>';
        return `<section class="schedule-print-slot"><h3>${escapeHtml(fmtTime(slot.start_minutes))} - ${escapeHtml(fmtTime(slot.end_minutes))} ${escapeHtml(slot.title || "未命名时段")}</h3><h4>计划</h4>${schedulePlanBlockHtml(slot)}<h4>可完成任务</h4>${taskCards}</section>`;
    }).join("")}` : "";
    const tableHtml = (headers, rows) => `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}">暂无记录</td></tr>`}</tbody></table>`;
    const reportTitle = period === "monthly" ? "月度报告" : "周度报告";
    const rateText = (value) => (value === null || value === undefined ? "暂无已审核记录" : `${value}%`);
    const deltaText = (current, previous) => signedText(Number(current || 0) - Number(previous || 0));
    const actionItems = [];
    if (summary.pending) actionItems.push(`有 ${summary.pending} 项任务待审核，请先完成审核后再做最终复盘。`);
    for (const item of tasks.filter((row) => row.status === "rejected").slice(0, 5)) {
        actionItems.push(`关注任务「${item.title}」${item.review_note ? `：${item.review_note}` : "，明确下次完成标准。"}`);
    }
    for (const item of requiredEvents.slice(0, 5)) {
        actionItems.push(`必做任务「${item.title}」实际 ${item.actual_count}/${item.required_count}${Number(item.penalty_points) > 0 ? `，记录扣分 ${item.penalty_points}` : "，已记录未扣分"}。`);
    }
    if (!actionItems.length) actionItems.push("本期没有待审核、驳回或必做异常记录，可从表现最好的分类继续巩固。");
    const actionSection = `<div class="attention"><strong>待处理与改进</strong><ul>${actionItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`;
    const rewardImpact = (item) => ledger.filter((row) => row.source_id === item.id && ["reward", "reward_cancel", "reward_refund"].includes(row.source_type)).reduce((sum, row) => sum + Number(row.amount || 0), 0);
    const requiredStatus = (item) => (Number(item.penalty_points) ? `未达标，扣${item.penalty_points}分` : "已记录未扣分");
    let commentary = "";
    if (child.ai_enabled) {
        try {
            const config = await getParentAiServiceConfig(env, child.parent_id);
            if (config.baseUrl && config.apiKey && config.model) {
                await ensureAiReportCommentaries(env);
                const hash = aiReportConfigHash(config, period);
                const cached = await env.DB.prepare(`SELECT commentary, config_hash FROM ai_report_commentaries
                    WHERE parent_id=? AND child_id=? AND period_key=? AND period_type=?
                    ORDER BY (config_hash=?) DESC, generated_at DESC, rowid DESC LIMIT 1`)
                    .bind(parentId, child.id, periodKey, period, hash).first();
                if (cached?.commentary && (!config.privacyVersion || cached.config_hash.startsWith(`v3:${config.privacyVersion}:`))) {
                    commentary = (cached.config_hash === hash ? "" : "【等待更新】") + cached.commentary;
                }
            }
        } catch (error) {
            console.warn("AI report commentary skipped:", error?.message || error);
        }
    }
    const facts = new Map([
        ["审核", `通过 ${summary.approved} 项，驳回 ${summary.rejected} 项，待审核 ${summary.pending} 项，已审核通过率 ${rateText(summary.approvalRate)}`],
        ["积分", `本期净积分 ${signedText(summary.netPoints)}，当前余额 ${reportData.currentBalance}`],
        ["反馈", `表扬 ${summary.praiseCount} 次，批评 ${summary.criticismCount} 次`],
        ["成就", `本期新解锁 ${summary.achievementCount} 项成就`]
    ]);
    const verifiedText = commentary.split(/\r?\n/).map((line) => {
        const tag = line.match(/【(审核|积分|反馈|成就)】/);
        const text = escapeHtml(line);
        return tag ? `<p>${text}</p><details><summary>核对${tag[1]}依据</summary>${escapeHtml(facts.get(tag[1]))}</details>` : `<p>${text}</p>`;
    }).join("");
    const commentarySection = commentary ? `<div class="ai-commentary"><h2>AI 评语</h2>${verifiedText}<details><summary>核对本期全部统计</summary>${escapeHtml([...facts.values()].join("。"))}</details><p class="note">* 评语由 AI 生成，仅供参考</p></div>` : "";
    const inclusiveEnd = new Date(new Date(range.end).getTime() - 1).toISOString();
    const comparisonRows = [
        ["任务通过", summary.approved, previousSummary.approved, deltaText(summary.approved, previousSummary.approved)],
        ["已审核通过率", rateText(summary.approvalRate), rateText(previousSummary.approvalRate), summary.approvalRate === null || previousSummary.approvalRate === null ? "—" : `${deltaText(summary.approvalRate, previousSummary.approvalRate)}个百分点`],
        ["净积分", signedText(summary.netPoints), signedText(previousSummary.netPoints), deltaText(summary.netPoints, previousSummary.netPoints)],
        ["表扬", summary.praiseCount, previousSummary.praiseCount, deltaText(summary.praiseCount, previousSummary.praiseCount)],
        ["批评", summary.criticismCount, previousSummary.criticismCount, deltaText(summary.criticismCount, previousSummary.criticismCount)],
        ["解锁成就", summary.achievementCount, previousSummary.achievementCount, deltaText(summary.achievementCount, previousSummary.achievementCount)]
    ];
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(child.display_name)} ${reportTitle}</title><style>${PRINT_A4_STYLE}</style></head><body><button onclick="window.print()">打印</button><h1>${escapeHtml(child.display_name)} ${reportTitle}</h1><p>周期：${escapeHtml(reportDateText(range.start, offset))} 至 ${escapeHtml(reportDateText(inclusiveEnd, offset))}；生成时间：${escapeHtml(localTimeText(nowIso(), offset))}</p><div class="summary"><div><span>当前积分</span><strong>${reportData.currentBalance}</strong></div><div><span>本期净积分</span><strong>${signedText(summary.netPoints)}</strong></div><div><span>已审核通过率</span><strong>${rateText(summary.approvalRate)}</strong></div><div><span>待审核</span><strong>${summary.pending}</strong></div><div><span>任务通过</span><strong>${summary.approved}</strong></div><div><span>成就解锁</span><strong>${summary.achievementCount}</strong></div></div>${actionSection}${commentarySection}<h2>与上一周期对比</h2>${tableHtml(["指标", "本期", "上期", "变化"], comparisonRows)}<h2>任务明细</h2>${tableHtml(["任务", "分类", "状态", "实际积分", "审核意见", "提交时间"], tasks.map((item) => [item.title, item.category_name || "未分类", TASK_STATUS_LABELS[item.status] || item.status, item.status === "approved" ? signedText(item.awardedPoints) : "—", item.review_note || item.awardNote || "", localTimeText(item.submitted_at, offset)]))}<h2>分类完成</h2>${tableHtml(["分类", "通过次数"], reportData.categoryCounts)}<h2>积分来源</h2>${tableHtml(["来源", "记录数", "积分变化"], pointBreakdown.map((item) => [item.label, item.count, signedText(item.points)]))}${requiredEvents.length ? `<h2>必做任务异常</h2>${tableHtml(["任务", "周期", "实际/要求", "结果"], requiredEvents.map((item) => [item.title, item.period_key, `${item.actual_count}/${item.required_count}`, requiredStatus(item)]))}` : ""}<h2>积分明细</h2>${tableHtml(["来源", "内容", "积分变化", "时间"], ledger.map((item) => [item.sourceTypeLabel, item.sourceLabel, signedText(item.amount), item.localCreatedAt]))}<h2>奖励记录</h2>${tableHtml(["奖励", "状态", "积分影响", "申请时间"], rewards.map((item) => [item.title, REWARD_STATUS_LABELS[item.status] || item.status, signedText(rewardImpact(item)), localTimeText(item.requested_at, offset)]))}<h2>表扬与批评</h2>${tableHtml(["类型", "条款", "积分影响", "时间"], feedback.map((item) => [item.source_type === "praise" ? "表扬" : "批评", item.sourceLabel || item.note || "", signedText(item.amount), item.localCreatedAt]))}<h2>成就解锁</h2>${tableHtml(["成就", "解锁时间"], achievements.map((item) => [item.title, localTimeText(item.unlocked_at, offset)]))}${scheduleSection}</body></html>`;
    const visibleReportHtml = [
        [reportSections.actionItems, /<div class="attention">[\s\S]*?<\/div>/],
        [reportSections.aiCommentary, /<div class="ai-commentary">[\s\S]*?<\/div>/],
        [reportSections.comparison, /<h2>与上一周期对比<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.taskDetails, /<h2>任务明细<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.categorySummary, /<h2>分类完成<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.pointSources, /<h2>积分来源<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.requiredTaskExceptions, /<h2>必做任务异常<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.ledgerDetails, /<h2>积分明细<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.rewards, /<h2>奖励记录<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.feedback, /<h2>表扬与批评<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.achievements, /<h2>成就解锁<\/h2><table>[\s\S]*?<\/table>/],
        [reportSections.scheduleTemplate, /<h2>当前日程模板（参考）<\/h2>[\s\S]*?(?=<\/body>)/]
    ].reduce((output, [included, pattern]) => (included ? output : output.replace(pattern, "")), html);
    return htmlResponse(visibleReportHtml);
}
