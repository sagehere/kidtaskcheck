import { ok, fail, body, cookie, id, nowIso, requireRole, hashPassword, verifyPassword, validatePasswordStrength, hashSessionToken, usernameExists, clampTimezoneOffset, timezoneOffsetMinutes, timezoneLabel, validateInput, INPUT_RULES, validateEnum, ensureSystemErrorLogs, cleanupSystemErrorLogs, getMaintenanceStats, ensureParentDelegatesSchema } from "../utils.js";

function parseMetadata(value) {
    if (!value) return null;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

export async function handleAdminRoutes(path, method, request, env, actor) {
    if (path === "/admin/users" && method === "GET") {
        requireRole(actor, ["admin"]);
        return ok((await env.DB.prepare("SELECT id, username, display_name, status, created_at FROM users WHERE role='parent' AND deleted_at IS NULL ORDER BY created_at DESC").all()).results);
    }
    if (path === "/admin/profile" && method === "PATCH") {
        const a = requireRole(actor, ["admin"]);
        const input = await body(request);
        const currentPassword = String(input.currentPassword || "");
        if (!currentPassword)
            return fail("BAD_REQUEST", "请输入当前密码");
        const admin = await env.DB.prepare("SELECT * FROM users WHERE id=? AND role='admin' AND status='active' AND deleted_at IS NULL").bind(a.id).first();
        if (!admin)
            return fail("NOT_FOUND", "管理员账号不存在", 404);
        if (!(await verifyPassword(currentPassword, admin.password_hash)))
            return fail("BAD_CREDENTIALS", "当前密码不正确", 401);
        const username = String(input.username || "").trim();
        const usernameErr = validateInput(username, INPUT_RULES.username, "账号");
        if (usernameErr)
            return fail("BAD_REQUEST", usernameErr);
        if (await usernameExists(env, username, `user:${admin.id}`))
            return fail("USERNAME_EXISTS", "账号已存在，请换一个用户名", 409);
        const displayName = String(input.displayName || "").trim() || username;
        const newPassword = String(input.newPassword || "");
        if (newPassword) {
            const pwErr = validatePasswordStrength(newPassword, "新密码");
            if (pwErr) return fail("BAD_REQUEST", pwErr);
        }
        const passwordHash = newPassword ? await hashPassword(newPassword) : admin.password_hash;
        const currentToken = cookie(request, "session");
        const keepHash = currentToken ? hashSessionToken(currentToken) : "";
        await env.DB.transaction(async () => {
            await env.DB.prepare("UPDATE users SET username=?, display_name=?, password_hash=?, updated_at=? WHERE id=? AND role='admin'")
                .bind(username, displayName, passwordHash, nowIso(), admin.id)
                .run();
            if (newPassword) {
                await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=? AND token NOT IN (?, ?)")
                    .bind(admin.id, keepHash, currentToken || "")
                    .run();
            }
        });
        return ok({ id: admin.id, username, displayName, role: "admin" });
    }
    if (path === "/admin/maintenance-stats" && method === "GET") {
        requireRole(actor, ["admin"]);
        return ok(await getMaintenanceStats(env));
    }
    if (path === "/admin/system-settings") {
        requireRole(actor, ["admin"]);
        if (method === "GET") {
            const offset = await timezoneOffsetMinutes(env);
            return ok({ timezoneOffsetMinutes: offset, timezoneLabel: timezoneLabel(offset) });
        }
        if (method === "PATCH") {
            const input = await body(request);
            const offset = clampTimezoneOffset(input.timezoneOffsetMinutes);
            if (!Number.isFinite(offset) || offset % 15 !== 0)
                return fail("BAD_REQUEST", "请输入有效时区，最小单位为 15 分钟");
            await env.DB.prepare("INSERT INTO system_settings (key, value, updated_at) VALUES ('timezone_offset_minutes', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
                .bind(String(offset), nowIso())
                .run();
            return ok({ timezoneOffsetMinutes: offset, timezoneLabel: timezoneLabel(offset) });
        }
    }
    if (path === "/admin/system-error-logs") {
        requireRole(actor, ["admin"]);
        await ensureSystemErrorLogs(env);
        if (method === "GET") {
            const url = new URL(request.url);
            const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 80)));
            const rows = await env.DB.prepare(`SELECT id, level, source, message, stack, status, method, path, actor_type, actor_id, metadata_json, created_at
FROM system_error_logs
ORDER BY created_at DESC
LIMIT ?`)
                .bind(limit)
                .all();
            return ok(rows.results.map((row) => ({
                ...row,
                metadata: parseMetadata(row.metadata_json)
            })));
        }
        if (method === "POST") {
            await cleanupSystemErrorLogs(env);
            return ok(true);
        }
    }
    if (path === "/admin/users" && method === "POST") {
        requireRole(actor, ["admin"]);
        const input = await body(request);
        const err = validateInput(input.username, INPUT_RULES.username, "账号")
            || validateInput(input.displayName, INPUT_RULES.displayName, "显示名")
            || validatePasswordStrength(input.password, "密码");
        if (err) return fail("BAD_REQUEST", err);
        const username = String(input.username || "").trim();
        if (await usernameExists(env, username))
            return fail("USERNAME_EXISTS", "账号已存在，请换一个用户名", 409);
        await env.DB.prepare("INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, 'parent', ?)")
            .bind(id(), username, await hashPassword(String(input.password)), String(input.displayName || "").trim() || username)
            .run();
        return ok(true);
    }
    const userDelete = path.match(/^\/admin\/users\/([^/]+)$/);
    if (userDelete && method === "DELETE") {
        requireRole(actor, ["admin"]);
        const parentId = userDelete[1];
        await ensureParentDelegatesSchema(env);
        await env.DB.transaction(async () => {
            const now = nowIso();
            await env.DB.prepare("UPDATE users SET deleted_at=?, status='disabled', updated_at=? WHERE id=? AND role='parent'").bind(now, now, parentId).run();
            await env.DB.prepare("UPDATE children SET deleted_at=?, status='disabled', updated_at=? WHERE parent_id=?").bind(now, now, parentId).run();
            await env.DB.prepare("UPDATE parent_delegates SET deleted_at=?, status='disabled', updated_at=? WHERE parent_id=?").bind(now, now, parentId).run();
            for (const table of ["tasks", "rewards", "achievements"]) {
                await env.DB.prepare(`UPDATE ${table} SET deleted_at=?, is_active=0 WHERE parent_id=?`).bind(now, parentId).run();
            }
            await env.DB.prepare("UPDATE task_categories SET is_active=0 WHERE owner_id=?").bind(parentId).run();
            await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=?").bind(parentId).run();
            await env.DB.prepare("DELETE FROM sessions WHERE actor_type='child' AND actor_id IN (SELECT id FROM children WHERE parent_id=?)").bind(parentId).run();
            await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id IN (SELECT 'delegate:' || id FROM parent_delegates WHERE parent_id=?)").bind(parentId).run();
        });
        return ok(true);
    }
    const userPatch = path.match(/^\/admin\/users\/([^/]+)$/);
    if (userPatch && method === "PATCH") {
        requireRole(actor, ["admin"]);
        const input = await body(request);
        const parentId = userPatch[1];
        if (input.password) {
            const pwErr = validatePasswordStrength(input.password, "密码");
            if (pwErr) return fail("BAD_REQUEST", pwErr);
        }
        if (input.displayName !== undefined) {
            const nameErr = validateInput(input.displayName, INPUT_RULES.displayName, "显示名");
            if (nameErr) return fail("BAD_REQUEST", nameErr);
        }
        if (input.status) {
            const statusErr = validateEnum(input.status, ["active", "disabled"], "状态");
            if (statusErr) return fail("BAD_REQUEST", statusErr);
        }
        await ensureParentDelegatesSchema(env);
        await env.DB.transaction(async () => {
            const now = nowIso();
            if (input.password) {
                await env.DB.prepare("UPDATE users SET password_hash=?, updated_at=? WHERE id=? AND role='parent'")
                    .bind(await hashPassword(String(input.password)), now, parentId).run();
                await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=?").bind(parentId).run();
            }
            if (input.displayName) {
                await env.DB.prepare("UPDATE users SET display_name=?, updated_at=? WHERE id=? AND role='parent'")
                    .bind(String(input.displayName).trim(), now, parentId).run();
            }
            if (input.status) {
                await env.DB.prepare("UPDATE users SET status=?, updated_at=? WHERE id=? AND role='parent'")
                    .bind(input.status, now, parentId).run();
                if (input.status === "disabled") {
                    await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=?").bind(parentId).run();
                    await env.DB.prepare("DELETE FROM sessions WHERE actor_type='child' AND actor_id IN (SELECT id FROM children WHERE parent_id=?)").bind(parentId).run();
                    await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id IN (SELECT 'delegate:' || id FROM parent_delegates WHERE parent_id=?)").bind(parentId).run();
                }
            }
        });
        return ok(true);
    }
    return null;
}
