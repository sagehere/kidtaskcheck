import { json, ok, fail, body, cookie, id, nowIso, checkLoginRateLimit, verifyPassword, hashPassword, sessionCookie, ensureParentDelegatesSchema, sessionDurationDays, sessionExpiresAt, isRememberedSession, renewRememberedSession, hashSessionToken, clientIpFromRequest } from "../utils.js";

export async function handleAuthRoutes(path, method, request, env, actor) {
    if (path === "/auth/me" && method === "GET") {
        const token = cookie(request, "session");
        if (actor && token) {
            const hashed = hashSessionToken(token);
            const session = await env.DB.prepare("SELECT * FROM sessions WHERE token IN (?, ?) AND expires_at > ?")
                .bind(hashed, token, nowIso()).first();
            if (session) {
                if (session.token === token) {
                    await env.DB.prepare("UPDATE sessions SET token=? WHERE token=?").bind(hashed, token).run();
                    session.token = hashed;
                }
                if (isRememberedSession(session)) {
                    await renewRememberedSession(env, session);
                    return json({ data: actor }, { headers: { "set-cookie": sessionCookie(token, env, request, sessionDurationDays(true)) } });
                }
            }
        }
        return ok(actor);
    }
    if (path === "/auth/logout" && method === "POST") {
        const token = cookie(request, "session");
        if (token) {
            await env.DB.prepare("DELETE FROM sessions WHERE token IN (?, ?)")
                .bind(hashSessionToken(token), token).run();
        }
        return json({ data: true }, { headers: { "set-cookie": sessionCookie("", env, request).replace(/Max-Age=\d+/, "Max-Age=0") } });
    }
    if (path === "/auth/login" && method === "POST") {
        const input = await body(request);
        const clientIp = clientIpFromRequest(request, env);
        const username = String(input.username || "").trim();
        await checkLoginRateLimit(env, clientIp, username);
        const user = await env.DB.prepare("SELECT * FROM users WHERE username=? AND status='active' AND deleted_at IS NULL").bind(username).first();
        const child = user ? null : await env.DB.prepare("SELECT c.* FROM children c JOIN users p ON p.id=c.parent_id WHERE c.username=? AND c.status='active' AND c.deleted_at IS NULL AND p.status='active' AND p.deleted_at IS NULL").bind(username).first();
        await ensureParentDelegatesSchema(env);
        const delegate = user || child ? null : await env.DB.prepare("SELECT d.* FROM parent_delegates d JOIN users p ON p.id=d.parent_id WHERE d.username=? AND d.status='active' AND d.deleted_at IS NULL AND p.status='active' AND p.deleted_at IS NULL").bind(username).first();
        const account = user || child || delegate;
        if (!account)
            return fail("BAD_CREDENTIALS", "账号或密码错误", 401);
        const isDefaultAdminPassword = account.role === "admin" && (env.ADMIN_PASSWORD || "change-me-admin-password") === "change-me-admin-password";
        if (isDefaultAdminPassword && env.ALLOW_DEFAULT_ADMIN_PASSWORD !== "1")
            return fail("SECURITY_ERROR", "请先修改默认管理员密码后再登录", 403);
        let passwordOk = false;
        try {
            passwordOk = await verifyPassword(input.password || "", account.password_hash);
        } catch (error) {
            if (account.role === "admin" && account.username === (env.ADMIN_USERNAME || "admin") && input.password === (env.ADMIN_PASSWORD || "change-me-admin-password")) {
                const passwordHash = await hashPassword(input.password || "");
                await env.DB.prepare("UPDATE users SET password_hash=?, updated_at=? WHERE id=?")
                    .bind(passwordHash, nowIso(), account.id)
                    .run();
                passwordOk = true;
            } else {
                throw error;
            }
        }
        if (!passwordOk)
            return fail("BAD_CREDENTIALS", "账号或密码错误", 401);
        const token = id();
        const rememberMe = input.rememberMe === true;
        const expires = sessionExpiresAt(rememberMe);
        const actorType = child ? "child" : "user";
        const actorId = delegate ? `delegate:${account.id}` : account.id;
        await env.DB.prepare("INSERT INTO sessions (token, actor_type, actor_id, expires_at) VALUES (?, ?, ?, ?)")
            .bind(hashSessionToken(token), actorType, actorId, expires)
            .run();
        return json(
            { data: { role: user ? user.role : child ? "child" : "parent_delegate", displayName: account.display_name, operatorLabel: account.operator_label || account.display_name } },
            { headers: { "set-cookie": sessionCookie(token, env, request, sessionDurationDays(rememberMe)) } }
        );
    }
    return null;
}
