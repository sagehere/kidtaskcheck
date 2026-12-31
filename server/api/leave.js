import { readFileSync } from "node:fs";
import { localDateKey } from "../../src/lib/domain.js";
import { oncePerDb, timezoneOffsetMinutes, ok, fail, DAY_MS } from "./utils.js";

export async function leaveDays(env, parentId, childId) {
    await oncePerDb(env, "child-leave", () => env.DB.exec(readFileSync(new URL("../../migrations/0048_child_leave.sql", import.meta.url), "utf8")));
    const rows = await env.DB.prepare("SELECT day FROM child_leave WHERE parent_id=? AND child_id=? ORDER BY day").bind(parentId, childId).all();
    return new Set(rows.results.map((row) => row.day));
}

function isValidDateKey(value) {
    return typeof value === "string"
        && /^\d{4}-\d\d-\d\d$/.test(value)
        && Number.isFinite(Date.parse(value))
        && new Date(value).toISOString().slice(0, 10) === value;
}

export async function leaveRoute(env, parentId, input) {
    const { childId, start, end, revoke = false } = input || {};
    const offset = await timezoneOffsetMinutes(env);
    const today = localDateKey(undefined, offset);
    if (typeof childId !== "string" || !await env.DB.prepare("SELECT 1 FROM children WHERE parent_id=? AND id=? AND deleted_at IS NULL").bind(parentId, childId).first()) {
        return fail("NOT_FOUND", "未找到孩子", 404);
    }
    const days = await leaveDays(env, parentId, childId);
    if (start === undefined && end === undefined) {
        return ok({ today, dates: [...days].filter((day) => day >= today) });
    }
    if (!isValidDateKey(start) || !isValidDateKey(end) || start < today || end < start || Date.parse(end) - Date.parse(start) >= 366 * DAY_MS || typeof revoke !== "boolean") {
        return fail("BAD_RANGE", "请选择今天起最多 366 天的有效日期");
    }
    const changes = [];
    for (let ts = Date.parse(start); ts <= Date.parse(end); ts += DAY_MS) {
        const day = new Date(ts).toISOString().slice(0, 10);
        if (days.has(day) === revoke) changes.push(day);
    }
    if (!changes.length) {
        return fail("NO_CHANGE", "所选日期无需变更");
    }
    const sql = revoke
        ? "DELETE FROM child_leave WHERE parent_id=? AND child_id=? AND day=?"
        : "INSERT OR IGNORE INTO child_leave(parent_id, child_id, day) VALUES(?, ?, ?)";
    for (const day of changes) {
        await env.DB.prepare(sql).bind(parentId, childId, day).run();
    }
    const updated = await leaveDays(env, parentId, childId);
    return ok({
        childId,
        today,
        changes,
        revoke,
        dates: [...updated].filter((day) => day >= today)
    });
}
