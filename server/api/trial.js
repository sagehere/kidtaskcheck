import { readFileSync } from "node:fs";
import { ensureArchiveFacts, oncePerDb } from "./utils.js";
import { localDateKey, periodKey, reportWindowRange } from "../../src/lib/domain.js";

export function ensureTrial(env) {
    return oncePerDb(env, "family-trial", () => env.DB.exec(
        readFileSync(new URL("../../migrations/0044_family_trial.sql", import.meta.url), "utf8")
    ));
}

export async function familyGoal(env, parentId, childId = null) {
    await ensureTrial(env);
    return env.DB.prepare(`SELECT g.task_id,g.days,t.title FROM family_goals g
        JOIN tasks t ON t.id=g.task_id AND t.parent_id=g.parent_id
        WHERE g.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL
        AND (? IS NULL OR EXISTS (SELECT 1 FROM task_assignees WHERE task_id=t.id AND child_id=?))`)
        .bind(parentId,childId,childId).first();
}

export async function weeklyProgress(env, actor, taskId, offset, family = false) {
    await ensureArchiveFacts(env);
    const current = reportWindowRange("weekly", undefined, offset);
    const previous = reportWindowRange("weekly", new Date(Date.parse(current.start)-1), offset);
    const childId = family ? null : actor.id;
    const start = family ? current.start : "";
    const args = [actor.parent_id,taskId,childId,childId];
    const rows = (await env.DB.prepare(`WITH participants AS (
        SELECT c.id FROM children c JOIN task_assignees a ON a.child_id=c.id
        WHERE c.parent_id=? AND a.task_id=? AND c.deleted_at IS NULL AND c.status='active'
        AND (? IS NULL OR c.id=?)
    )
    SELECT child_id,submitted_at stamp FROM task_submissions WHERE parent_id=? AND task_id=?
        AND status='approved' AND child_id IN participants AND (?='' OR datetime(submitted_at)>=datetime(?))
    UNION ALL SELECT child_id,event_at FROM activity_archive_facts WHERE parent_id=? AND event_type='task'
        AND child_id IN participants AND (?='' OR datetime(event_at)>=datetime(?))
        AND json_extract(data_json,'$.task_id')=?`).bind(...args,actor.parent_id,taskId,start,start,actor.parent_id,start,start,taskId).all()).results;
    const missing = (await env.DB.prepare(`SELECT DISTINCT month_key FROM activity_archives
        WHERE parent_id=? AND history_complete=0 AND child_id IN (
            SELECT c.id FROM children c JOIN task_assignees a ON a.child_id=c.id
            WHERE c.parent_id=? AND a.task_id=? AND c.deleted_at IS NULL AND c.status='active'
            AND (? IS NULL OR c.id=?))`).bind(actor.parent_id,...args).all()).results;
    const incomplete = new Set();
    for (const {month_key} of missing) {
        const [year,month] = month_key.split("-").map(Number);
        for (let day=Date.UTC(year,month-1,1); day<Date.UTC(year,month,1); day+=86400000)
            incomplete.add(periodKey("weekly",new Date(day),0));
    }
    const weeks = new Map(), mine = new Set();
    for (const row of rows) {
        const week = periodKey("weekly",row.stamp,offset);
        const date = localDateKey(row.stamp,offset);
        if (!weeks.has(week)) weeks.set(week,new Set());
        weeks.get(week).add(date);
        if (week===current.label && row.child_id===actor.id) mine.add(date);
    }
    const count = week => incomplete.has(week) ? null : weeks.get(week)?.size ?? 0;
    if (family) return { total:count(current.label), mine:incomplete.has(current.label) ? null : mine.size };
    let best = null;
    for (const [week,days] of weeks)
        if (week<current.label && !incomplete.has(week)) best = Math.max(best ?? 0,days.size);
    return { current:count(current.label), previous:count(previous.label), best, incomplete:missing.length>0 };
}
