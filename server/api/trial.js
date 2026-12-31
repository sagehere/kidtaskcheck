import { readFileSync } from "node:fs";
import { ensureArchiveFacts, oncePerDb } from "./utils.js";
import { localDateKey, periodKey, reportWindowRange } from "../../src/lib/domain.js";

export function ensureTrial(env) {
    return oncePerDb(env, "family-trial", () => env.DB.exec(
        readFileSync(new URL("../../migrations/0044_family_trial.sql", import.meta.url), "utf8")
    ));
}

export async function weeklyProgress(env, actor, taskId, offset) {
    await ensureArchiveFacts(env);
    const current = reportWindowRange("weekly", undefined, offset);
    const previous = reportWindowRange("weekly", new Date(Date.parse(current.start) - 1), offset);
    const rows = (await env.DB.prepare(`
        SELECT submitted_at AS stamp FROM task_submissions
        WHERE parent_id=? AND task_id=? AND child_id=? AND status='approved'
        UNION ALL
        SELECT event_at AS stamp FROM activity_archive_facts
        WHERE parent_id=? AND child_id=? AND event_type='task' AND json_extract(data_json,'$.task_id')=?`)
        .bind(actor.parent_id, taskId, actor.id, actor.parent_id, actor.id, taskId).all()).results;
    const missing = (await env.DB.prepare(`
        SELECT DISTINCT month_key FROM activity_archives
        WHERE parent_id=? AND child_id=? AND history_complete=0`)
        .bind(actor.parent_id, actor.id).all()).results;
    const incomplete = new Set();
    for (const { month_key } of missing) {
        const [year, month] = month_key.split("-").map(Number);
        for (let day = Date.UTC(year, month - 1, 1); day < Date.UTC(year, month, 1); day += 86400000) {
            incomplete.add(periodKey("weekly", new Date(day), 0));
        }
    }
    const weeks = new Map();
    for (const row of rows) {
        const week = periodKey("weekly", row.stamp, offset);
        const date = localDateKey(row.stamp, offset);
        if (!weeks.has(week)) weeks.set(week, new Set());
        weeks.get(week).add(date);
    }
    const count = (week) => (incomplete.has(week) ? null : weeks.get(week)?.size ?? 0);
    let best = null;
    for (const [week, days] of weeks) {
        if (week < current.label && !incomplete.has(week)) best = Math.max(best ?? 0, days.size);
    }
    return { current: count(current.label), previous: count(previous.label), best, incomplete: missing.length > 0 };
}
