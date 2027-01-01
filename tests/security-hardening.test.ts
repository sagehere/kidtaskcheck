import { beforeEach, describe, expect, it } from "vitest";
import { resetTestEnv } from "./helpers/setup";
import {
  assertPublicUrl,
  clientIpFromRequest,
  decryptSecret,
  encryptSecret,
  hashPassword,
  hashSessionToken,
  isPrivateIp,
  isPrivateUrl,
  sanitizeSchedulePlanText,
  validatePasswordStrength,
  verifyPassword
} from "../server/api/lib/security.js";
import { ensureAdmin, hardDeleteSoftDeleted, id, sessionCookie, validateNonGetRequest } from "../server/api/utils.js";
import { handleAuthRoutes } from "../server/api/routes/auth.js";
import { handleChildRoutes } from "../server/api/routes/child.js";
import { handleParentRoutes } from "../server/api/routes/parent.js";
import { handleApiRequest } from "../server/api/router.mjs";
import { getParentAiServiceConfig } from "../server/api/ai/cache.js";
import { schedulerTick } from "../server/scheduler-tick.mjs";
import { reportWindowRange } from "../src/lib/domain";

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost/api${path}`, {
    method,
    headers: {
      ...(method !== "GET" && method !== "HEAD" ? { "content-type": "application/json" } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
}

describe("Security Hardening", () => {
  let env: any;
  let parentId: string;
  let childId: string;

  beforeEach(async () => {
    env = resetTestEnv();
    await ensureAdmin(env);
    parentId = id();
    childId = id();
    const pw = await hashPassword("secret123");
    env.DB.prepare("INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, 'sec-parent', ?, 'parent', 'Parent')").bind(parentId, pw).run();
    env.DB.prepare("INSERT INTO children (id, parent_id, username, password_hash, display_name, status) VALUES (?, ?, 'sec-child', ?, 'Child', 'active')").bind(childId, parentId, pw).run();
  });

  it("blocks stored XSS payloads in child schedule plans and escapes them in schedule print HTML with CSP header", async () => {
    const childActor = { type: "child", role: "child", id: childId, parent_id: parentId, parentId, displayName: "Child" };
    const parentActor = { type: "user", role: "parent", id: parentId, displayName: "Parent" };
    const payload = '<img/src=x/onerror=alert(1)><script>evil()</script>Read <b>math</b> & "notes"';
    const sanitized = sanitizeSchedulePlanText(payload);
    expect(sanitized).not.toContain("<img");
    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("onerror");
    expect(sanitized).toContain("Read");

    const saveRes = await handleChildRoutes(
      "/child-schedule",
      "PUT",
      req("PUT", "/child-schedule", {
        slots: [{ id: "slot-xss", title: "Morning", startMinutes: 480, endMinutes: 540, planText: payload }],
        items: []
      }),
      env,
      childActor
    );
    expect(saveRes!.status).toBe(200);

    const printRes = await handleParentRoutes(
      `/children/${childId}/schedule-print`,
      "GET",
      req("GET", `/children/${childId}/schedule-print`),
      env,
      parentActor
    );
    expect(printRes!.status).toBe(200);
    expect(printRes!.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(printRes!.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await printRes!.text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onerror");
    expect(html).toContain("&amp;");
  });

  it("blocks IPv6 loopback, IPv4-mapped IPv6, 0.0.0.0, CGNAT, and decimal IPv4 SSRF bypasses", async () => {
    const blockedUrls = [
      "http://[::1]:3000/",
      "https://[::1]/v1",
      "https://0.0.0.0/v1",
      "https://[::ffff:127.0.0.1]/v1",
      "https://[::ffff:169.254.169.254]/latest/meta-data",
      "https://[fc00::1]/v1",
      "https://[fe80::1]/v1",
      "https://100.64.0.1/v1",
      "https://2130706433/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/v1",
      "https://localhost/v1"
    ];
    for (const url of blockedUrls) {
      expect(isPrivateUrl(url), `expected private URL: ${url}`).toBe(true);
    }
    expect(isPrivateUrl("https://api.openai.com/v1")).toBe(false);
    expect(isPrivateIp("100.64.0.1")).toBe(true);
    expect(isPrivateIp("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateIp("8.8.8.8")).toBe(false);

    await expect(assertPublicUrl("https://[::1]/v1", "URL")).rejects.toThrow(/不允许使用内网地址/);
  });

  it("ignores spoofed proxy headers when TRUST_PROXY is false and prevents login rate-limit bypass", async () => {
    const spoofedReq = (ip: string) =>
      req("POST", "/auth/login", { username: "sec-parent", password: "wrong-password" }, {
        "cf-connecting-ip": ip,
        "x-forwarded-for": ip,
        "x-real-ip": ip
      });
    expect(clientIpFromRequest(spoofedReq("1.2.3.4"), { TRUST_PROXY: "false" })).toBe("unknown");
    expect(clientIpFromRequest(spoofedReq("1.2.3.4"), { TRUST_PROXY: "true" })).toBe("1.2.3.4");

    // Even rotating spoofed X-Forwarded-For / CF-Connecting-IP headers must hit rate limit after 5 attempts
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      let r: Response | null = null;
      try {
        r = await handleAuthRoutes("/auth/login", "POST", spoofedReq(`203.0.113.${i + 1}`), env, null);
      } catch (err) {
        if (err instanceof Response) r = err;
        else throw err;
      }
      statuses.push(r!.status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[5]).toBe(429);
  });

  it("stores SHA-256 hashed session tokens in DB and seamlessly validates legacy plaintext tokens", async () => {
    const loginRes = await handleAuthRoutes(
      "/auth/login",
      "POST",
      req("POST", "/auth/login", { username: "sec-parent", password: "secret123" }),
      env,
      null
    );
    expect(loginRes!.status).toBe(200);
    const rawToken = (loginRes!.headers.get("set-cookie") || "").match(/session=([^;]+)/)?.[1] || "";
    expect(rawToken.length).toBeGreaterThan(20);

    // Raw token is NOT stored in sessions table; SHA-256 hash IS stored
    expect(env.DB.prepare("SELECT * FROM sessions WHERE token=?").bind(rawToken).first()).toBeNull();
    expect(env.DB.prepare("SELECT * FROM sessions WHERE token=?").bind(hashSessionToken(rawToken)).first()).not.toBeNull();

    // Authenticated request works via hashed lookup
    const meRes = await handleApiRequest(req("GET", "/auth/me", undefined, { cookie: `session=${rawToken}` }), env, {});
    expect(meRes.status).toBe(200);
    expect((await meRes.json()).data.username).toBe("sec-parent");

    // Legacy plaintext session token still works and upgrades to hashed storage
    const legacyToken = "legacy-plaintext-session-token";
    env.DB.prepare("INSERT INTO sessions (token, actor_type, actor_id, expires_at) VALUES (?, 'user', ?, '2099-01-01T00:00:00.000Z')")
      .bind(legacyToken, parentId)
      .run();
    const legacyRes = await handleApiRequest(req("GET", "/auth/me", undefined, { cookie: `session=${legacyToken}` }), env, {});
    expect(legacyRes.status).toBe(200);
    expect(env.DB.prepare("SELECT * FROM sessions WHERE token=?").bind(legacyToken).first()).toBeNull();
    expect(env.DB.prepare("SELECT * FROM sessions WHERE token=?").bind(hashSessionToken(legacyToken)).first()).not.toBeNull();
  });

  it("enforces password strength (>= 6 chars), constant-time verification, and revokes sessions on password change", async () => {
    expect(validatePasswordStrength("12345")).not.toBeNull();
    expect(validatePasswordStrength("123456")).toBeNull();

    const hash = await hashPassword("strong-pass");
    expect(await verifyPassword("strong-pass", hash)).toBe(true);
    expect(await verifyPassword("wrong-pass", hash)).toBe(false);

    // Login parent from two devices
    const r1 = await handleAuthRoutes("/auth/login", "POST", req("POST", "/auth/login", { username: "sec-parent", password: "secret123" }), env, null);
    const r2 = await handleAuthRoutes("/auth/login", "POST", req("POST", "/auth/login", { username: "sec-parent", password: "secret123" }), env, null);
    const t1 = (r1!.headers.get("set-cookie") || "").match(/session=([^;]+)/)?.[1] || "";
    const t2 = (r2!.headers.get("set-cookie") || "").match(/session=([^;]+)/)?.[1] || "";

    // Reject weak new password
    const weakRes = await handleApiRequest(
      req("PATCH", "/parent/profile", { currentPassword: "secret123", newPassword: "123" }, { cookie: `session=${t1}` }),
      env,
      {}
    );
    expect(weakRes.status).toBe(400);

    // Strong password change succeeds and revokes all existing sessions
    const okRes = await handleApiRequest(
      req("PATCH", "/parent/profile", { currentPassword: "secret123", newPassword: "new-password-2026" }, { cookie: `session=${t1}` }),
      env,
      {}
    );
    expect(okRes.status).toBe(200);
    // Session 2 is revoked
    const revokedRes = await handleApiRequest(req("GET", "/auth/me", undefined, { cookie: `session=${t2}` }), env, {});
    expect((await revokedRes.json()).data).toBeNull();
  });

  it("encrypts AI API keys at rest when DATA_ENCRYPTION_KEY is configured and decrypts transparently on read", async () => {
    const encEnv = { ...env, DATA_ENCRYPTION_KEY: "test-master-secret-key-for-aes-gcm" };
    const encrypted = encryptSecret("sk-live-secret-999", encEnv);
    expect(encrypted.startsWith("enc:v1:")).toBe(true);
    expect(encrypted).not.toContain("sk-live-secret-999");
    expect(decryptSecret(encrypted, encEnv)).toBe("sk-live-secret-999");
    // Plaintext legacy values pass through safely
    expect(decryptSecret("sk-legacy-plain", encEnv)).toBe("sk-legacy-plain");

    const parentActor = { type: "user", role: "parent", id: parentId, displayName: "Parent" };
    const saveRes = await handleParentRoutes(
      "/parent/ai-service",
      "PATCH",
      req("PATCH", "/parent/ai-service", {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-encrypted-key-abc",
        model: "gpt-4o-mini",
        prompt: "hi"
      }),
      encEnv,
      parentActor
    );
    expect(saveRes!.status).toBe(200);
    const dbRow = env.DB.prepare("SELECT api_key FROM parent_ai_service_settings WHERE parent_id=?").bind(parentId).first() as any;
    expect(dbRow.api_key.startsWith("enc:v1:")).toBe(true);
    expect(dbRow.api_key).not.toContain("sk-encrypted-key-abc");

    const loaded = await getParentAiServiceConfig(encEnv, parentId);
    expect(loaded.apiKey).toBe("sk-encrypted-key-abc");
  });

  it("allows same-host HTTPS origin behind reverse proxy and distinguishes disallowed vs malformed origins", async () => {
    const proxiedReq = new Request("http://family.example.com/api/tasks/leave", {
      method: "POST",
      headers: {
        origin: "https://family.example.com",
        "x-forwarded-proto": "https"
      }
    });
    expect(() => validateNonGetRequest(proxiedReq, { ENVIRONMENT: "production" })).not.toThrow();

    const evilReq = new Request("http://family.example.com/api/tasks/leave", {
      method: "POST",
      headers: {
        origin: "https://evil.example.com",
        "x-forwarded-proto": "https"
      }
    });
    try {
      validateNonGetRequest(evilReq, { ENVIRONMENT: "production" });
      expect.unreachable("should reject cross-origin");
    } catch (res: any) {
      expect(res.status).toBe(403);
      expect((await res.json()).error.message).toBe("请求来源不允许");
    }

    const malformedReq = new Request("http://family.example.com/api/tasks/leave", {
      method: "POST",
      headers: { origin: "not-a-valid-origin" }
    });
    try {
      validateNonGetRequest(malformedReq, { ENVIRONMENT: "production" });
      expect.unreachable("should reject malformed origin");
    } catch (res: any) {
      expect(res.status).toBe(403);
      expect((await res.json()).error.message).toBe("请求来源格式不正确");
    }
  });

  it("handles duplicate session cookies, no-store API headers, HTTP-origin Secure guard, and cross-day maintenance without dropping valid sessions", async () => {
    const loginRes = await handleApiRequest(
      req("POST", "/auth/login", { username: "sec-parent", password: "secret123", rememberMe: true }),
      env,
      {}
    );
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("cache-control")).toBe("no-store");
    const validToken = (loginRes.headers.get("set-cookie") || "").match(/session=([^;]+)/)?.[1] || "";
    expect(validToken.length).toBeGreaterThan(20);

    // Duplicate session cookies (stale/colliding cookie first, valid cookie second) must still resolve actor
    const dupMeRes = await handleApiRequest(
      req("GET", "/auth/me", undefined, { cookie: `session=stale-other-cookie; session=${validToken}` }),
      env,
      {}
    );
    expect(dupMeRes.status).toBe(200);
    expect(dupMeRes.headers.get("cache-control")).toBe("no-store");
    expect((await dupMeRes.json()).data?.username).toBe("sec-parent");

    // SQLite space-formatted expires_at in the future must NOT be purged by maintenance
    const sqliteFutureTok = "sqlite-format-session-token";
    const futureDate = new Date(Date.now() + 86400000 * 10);
    const sqliteTimestamp = futureDate.toISOString().slice(0, 19).replace("T", " ");
    env.DB.prepare("INSERT INTO sessions (token, actor_type, actor_id, expires_at) VALUES (?, 'child', ?, ?)")
      .bind(hashSessionToken(sqliteFutureTok), childId, sqliteTimestamp)
      .run();

    // Soft-deleted task still referenced by task_set_members must not fail maintenance hard-delete
    const cat = env.DB.prepare("SELECT id FROM task_categories LIMIT 1").first() as any;
    const oldTaskId = id();
    const oldSetId = id();
    const oldDate = new Date(Date.now() - 400 * 86400000).toISOString();
    env.DB.prepare("INSERT INTO tasks (id, parent_id, category_id, title, period, point_type, points, is_active, deleted_at) VALUES (?, ?, ?, 'Old', 'daily', 'earn', 5, 0, ?)")
      .bind(oldTaskId, parentId, cat.id, oldDate)
      .run();
    env.DB.prepare("INSERT INTO task_sets (id, parent_id, title, is_active) VALUES (?, ?, 'OldSet', 0)")
      .bind(oldSetId, parentId)
      .run();
    env.DB.prepare("INSERT INTO task_set_members (task_set_id, task_id, sort_order) VALUES (?, ?, 0)")
      .bind(oldSetId, oldTaskId)
      .run();

    const deleted = await hardDeleteSoftDeleted(env, new Date(Date.now() - 365 * 86400000).toISOString(), new Date().toISOString());
    expect(deleted.expiredSessions).toBe(0);

    // Cross-day schedulerTick preserves both parent and child sessions and child dashboard stays 200
    const tomorrow = new Date(Date.now() + 86400000);
    await schedulerTick(env, tomorrow);
    const childMeRes = await handleApiRequest(
      req("GET", "/auth/me", undefined, { cookie: `session=${sqliteFutureTok}` }),
      env,
      {}
    );
    expect(childMeRes.status).toBe(200);
    expect((await childMeRes.json()).data?.role).toBe("child");

    const childDashRes = await handleApiRequest(
      req("GET", "/dashboard/child?dailyReviewEntry=1", undefined, { cookie: `session=${sqliteFutureTok}` }),
      env,
      {}
    );
    expect(childDashRes.status).toBe(200);

    // HTTP browser origin must never get a Secure cookie even if an intermediate proxy sends x-forwarded-proto: https
    const mismatchedHttpReq = new Request("http://192.168.1.10:3000/api/auth/login", {
      method: "POST",
      headers: { origin: "http://192.168.1.10:3000", "x-forwarded-proto": "https" }
    });
    expect(sessionCookie("tok", {}, mismatchedHttpReq)).not.toContain("Secure");

    // Daily reportWindowRange must return a 24h day range, not a 7-day weekly range
    const dailyRange = reportWindowRange("daily", "2027-01-01T02:00:00.000Z", 480);
    expect(dailyRange).toEqual({
      start: "2026-12-31T16:00:00.000Z",
      end: "2027-01-01T16:00:00.000Z",
      label: "2027-01-01"
    });
  });
});
