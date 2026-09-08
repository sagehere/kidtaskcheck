import { timezoneOffsetMinutes, oncePerDb } from "../utils.js";
import { periodKey } from "../../../src/lib/domain.js";
import { previousCompletedReportRange } from "./orchestrator.js";
import { ensureAiGenerationQueue, enqueueScheduledAiJobs, processAiGenerationQueue } from "./queue.js";
import { processCartoonReportJobs, processPrintChecklistImageJobs, processScheduleImageJobs } from "./cartoon-queue.js";

async function ensureAiScheduledRefreshRunsNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_scheduled_refresh_runs (
  job_type TEXT NOT NULL,
  period_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing',
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  triggered_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (job_type, period_key)
)`).run();
}
export function ensureAiScheduledRefreshRuns(env) {
    return oncePerDb(env, "ai-scheduled-refresh-runs", () => ensureAiScheduledRefreshRunsNow(env));
}

async function completeRun(env, jobType, periodKey, result, at) {
    await env.DB.prepare(`UPDATE ai_scheduled_refresh_runs
SET status=?, success_count=?, failed_count=?, last_error=?, completed_at=?
WHERE job_type=? AND period_key=?`)
        .bind(result.failed > 0 ? "completed_with_errors" : "completed", result.success, result.failed, result.lastError || null, at, jobType, periodKey)
        .run();
}

async function activeAiChildren(env) {
    const rows = await env.DB.prepare(`SELECT c.id,c.parent_id,c.display_name,c.ai_enabled,c.gender,c.birth_date
FROM children c JOIN users p ON p.id=c.parent_id
WHERE c.ai_enabled=1 AND c.status='active' AND c.deleted_at IS NULL AND p.status='active' AND p.deleted_at IS NULL
ORDER BY c.parent_id,c.created_at ASC`).all();
    return rows.results;
}

async function runJob(env, jobType, periodKey, triggeredAt, children, enqueueJobs) {
    await ensureAiScheduledRefreshRuns(env);
    await ensureAiGenerationQueue(env);
    return env.DB.transaction(async () => {
        const previous = await env.DB.prepare("SELECT status FROM ai_scheduled_refresh_runs WHERE job_type=? AND period_key=?").bind(jobType,periodKey).first();
        if (previous?.status === 'completed') return { jobType,periodKey,skipped:true,enqueued:0,existing:0 };
        await env.DB.prepare("INSERT OR IGNORE INTO ai_scheduled_refresh_runs (job_type,period_key,status,triggered_at) VALUES (?,?,'processing',?)").bind(jobType,periodKey,triggeredAt).run();
        const result = await enqueueScheduledAiJobs(env, children, enqueueJobs);
        await completeRun(env, jobType, periodKey, { success:result.enqueued+result.existing,failed:0,lastError:'' },triggeredAt);
        return { jobType,periodKey,skipped:false,...result };
    });
}

export async function runScheduledAiRefresh(env, scheduledAt = new Date()) {
    const offset = await timezoneOffsetMinutes(env);
    const triggeredAt = new Date(scheduledAt).toISOString();
    const queueRanges = {};
    const children = await activeAiChildren(env);
    const jobs = [];
    const dailyKey = periodKey("daily", triggeredAt, offset);
    await ensureAiScheduledRefreshRuns(env);
    // Old greetings have no value today; interrupted reports still need their batch completed.
    await env.DB.prepare("UPDATE ai_scheduled_refresh_runs SET status='completed', completed_at=? WHERE job_type='greeting_daily' AND period_key<? AND status='processing'").bind(triggeredAt,dailyKey).run();
    const interrupted = await env.DB.prepare("SELECT job_type,period_key FROM ai_scheduled_refresh_runs WHERE status='processing' AND job_type IN ('report_weekly','report_monthly') ORDER BY triggered_at LIMIT 20").all();
    for (const run of interrupted.results) {
        jobs.push(await runJob(env,run.job_type,run.period_key,triggeredAt,children,[{ type:run.job_type,periodKey:run.period_key }]));
    }
    jobs.push(
        await runJob(env, "greeting_daily", dailyKey, triggeredAt, children, [
            { type: "greeting", periodKey: dailyKey }
        ])
    );
    {
        const weeklyRange = previousCompletedReportRange("weekly", triggeredAt, offset);
        queueRanges[`report_weekly:${weeklyRange.label}`] = weeklyRange;
        jobs.push(
            await runJob(env, "report_weekly", weeklyRange.label, triggeredAt, children, [
                { type: "report_weekly", periodKey: weeklyRange.label }
            ])
        );
    }
    {
        const monthlyRange = previousCompletedReportRange("monthly", triggeredAt, offset);
        queueRanges[`report_monthly:${monthlyRange.label}`] = monthlyRange;
        jobs.push(
            await runJob(env, "report_monthly", monthlyRange.label, triggeredAt, children, [
                { type: "report_monthly", periodKey: monthlyRange.label }
            ])
        );
    }

    const queue = await processAiGenerationQueue(env, { offset, ranges: queueRanges });
    const cartoonQueue = await processCartoonReportJobs(env);
    const printChecklistQueue = await processPrintChecklistImageJobs(env);
    const scheduleImageQueue = await processScheduleImageJobs(env);
    return { skipped: jobs.length === 0, reason: jobs.length ? "" : "no_due_jobs", jobs, queue, cartoonQueue, printChecklistQueue, scheduleImageQueue };
}
