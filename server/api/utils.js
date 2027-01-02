import {
    DEFAULT_TIMEZONE_OFFSET_MINUTES,
    consecutiveDayStreak,
    consecutiveSameTaskStreak,
    daysWithoutEvents,
    inAchievementWindow,
    isWeekdayAllowed,
    localDateKey,
    nextPeriodReset,
    normalizeTaskSubmissionDeadline,
    normalizeWeekdays,
    periodKey,
    prerequisitePeriodKey,
    reportWindowRange,
    taskSubmissionDeadlineState,
    toDate
} from "../../src/lib/domain.js";
import { leaveDays } from "./leave.js";
import { listTaskSets, ensureTaskSetSchema } from "./lib/task-sets.js";
import {
    BASE_SECURITY_HEADERS,
    PBKDF2_ITERATIONS,
    PRINT_HTML_CSP,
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
    verifyPassword,
    withSecurityHeaders
} from "./lib/security.js";

export {
    BASE_SECURITY_HEADERS,
    PBKDF2_ITERATIONS,
    PRINT_HTML_CSP,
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
    verifyPassword,
    withSecurityHeaders
};
export {
    awardTaskSetBonusIfReady,
    childTaskSetsWithProgress,
    ensureTaskSetSchema,
    listTaskSets,
    settleTaskSetWindows,
    taskSetEligibleChildIds,
    taskSetForSubmission,
    taskSetWindowInput
} from "./lib/task-sets.js";
export {
    clearCurrentConfig,
    exportFamilyConfig,
    importConfig
} from "./lib/config-port.js";

export const sanitizeSchedulePlanHtml = sanitizeSchedulePlanText;
export const schedulePlanHtmlToText = sanitizeSchedulePlanText;

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const DAY_MS = 86400000;
export const DEFAULT_AI_JOB_RETENTION_DAYS = 92;
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_IP_MAX_ATTEMPTS = 25;
export const LOGIN_WINDOW_MS = 60000;
const SESSION_DAYS = 180;
const REMEMBER_SESSION_DAYS = 3650;
const REMEMBER_SESSION_RENEW_AFTER_MS = 30 * 86400000;

export const json = (data, init) => new Response(JSON.stringify(data), {
    ...init,
    headers: { ...BASE_SECURITY_HEADERS, "cache-control": "no-store", "content-type": "application/json; charset=utf-8", ...(init?.headers || {}) }
});
export const ok = (data) => json({ data });
export const fail = (code, message, status = 400) => json({ error: { code, message } }, { status });
export const nowIso = () => new Date().toISOString();
export const id = () => crypto.randomUUID();

const onceByDb = new WeakMap();
export function oncePerDb(env, key, work) {
    let tasks = onceByDb.get(env.DB);
    if (!tasks) {
        tasks = new Map();
        onceByDb.set(env.DB, tasks);
    }
    const owner = env.DB.transactionOwner?.();
    const existing = tasks.get(key);
    if (existing && (existing.complete || !owner || existing.owner === owner)) return existing.promise;
    const entry = { owner, complete: false, promise: null };
    const clear = () => { if (tasks.get(key) === entry) tasks.delete(key); };
    entry.promise = Promise.resolve().then(work).then((value) => {
        entry.complete = true;
        env.DB.onRollback?.(clear);
        return value;
    });
    tasks.set(key, entry);
    entry.promise.catch(clear);
    return entry.promise;
}

export async function ensureLoginAttemptsSchema(env) {
    return oncePerDb(env, "login-attempts-schema", async () => {
        const schema = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='login_attempts'").first();
        if (schema?.sql && /UNIQUE\s*\(\s*attempt_key\s*,\s*attempted_at\s*\)/i.test(schema.sql)) {
            await env.DB.prepare("DROP TABLE login_attempts").run();
        }
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS login_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            attempt_key TEXT NOT NULL,
            attempted_at INTEGER NOT NULL
        )`).run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts(attempt_key, attempted_at)").run();
    });
}

export async function checkLoginRateLimit(env, clientIpOrKey, username = undefined) {
    await ensureLoginAttemptsSchema(env);
    const now = Date.now();
    const windowStart = now - LOGIN_WINDOW_MS;
    const hasSeparate = username !== undefined;
    const accountKey = hasSeparate ? `${clientIpOrKey}:${username}` : String(clientIpOrKey);
    const ipKey = hasSeparate && clientIpOrKey && clientIpOrKey !== "unknown" ? `ip:${clientIpOrKey}` : null;

    const accountRow = await env.DB.prepare("SELECT COUNT(*) as cnt FROM login_attempts WHERE attempt_key=? AND attempted_at>?")
        .bind(accountKey, windowStart).first();
    if (Number(accountRow?.cnt || 0) >= LOGIN_MAX_ATTEMPTS) {
        throw fail("RATE_LIMITED", "登录尝试过于频繁，请稍后再试", 429);
    }
    if (ipKey) {
        const ipRow = await env.DB.prepare("SELECT COUNT(*) as cnt FROM login_attempts WHERE attempt_key=? AND attempted_at>?")
            .bind(ipKey, windowStart).first();
        if (Number(ipRow?.cnt || 0) >= LOGIN_IP_MAX_ATTEMPTS) {
            throw fail("RATE_LIMITED", "登录尝试过于频繁，请稍后再试", 429);
        }
    }
    await env.DB.prepare("INSERT INTO login_attempts (attempt_key, attempted_at) VALUES (?, ?)").bind(accountKey, now).run();
    if (ipKey) {
        await env.DB.prepare("INSERT INTO login_attempts (attempt_key, attempted_at) VALUES (?, ?)").bind(ipKey, now).run();
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at<?").bind(windowStart).run();
}

export const INPUT_RULES = {
    title: { max: 200, required: true },
    description: { max: 2000 },
    username: { max: 100, required: true, pattern: /^[a-zA-Z0-9_\u4e00-\u9fa5]{1,100}$/ },
    password: { max: 200 },
    displayName: { max: 100 },
    points: { min: -999999, max: 999999, type: "number" },
    costPoints: { min: 0, max: 999999, type: "number" },
    limitCount: { min: 1, max: 9999, type: "number" },
    stock: { min: 0, max: 999999, type: "number" }
};

export function normalizeCompletionStandards(input) {
    const raw = Array.isArray(input) ? input : [];
    return raw
        .map((item) => ({
            label: String(item?.label || "").trim().slice(0, 40),
            points: Math.max(0, Math.min(999999, Number(item?.points || 0)))
        }))
        .filter((item) => item.label);
}

export function validateInput(value, rules, fieldName) {
    if (value === undefined || value === null) {
        if (rules.required) return `${fieldName} 为必填项`;
        return null;
    }
    const str = String(value);
    if (rules.type === "number") {
        if (!Number.isFinite(Number(value))) return `${fieldName} 必须是数字`;
        if (rules.min !== undefined && Number(value) < rules.min) return `${fieldName} 不能小于 ${rules.min}`;
        if (rules.max !== undefined && Number(value) > rules.max) return `${fieldName} 不能大于 ${rules.max}`;
    } else {
        if (rules.max && str.length > rules.max) return `${fieldName} 不能超过 ${rules.max} 个字符`;
    }
    if (rules.pattern && !rules.pattern.test(str)) return `${fieldName} 格式不正确`;
    return null;
}

export function validateEnum(value, allowed, fieldName) {
    if (!allowed.includes(value)) return `${fieldName} 只能是 ${allowed.join("、")}`;
    return null;
}

export function validateNumber(value, options, fieldName) {
    if (!Number.isFinite(Number(value))) return `${fieldName} 必须是数字`;
    const num = Number(value);
    if (options.min !== undefined && num < options.min) return `${fieldName} 不能小于 ${options.min}`;
    if (options.max !== undefined && num > options.max) return `${fieldName} 不能大于 ${options.max}`;
    if (options.integer && !Number.isInteger(num)) return `${fieldName} 必须是整数`;
    return null;
}

export function validateHttpsUrl(value, fieldName) {
    if (!value || typeof value !== "string") return `${fieldName} 不能为空`;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:") return `${fieldName} 必须是 HTTPS 地址`;
        if (isPrivateUrl(value)) return `${fieldName} 不允许使用内网地址`;
        return null;
    } catch {
        return `${fieldName} 不是有效的 URL`;
    }
}

export const clampTimezoneOffset = (value) => Math.max(-840, Math.min(840, Number(value)));

export async function body(request) {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
        throw fail("PAYLOAD_TOO_LARGE", "请求体过大", 413);
    }
    let text;
    try {
        text = await request.text();
    } catch {
        throw fail("BAD_REQUEST", "请求体读取失败", 400);
    }
    if (Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES) {
        throw fail("PAYLOAD_TOO_LARGE", "请求体过大", 413);
    }
    try {
        return JSON.parse(text);
    } catch {
        throw fail("BAD_REQUEST", "请求体必须是有效 JSON", 400);
    }
}

export function cookies(request, name) {
    const header = request.headers.get("cookie") || "";
    const values = [];
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        if (part.slice(0, idx).trim() === name) {
            const val = part.slice(idx + 1).trim();
            if (val && !values.includes(val)) values.push(val);
        }
    }
    return values;
}

export function cookie(request, name) {
    return cookies(request, name)[0];
}

export async function tableColumns(env, table) {
    return (await env.DB.prepare(`PRAGMA table_info(${table})`).all()).results.map((row) => row.name);
}

export async function ensureColumn(env, table, name, ddl) {
    const columns = await tableColumns(env, table);
    if (!columns.includes(name)) {
        await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run();
    }
}

async function tableExists(env, table) {
    const row = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
    return !!row;
}

export async function ensureAdmin(env) {
    const username = env.ADMIN_USERNAME || "admin";
    const password = env.ADMIN_PASSWORD || "change-me-admin-password";
    const found = await env.DB.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").first();
    if (found) return;
    await env.DB.prepare("INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, 'admin', ?)")
        .bind(id(), username, await hashPassword(password), "系统管理员")
        .run();
    const defaults = [
        ["学习", "emoji", "📚"],
        ["劳动", "emoji", "🧹"],
        ["品德", "emoji", "🌱"],
        ["健康", "emoji", "🏃"]
    ];
    for (const [name, iconType, iconValue] of defaults) {
        await env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value, is_system) VALUES (?, NULL, ?, ?, ?, 1)")
            .bind(id(), name, iconType, iconValue)
            .run();
    }
}

export async function ensureNotificationsSchema(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  recipient_type TEXT NOT NULL CHECK(recipient_type IN ('user', 'child')),
  recipient_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user', 'child', 'system')),
  actor_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  related_type TEXT,
  related_id TEXT,
  requires_ack INTEGER NOT NULL DEFAULT 0,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "notifications", "requires_ack", "requires_ack INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "notifications", "actor_label_snapshot", "actor_label_snapshot TEXT NOT NULL DEFAULT ''");
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_type, recipient_id, read_at, created_at)").run();
}

async function ensureParentDelegatesSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS parent_delegates (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  operator_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "users", "operator_label", "operator_label TEXT NOT NULL DEFAULT ''");
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_parent_delegates_parent ON parent_delegates(parent_id, status, deleted_at)").run();
}

async function ensureOperatorAuditSchemaNow(env) {
    await ensureColumn(env, "point_ledger", "actor_type", "actor_type TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "point_ledger", "actor_id", "actor_id TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "point_ledger", "actor_label_snapshot", "actor_label_snapshot TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "notifications", "actor_label_snapshot", "actor_label_snapshot TEXT NOT NULL DEFAULT ''");
}

async function ensureFeedbackSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS feedback_templates (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('praise', 'criticism')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL CHECK(points >= 0),
  icon_type TEXT NOT NULL DEFAULT 'emoji',
  icon_value TEXT NOT NULL DEFAULT '✨',
  is_active INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "feedback_templates", "is_remediable", "is_remediable INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "feedback_templates", "remedy_condition", "remedy_condition TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "feedback_templates", "remedy_points", "remedy_points INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "feedback_templates", "remedy_deadline_hours", "remedy_deadline_hours INTEGER NOT NULL DEFAULT 24");
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_feedback_templates_parent ON feedback_templates(parent_id, kind, is_active, deleted_at)").run();
}

async function ensureAchievementSchemaNow(env) {
    const columns = await tableColumns(env, "achievements");
    if (!columns.includes("rule_type")) {
        await env.DB.prepare("ALTER TABLE achievements ADD COLUMN rule_type TEXT NOT NULL DEFAULT 'tasks_completed'").run();
        await env.DB.prepare("UPDATE achievements SET rule_type=metric WHERE metric IN ('total_earned', 'balance', 'tasks_completed', 'streak_days', 'redemptions')").run();
    }
    if (!columns.includes("window_type")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN window_type TEXT NOT NULL DEFAULT 'all_time'").run();
    if (!columns.includes("window_start")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN window_start TEXT").run();
    if (!columns.includes("window_end")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN window_end TEXT").run();
    if (!columns.includes("target_task_id")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN target_task_id TEXT REFERENCES tasks(id)").run();
    if (!columns.includes("target_category_id")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN target_category_id TEXT REFERENCES task_categories(id)").run();
    if (!columns.includes("unlock_reward_id")) await env.DB.prepare("ALTER TABLE achievements ADD COLUMN unlock_reward_id TEXT REFERENCES rewards(id)").run();
    await ensureColumn(env, "child_achievements", "hidden_from_child_at", "hidden_from_child_at TEXT");
    const visible = (await env.DB.prepare("SELECT child_id, achievement_id FROM child_achievements WHERE hidden_from_child_at IS NULL ORDER BY child_id, unlocked_at DESC, achievement_id DESC").all()).results;
    const displayed = new Map();
    for (const row of visible) {
        const count = displayed.get(row.child_id) || 0;
        if (count >= 3) {
            await env.DB.prepare("UPDATE child_achievements SET hidden_from_child_at=? WHERE child_id=? AND achievement_id=? AND hidden_from_child_at IS NULL")
                .bind(nowIso(), row.child_id, row.achievement_id).run();
        } else {
            displayed.set(row.child_id, count + 1);
        }
    }
}

async function ensureRequiredTaskSchemaNow(env) {
    await ensureColumn(env, "tasks", "is_required", "is_required INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "tasks", "required_count", "required_count INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "tasks", "required_penalty_points", "required_penalty_points INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "tasks", "required_remedy_enabled", "required_remedy_enabled INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "tasks", "required_remedy_condition", "required_remedy_condition TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "tasks", "required_remedy_points", "required_remedy_points INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "tasks", "required_remedy_deadline_hours", "required_remedy_deadline_hours INTEGER NOT NULL DEFAULT 24");
    await ensureColumn(env, "tasks", "grading_mode", "grading_mode TEXT NOT NULL DEFAULT 'fixed'");
    await ensureColumn(env, "tasks", "completion_standards_json", "completion_standards_json TEXT NOT NULL DEFAULT '[]'");
    await ensureColumn(env, "tasks", "submission_deadline_json", "submission_deadline_json TEXT NOT NULL DEFAULT 'null'");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_required_penalties (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  parent_id TEXT NOT NULL REFERENCES users(id),
  period_key TEXT NOT NULL,
  required_count INTEGER NOT NULL,
  actual_count INTEGER NOT NULL,
  penalty_points INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(task_id, child_id, period_key)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_required_penalties_child ON task_required_penalties(child_id, period_key)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_required_penalties_parent ON task_required_penalties(parent_id, period_key)").run();
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_submission_deadline_exemptions (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  parent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (task_id, child_id, period_key)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_deadline_exemptions_child ON task_submission_deadline_exemptions(child_id, period_key)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_task_deadline_exemptions_parent ON task_submission_deadline_exemptions(parent_id, period_key)").run();
}

async function ensureChildScheduleSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS child_schedule_slots (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  plan_html TEXT NOT NULL DEFAULT '',
  start_minutes INTEGER NOT NULL,
  end_minutes INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await ensureColumn(env, "child_schedule_slots", "plan_html", "plan_html TEXT NOT NULL DEFAULT ''");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS child_schedule_items (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES child_schedule_slots(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_schedule_slots_child ON child_schedule_slots(child_id, sort_order)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_schedule_items_slot ON child_schedule_items(slot_id, sort_order)").run();
}

async function ensureChildTaskWallOrderSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS child_task_wall_orders (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (child_id, task_id)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_task_wall_orders_child ON child_task_wall_orders(child_id, sort_order)").run();
}

async function ensureChildDailyReviewSchemaNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS child_daily_reviews (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  review_date TEXT NOT NULL,
  presented_at TEXT NOT NULL,
  acknowledged_at TEXT,
  PRIMARY KEY (child_id, review_date)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_daily_reviews_ack ON child_daily_reviews(child_id, review_date, acknowledged_at)").run();
}

async function ensureParentAiServiceSettingsNow(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS parent_ai_service_settings (
  parent_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  report_prompt TEXT NOT NULL DEFAULT '',
  monthly_prompt TEXT NOT NULL DEFAULT '',
  image_base_url TEXT NOT NULL DEFAULT '',
  image_api_key TEXT NOT NULL DEFAULT '',
  image_model TEXT NOT NULL DEFAULT 'gpt-image-2',
  image_prompt TEXT NOT NULL DEFAULT '',
  image_size TEXT NOT NULL DEFAULT '1248x1760',
  image_quality TEXT NOT NULL DEFAULT 'low',
  image_format TEXT NOT NULL DEFAULT 'jpeg',
  image_n INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT ''
)`).run();
    await ensureColumn(env, "parent_ai_service_settings", "privacy_json", "privacy_json TEXT NOT NULL DEFAULT '{}'");
    await ensureColumn(env, "parent_ai_service_settings", "report_prompt", "report_prompt TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "parent_ai_service_settings", "monthly_prompt", "monthly_prompt TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "parent_ai_service_settings", "image_base_url", "image_base_url TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "parent_ai_service_settings", "image_api_key", "image_api_key TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "parent_ai_service_settings", "image_model", "image_model TEXT NOT NULL DEFAULT 'gpt-image-2'");
    await ensureColumn(env, "parent_ai_service_settings", "image_prompt", "image_prompt TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "parent_ai_service_settings", "image_size", "image_size TEXT NOT NULL DEFAULT '1248x1760'");
    await ensureColumn(env, "parent_ai_service_settings", "image_quality", "image_quality TEXT NOT NULL DEFAULT 'low'");
    await ensureColumn(env, "parent_ai_service_settings", "image_format", "image_format TEXT NOT NULL DEFAULT 'jpeg'");
    await ensureColumn(env, "parent_ai_service_settings", "image_n", "image_n INTEGER NOT NULL DEFAULT 1");
}

async function ensureRetentionSchemaNow(env) {
    await ensureColumn(env, "point_ledger", "revoked_at", "revoked_at TEXT");
    await ensureColumn(env, "point_ledger", "revoke_ledger_id", "revoke_ledger_id TEXT REFERENCES point_ledger(id)");
    await ensureColumn(env, "point_ledger", "retention_until", "retention_until TEXT");
    await ensureColumn(env, "reward_redemptions", "refunded_at", "refunded_at TEXT");
    await ensureColumn(env, "reward_redemptions", "retention_until", "retention_until TEXT");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS activity_archives (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  month_key TEXT NOT NULL,
  net_points INTEGER NOT NULL DEFAULT 0,
  tasks_approved INTEGER NOT NULL DEFAULT 0,
  tasks_rejected INTEGER NOT NULL DEFAULT 0,
  rewards_requested INTEGER NOT NULL DEFAULT 0,
  rewards_redeemed INTEGER NOT NULL DEFAULT 0,
  rewards_cancelled INTEGER NOT NULL DEFAULT 0,
  praise_count INTEGER NOT NULL DEFAULT 0,
  criticism_count INTEGER NOT NULL DEFAULT 0,
  achievements_unlocked INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(parent_id, child_id, month_key)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_activity_archives_child_month ON activity_archives(child_id, month_key)").run();
    await env.DB.prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES
('detail_retention_days', '365'),
('short_record_retention_days', '7'),
('ai_job_retention_days', '92'),
('cleanup_last_run_at', ''),
('cleanup_last_stats_json', '{}')`).run();
}

async function ensureReportWindowIndexesNow(env) {
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ledger_child_parent_created ON point_ledger(child_id, parent_id, created_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ledger_child_parent_created_id ON point_ledger(child_id, parent_id, created_at, id)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_submissions_child_parent_submitted ON task_submissions(child_id, parent_id, submitted_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_redemptions_child_parent_requested ON reward_redemptions(child_id, parent_id, requested_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_achievements_child_unlocked ON child_achievements(child_id, unlocked_at)").run();
}

export function ensureParentDelegatesSchema(env) { return oncePerDb(env, "parent-delegates-schema", () => ensureParentDelegatesSchemaNow(env)); }
export function ensureOperatorAuditSchema(env) { return oncePerDb(env, "operator-audit-schema", () => ensureOperatorAuditSchemaNow(env)); }
export function ensureFeedbackSchema(env) { return oncePerDb(env, "feedback-schema", () => ensureFeedbackSchemaNow(env)); }
export function ensureAchievementSchema(env) { return oncePerDb(env, "achievement-schema", () => ensureAchievementSchemaNow(env)); }
export function ensureRequiredTaskSchema(env) { return oncePerDb(env, "required-task-schema", () => ensureRequiredTaskSchemaNow(env)); }
export function ensureChildScheduleSchema(env) { return oncePerDb(env, "child-schedule-schema", () => ensureChildScheduleSchemaNow(env)); }
export function ensureChildTaskWallOrderSchema(env) { return oncePerDb(env, "child-task-wall-order-schema", () => ensureChildTaskWallOrderSchemaNow(env)); }
export function ensureChildDailyReviewSchema(env) { return oncePerDb(env, "child-daily-review-schema", () => ensureChildDailyReviewSchemaNow(env)); }
export function ensureParentAiServiceSettings(env) { return oncePerDb(env, "parent-ai-service-settings", () => ensureParentAiServiceSettingsNow(env)); }
export function ensureRetentionSchema(env) { return oncePerDb(env, "retention-schema", () => ensureRetentionSchemaNow(env)); }
export function ensureReportWindowIndexes(env) { return oncePerDb(env, "report-window-indexes", () => ensureReportWindowIndexesNow(env)); }
export async function ensureCategorySchema(env) { await ensureColumn(env, "task_categories", "source_system_id", "source_system_id TEXT REFERENCES task_categories(id)"); }
export async function ensureChildPinsSchema(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS child_pins (
  child_id TEXT NOT NULL REFERENCES children(id),
  item_type TEXT NOT NULL CHECK(item_type IN ('task', 'reward')),
  item_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (child_id, item_type)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_child_pins_item ON child_pins(item_type, item_id)").run();
}
export async function ensureIterationSchema(env) {
    await ensureColumn(env, "tasks", "enabled_weekdays", "enabled_weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]'");
    await ensureColumn(env, "rewards", "redeem_weekdays", "redeem_weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]'");
    await ensureColumn(env, "reward_redemptions", "hidden_from_child_at", "hidden_from_child_at TEXT");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS reward_prerequisites (
  reward_id TEXT NOT NULL REFERENCES rewards(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  required_count INTEGER NOT NULL DEFAULT 1 CHECK(required_count >= 1),
  PRIMARY KEY (reward_id, task_id)
)`).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_reward_prerequisites_reward ON reward_prerequisites(reward_id)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_redemptions_child_status ON reward_redemptions(child_id, status, requested_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_submissions_child_task_status ON task_submissions(child_id, task_id, status)").run();
}

export async function ensureSystemSettings(env) {
    await env.DB.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('timezone_offset_minutes', ?)").bind(String(DEFAULT_TIMEZONE_OFFSET_MINUTES)).run();
    await ensureColumn(env, "children", "ai_enabled", "ai_enabled INTEGER NOT NULL DEFAULT 0");
    await ensureColumn(env, "children", "gender", "gender TEXT NOT NULL DEFAULT ''");
    await ensureColumn(env, "children", "birth_date", "birth_date TEXT");
    await ensureColumn(env, "children", "daily_review_enabled", "daily_review_enabled INTEGER NOT NULL DEFAULT 1");
    await ensureColumn(env, "children", "daily_review_seconds", "daily_review_seconds INTEGER NOT NULL DEFAULT 0");
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_child_greetings (
  child_id TEXT NOT NULL REFERENCES children(id),
  previous_week_key TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  greeting TEXT NOT NULL,
  generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (child_id, previous_week_key, config_hash)
)`).run();
    await ensureParentDelegatesSchema(env);
    await ensureOperatorAuditSchema(env);
    await ensureParentAiServiceSettings(env);
    await ensureParentReportSettings(env);
    await ensureFeedbackSchema(env);
}

export const REPORT_CONTENT_SECTION_KEYS = {
    checklist: ["taskSets", "tasks", "rewards", "feedback"],
    weekly: ["actionItems", "aiCommentary", "comparison", "taskDetails", "categorySummary", "pointSources", "requiredTaskExceptions", "ledgerDetails", "rewards", "feedback", "achievements", "scheduleTemplate"],
    monthly: ["actionItems", "aiCommentary", "comparison", "taskDetails", "categorySummary", "pointSources", "requiredTaskExceptions", "ledgerDetails", "rewards", "feedback", "achievements", "scheduleTemplate"]
};

export function defaultReportContentSettings() {
    return Object.fromEntries(Object.entries(REPORT_CONTENT_SECTION_KEYS).map(([type, sections]) => [type, Object.fromEntries(sections.map((section) => [section, true]))]));
}

export function normalizeReportContentSettings(input) {
    const settings = defaultReportContentSettings();
    if (!input || typeof input !== "object" || Array.isArray(input)) return settings;
    for (const [type, sections] of Object.entries(REPORT_CONTENT_SECTION_KEYS)) {
        const source = input[type];
        if (!source || typeof source !== "object" || Array.isArray(source)) continue;
        for (const section of sections) {
            if (typeof source[section] === "boolean") settings[type][section] = source[section];
        }
    }
    return settings;
}

export function ensureParentReportSettings(env) {
    return oncePerDb(env, "parent-report-settings", async () => {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS parent_report_settings (
  parent_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
    });
}

export async function getParentReportContentSettings(env, parentId) {
    await ensureParentReportSettings(env);
    const row = await env.DB.prepare("SELECT settings_json FROM parent_report_settings WHERE parent_id=?").bind(parentId).first();
    try {
        return normalizeReportContentSettings(JSON.parse(row?.settings_json || "{}"));
    } catch {
        return defaultReportContentSettings();
    }
}

export async function saveParentReportContentSettings(env, parentId, settings) {
    await ensureParentReportSettings(env);
    const normalized = normalizeReportContentSettings(settings);
    await env.DB.prepare("INSERT INTO parent_report_settings (parent_id, settings_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(parent_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at")
        .bind(parentId, JSON.stringify(normalized), nowIso())
        .run();
    return normalized;
}

export async function timezoneOffsetMinutes(env) {
    const row = await env.DB.prepare("SELECT value FROM system_settings WHERE key='timezone_offset_minutes'").first();
    const value = Number(row?.value ?? DEFAULT_TIMEZONE_OFFSET_MINUTES);
    return Number.isFinite(value) ? clampTimezoneOffset(value) : DEFAULT_TIMEZONE_OFFSET_MINUTES;
}

export function timezoneLabel(offsetMinutes) {
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMinutes);
    const hours = String(Math.floor(abs / 60)).padStart(2, "0");
    const minutes = String(abs % 60).padStart(2, "0");
    return `UTC${sign}${hours}:${minutes}`;
}

function dailyReviewWindow(offsetMinutes, at = nowIso()) {
    const local = new Date(toDate(at).getTime() + offsetMinutes * 60000);
    const year = local.getUTCFullYear();
    const month = local.getUTCMonth();
    const day = local.getUTCDate();
    const startMs = Date.UTC(year, month, day - 1) - offsetMinutes * 60000;
    const endMs = Date.UTC(year, month, day) - offsetMinutes * 60000;
    return {
        reviewDate: new Date(Date.UTC(year, month, day - 1)).toISOString().slice(0, 10),
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString()
    };
}

async function findOrCreateChildDailyReview(env, childId, offsetMinutes, at = nowIso()) {
    await ensureChildDailyReviewSchema(env);
    const window = dailyReviewWindow(offsetMinutes, at);
    await env.DB.prepare("INSERT OR IGNORE INTO child_daily_reviews (child_id, review_date, presented_at) VALUES (?, ?, ?)")
        .bind(childId, window.reviewDate, at).run();
    const review = await env.DB.prepare("SELECT * FROM child_daily_reviews WHERE child_id=? AND review_date=?")
        .bind(childId, window.reviewDate).first();
    return { ...window, review };
}

export async function childDailyReview(env, childId, offsetMinutes, at = nowIso()) {
    const child = await env.DB.prepare("SELECT daily_review_enabled FROM children WHERE id=? AND deleted_at IS NULL").bind(childId).first();
    if (!child || Number(child.daily_review_enabled) === 0) return null;
    const { reviewDate, start, end, review } = await findOrCreateChildDailyReview(env, childId, offsetMinutes, at);
    if (review?.acknowledged_at) return null;
    const rows = (await env.DB.prepare(`SELECT l.*,
 CASE WHEN l.source_type='task_required_penalty' AND l.amount<0 THEN (
   SELECT sum(x.amount)>=0 FROM point_ledger x WHERE x.parent_id=l.parent_id AND x.child_id=l.child_id
   AND x.source_type=l.source_type AND x.source_id=l.source_id AND x.period_key=l.period_key
 ) ELSE 0 END reversed
FROM point_ledger l WHERE child_id=? AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
ORDER BY datetime(created_at) DESC, created_at DESC, id DESC`)
        .bind(childId, start, end).all()).results;
    const notificationCount = Number((await env.DB.prepare(`SELECT COUNT(*) count FROM notifications
WHERE recipient_type='child' AND recipient_id=? AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)`)
        .bind(childId, start, end).first())?.count || 0);
    const items = await withLedgerSources(env, rows, offsetMinutes);
    const totals = items.reduce((value, row) => {
        const amount = Number(row.amount || 0);
        value.gained += Math.max(0, amount);
        value.deducted += Math.max(0, -amount);
        value.net += amount;
        value.praiseCount += row.source_type === "praise" ? 1 : 0;
        return value;
    }, { gained: 0, deducted: 0, net: 0, praiseCount: 0 });
    return {
        reviewDate,
        presentedAt: review.presented_at,
        timezoneLabel: timezoneLabel(offsetMinutes),
        totals,
        items,
        praiseItems: items.filter((row) => row.source_type === "praise"),
        notificationCount
    };
}

export async function acknowledgeChildDailyReview(env, childId, offsetMinutes, reviewDate, at = nowIso()) {
    const child = await env.DB.prepare("SELECT daily_review_enabled FROM children WHERE id=? AND deleted_at IS NULL").bind(childId).first();
    if (!child || Number(child.daily_review_enabled) === 0) return { status: "acknowledged" };
    const current = await findOrCreateChildDailyReview(env, childId, offsetMinutes, at);
    if (String(reviewDate || "") !== current.reviewDate) return { status: "invalid" };
    if (current.review?.acknowledged_at) return { status: "acknowledged" };
    await env.DB.batch([
        env.DB.prepare("UPDATE child_daily_reviews SET acknowledged_at=? WHERE child_id=? AND review_date=? AND acknowledged_at IS NULL")
            .bind(at, childId, current.reviewDate),
        env.DB.prepare(`UPDATE notifications SET read_at=?
WHERE recipient_type='child' AND recipient_id=? AND read_at IS NULL
  AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)`)
            .bind(at, childId, current.start, current.end)
    ]);
    return { status: "acknowledged" };
}

export function weekdayJson(value) {
    return JSON.stringify(normalizeWeekdays(value));
}

export function localTimeText(value, offsetMinutes) {
    const date = new Date(toDate(value).getTime() + offsetMinutes * 60000);
    return `${date.toISOString().slice(0, 19).replace("T", " ")}`;
}

export function ensureSystemErrorLogs(env) {
    return oncePerDb(env, "system-error-logs", async () => {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS system_error_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL DEFAULT 'error',
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '',
  status INTEGER,
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_system_error_logs_created ON system_error_logs(created_at DESC)").run();
    });
}

export async function logSystemError(env, { level = "error", source, message, stack = "", status = null, method = "", path = "", actor = null, metadata = {} }) {
    try {
        await ensureSystemErrorLogs(env);
        await env.DB.prepare(`INSERT INTO system_error_logs (id, level, source, message, stack, status, method, path, actor_type, actor_id, metadata_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(id(), level, String(source || "api"), String(message || "unknown error").slice(0, 1000), String(stack || "").slice(0, 4000), status, String(method || ""), String(path || ""), actor?.type || "", actor?.id || "", JSON.stringify(metadata || {}).slice(0, 2000), nowIso())
            .run();
    } catch {}
}

export async function cleanupSystemErrorLogs(env, retentionDays = 92, at = nowIso()) {
    await ensureSystemErrorLogs(env);
    const cutoff = new Date(Date.parse(at) - retentionDays * DAY_MS).toISOString();
    await env.DB.prepare("DELETE FROM system_error_logs WHERE created_at<?").bind(cutoff).run();
}

export function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

export function sessionDurationDays(rememberMe = false) {
    return rememberMe ? REMEMBER_SESSION_DAYS : SESSION_DAYS;
}

export function sessionExpiresAt(rememberMe = false) {
    return new Date(Date.now() + sessionDurationDays(rememberMe) * 86400000).toISOString();
}

export function isRememberedSession(session) {
    return Date.parse(session?.expires_at || "") - Date.now() > (SESSION_DAYS + 30) * 86400000;
}

export async function renewRememberedSession(env, session) {
    if (!isRememberedSession(session)) return false;
    const remaining = toDate(session.expires_at).getTime() - Date.now();
    if (remaining > (REMEMBER_SESSION_DAYS * 86400000) - REMEMBER_SESSION_RENEW_AFTER_MS) return false;
    await env.DB.prepare("UPDATE sessions SET expires_at=? WHERE token=?")
        .bind(sessionExpiresAt(true), session.token)
        .run();
    return true;
}

export async function settingNumber(env, key, fallback) {
    const row = await env.DB.prepare("SELECT value FROM system_settings WHERE key=?").bind(key).first();
    const num = Number(row?.value);
    return Number.isFinite(num) && num > 0 ? num : fallback;
}

export async function updateSetting(env, key, value) {
    await env.DB.prepare("INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
        .bind(key, String(value), nowIso())
        .run();
}

export async function ensureRequiredSettlementProgress(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_required_settlement_progress (
 task_id TEXT NOT NULL REFERENCES tasks(id), child_id TEXT NOT NULL REFERENCES children(id),
 parent_id TEXT NOT NULL REFERENCES users(id), rule_updated_at TEXT NOT NULL,
 next_period_at TEXT NOT NULL, PRIMARY KEY(task_id,child_id))`).run();
}

export async function settleRequiredTaskPenalties(env, at = nowIso(), onlyChildId) {
    await ensureRequiredTaskSchema(env);
    await ensureRequiredSettlementProgress(env);
    const offset = await timezoneOffsetMinutes(env);
    return env.DB.transaction(async () => {
        const taskRows = (await env.DB.prepare(`SELECT t.*, ta.child_id,
 p.rule_updated_at, p.next_period_at
FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id
JOIN children c ON c.id=ta.child_id AND c.parent_id=t.parent_id
JOIN users u ON u.id=t.parent_id
LEFT JOIN task_required_settlement_progress p ON p.task_id=t.id AND p.child_id=c.id
WHERE t.is_required=1 AND t.required_count>0 AND t.is_active=1 AND t.deleted_at IS NULL
AND c.status='active' AND c.deleted_at IS NULL AND u.status='active' AND u.deleted_at IS NULL
AND t.period IN ('daily','weekly','monthly')${onlyChildId ? " AND ta.child_id=?" : ""}`)
            .bind(...(onlyChildId ? [onlyChildId] : [])).all()).results;
        const candidates = [];
        for (const task of taskRows) {
            const activeFrom = toDate(task.updated_at || task.created_at).toISOString();
            const key = periodKey("daily", activeFrom, offset);
            let cursor = task.rule_updated_at === activeFrom ? task.next_period_at : null;
            if (!cursor) cursor = task.period === "daily"
                ? new Date(Date.parse(key + "T00:00:00Z") - offset * 60000).toISOString()
                : reportWindowRange(task.period, activeFrom, offset).start;
            for (let count = 0; count < 201; count++) {
                const end = nextPeriodReset(task.period, cursor, offset);
                if (!end || end > at) break;
                candidates.push({ task, cursor, end, activeFrom });
                cursor = end;
            }
        }
        candidates.sort((a, b) => a.end.localeCompare(b.end) || a.task.id.localeCompare(b.task.id) || a.task.child_id.localeCompare(b.task.child_id));
        let settled = 0;
        const leaves = new Map();
        for (const { task, cursor, end, activeFrom } of candidates.slice(0, 200)) {
            const periodKeyValue = periodKey(task.period, cursor, offset);
            const businessAt = new Date(Date.parse(end) - 1).toISOString();
            await env.DB.prepare(`INSERT INTO task_required_settlement_progress
(task_id,child_id,parent_id,rule_updated_at,next_period_at) VALUES (?,?,?,?,?)
ON CONFLICT(task_id,child_id) DO UPDATE SET rule_updated_at=excluded.rule_updated_at,next_period_at=excluded.next_period_at`)
                .bind(task.id, task.child_id, task.parent_id, activeFrom, end).run();
            if (!leaves.has(task.child_id)) leaves.set(task.child_id, await leaveDays(env, task.parent_id, task.child_id));
            let canSubmit = false;
            for (let day = Math.max(Date.parse(cursor), Date.parse(activeFrom)); day < Date.parse(end);) {
                const date = new Date(day).toISOString();
                if (!leaves.get(task.child_id).has(localDateKey(date, offset))
                    && isWeekdayAllowed(task.enabled_weekdays, date, offset)
                    && !taskSubmissionDeadlineState(task.period, task.submission_deadline_json, date, offset).locked) {
                    canSubmit = true;
                    break;
                }
                day = Date.parse(nextPeriodReset("daily", date, offset));
            }
            if (!canSubmit) continue;
            const existing = await env.DB.prepare("SELECT id FROM task_required_penalties WHERE task_id=? AND child_id=? AND period_key=?")
                .bind(task.id, task.child_id, periodKeyValue).first();
            if (existing) continue;
            const childStatus = await env.DB.prepare("SELECT status FROM children WHERE id=? AND deleted_at IS NULL").bind(task.child_id).first();
            if (!childStatus || childStatus.status !== "active") continue;
            const actualCount = await completedTaskCount(env, task.child_id, task.id, periodKeyValue);
            if (Number(actualCount) >= Number(task.required_count)) continue;
            const penaltyPoints = Math.abs(Number(task.required_penalty_points || 0));
            if (penaltyPoints <= 0) continue;
            const currentBalance = await balance(env, task.child_id);
            const actualPenalty = Math.min(penaltyPoints, currentBalance);
            if (actualPenalty <= 0) {
                await env.DB.prepare(`INSERT INTO task_required_penalties (id, task_id, child_id, parent_id, period_key, required_count, actual_count, penalty_points, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`)
                    .bind(id(), task.id, task.child_id, task.parent_id, periodKeyValue, task.required_count, actualCount, businessAt).run();
                settled++;
                continue;
            }
            const ledgerId = id();
            await env.DB.prepare(`INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note, created_at)
VALUES (?, ?, ?, ?, 'task_required_penalty', ?, ?, ?, ?)`)
                .bind(ledgerId, task.child_id, task.parent_id, -actualPenalty, task.id, periodKeyValue, "必做任务未达标扣分", businessAt).run();
            await notify(env, {
                recipientType: "child",
                recipientId: task.child_id,
                actorType: "system",
                actorId: null,
                title: "必做任务未达标扣分",
                body: `必做任务「${task.title}」未达标，扣除 ${actualPenalty} 积分。`,
                eventType: "task_required_penalty",
                relatedType: "point_ledger",
                relatedId: ledgerId,
                createdAt: businessAt
            });
            await env.DB.prepare(`INSERT INTO task_required_penalties (id, task_id, child_id, parent_id, period_key, required_count, actual_count, penalty_points, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .bind(id(), task.id, task.child_id, task.parent_id, periodKeyValue, task.required_count, actualCount, actualPenalty, businessAt).run();
            await recalcAchievements(env, task.parent_id, task.child_id, at);
            settled++;
        }
        return { settled, processed: Math.min(200, candidates.length), hasMore: candidates.length > 200 };
    });
}

export async function cleanupShortRetention(env, cutoffIso) {
    return env.DB.transaction(async () => {
        let refundedCount = 0;
        let recalledCount = 0;
        const refunded = (await env.DB.prepare("SELECT id FROM reward_redemptions WHERE refunded_at IS NOT NULL AND retention_until IS NOT NULL AND retention_until<=?").bind(cutoffIso).all()).results.map((row) => row.id);
        for (const redemptionId of refunded) {
            const pair = await env.DB.prepare("SELECT COUNT(*) count,SUM(amount) net FROM point_ledger WHERE source_id=? AND source_type IN ('reward','reward_refund')").bind(redemptionId).first();
            if (Number(pair.count) !== 2 || Number(pair.net) !== 0) continue;
            await env.DB.prepare("DELETE FROM notifications WHERE related_type='reward_redemption' AND related_id=?").bind(redemptionId).run();
            await env.DB.prepare("DELETE FROM point_ledger WHERE source_id=? AND source_type IN ('reward','reward_refund')").bind(redemptionId).run();
            await env.DB.prepare("DELETE FROM reward_redemptions WHERE id=?").bind(redemptionId).run();
            refundedCount++;
        }
        const recalled = (await env.DB.prepare("SELECT id, revoke_ledger_id FROM point_ledger WHERE revoked_at IS NOT NULL AND retention_until IS NOT NULL AND retention_until<=?").bind(cutoffIso).all()).results;
        for (const row of recalled) {
            const pair = await env.DB.prepare("SELECT COUNT(*) count,SUM(amount) net FROM point_ledger WHERE id IN (?,?)").bind(row.id, row.revoke_ledger_id || "").first();
            if (Number(pair.count) !== 2 || Number(pair.net) !== 0) continue;
            await env.DB.prepare("DELETE FROM notifications WHERE related_type='point_ledger' AND related_id IN (?, ?)").bind(row.id, row.revoke_ledger_id || "").run();
            await env.DB.prepare("DELETE FROM point_ledger WHERE id IN (?, ?)").bind(row.id, row.revoke_ledger_id || "").run();
            recalledCount++;
        }
        return { refundedRedemptions: refundedCount, recalledLedgerEntries: recalledCount };
    });
}

export function ensureArchiveFacts(env) {
    return oncePerDb(env, "archive-facts", async () => {
        await ensureRetentionSchema(env);
        await ensureColumn(env, "activity_archives", "earned_points", "earned_points INTEGER NOT NULL DEFAULT 0");
        await ensureColumn(env, "activity_archives", "history_complete", "history_complete INTEGER NOT NULL DEFAULT 0");
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS activity_archive_facts (
 event_type TEXT NOT NULL,event_id TEXT NOT NULL,parent_id TEXT NOT NULL REFERENCES users(id),
 child_id TEXT NOT NULL REFERENCES children(id),event_at TEXT NOT NULL,data_json TEXT NOT NULL,
 PRIMARY KEY(event_type,event_id))`).run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_archive_facts_child ON activity_archive_facts(parent_id,child_id,event_type,event_at)").run();
    });
}

export async function historicalActivityIncomplete(env, parentId, childId) {
    await ensureArchiveFacts(env);
    return !!(await env.DB.prepare("SELECT 1 FROM activity_archives WHERE parent_id=? AND child_id=? AND history_complete=0 LIMIT 1").bind(parentId, childId).first());
}

async function archivedFacts(env, parentId, childId, type) {
    await ensureArchiveFacts(env);
    return (await env.DB.prepare("SELECT data_json FROM activity_archive_facts WHERE parent_id=? AND child_id=? AND event_type=?")
        .bind(parentId, childId, type).all()).results.map((row) => JSON.parse(row.data_json));
}

export async function archiveOldActivity(env, cutoffIso, offsetMinutes = 480, at = nowIso()) {
    await ensureArchiveFacts(env);
    await ensureRedemptionAmountSchema(env);
    return env.DB.transaction(async () => {
        const ledger = (await env.DB.prepare(`SELECT pl.* FROM point_ledger pl
WHERE datetime(pl.created_at)<datetime(?) AND pl.source_type!='activity_archive'
AND pl.revoked_at IS NULL AND pl.revoke_ledger_id IS NULL
AND pl.source_type NOT IN ('praise','criticism','feedback_recall')
AND NOT EXISTS (SELECT 1 FROM point_ledger related WHERE related.revoke_ledger_id=pl.id)
AND NOT EXISTS (SELECT 1 FROM reward_redemptions rr WHERE rr.id=pl.source_id AND rr.parent_id=pl.parent_id AND pl.source_type IN ('reward','reward_refund','reward_cancel') AND (rr.status IN ('pending','redeemed') OR rr.refunded_at IS NOT NULL))
AND NOT EXISTS (SELECT 1 FROM task_submissions ts WHERE ts.task_id=pl.source_id AND ts.child_id=pl.child_id AND ts.parent_id=pl.parent_id AND ts.period_key=pl.period_key AND ts.status='pending' AND pl.source_type='task_required_penalty')
ORDER BY datetime(pl.created_at),pl.id LIMIT 500`).bind(cutoffIso).all()).results;
        const submissions = (await env.DB.prepare(`SELECT s.*,t.category_id FROM task_submissions s JOIN tasks t ON t.id=s.task_id
WHERE datetime(s.submitted_at)<datetime(?) AND s.status!='pending' AND t.period!='once'
AND NOT EXISTS (SELECT 1 FROM task_submissions pending WHERE pending.task_id=s.task_id AND pending.child_id=s.child_id AND pending.parent_id=s.parent_id AND pending.period_key=s.period_key AND pending.status='pending')
ORDER BY datetime(s.submitted_at),s.id LIMIT 500`).bind(cutoffIso).all()).results;
        const redemptions = (await env.DB.prepare(`SELECT rr.* FROM reward_redemptions rr
WHERE datetime(rr.requested_at)<datetime(?) AND rr.status='cancelled'
AND NOT EXISTS (SELECT 1 FROM point_ledger pl WHERE pl.source_id=rr.id AND pl.parent_id=rr.parent_id)
ORDER BY datetime(rr.requested_at),rr.id LIMIT 500`).bind(cutoffIso).all()).results;
        const groups = new Map();
        const groupFor = (row, stamp) => {
            const month = periodKey("monthly", stamp, offsetMinutes);
            const key = row.parent_id + ":" + row.child_id + ":" + month;
            if (!groups.has(key)) groups.set(key, { parentId: row.parent_id, childId: row.child_id, month, net: 0, earned: 0, approved: 0, rejected: 0, requested: 0, cancelled: 0 });
            return groups.get(key);
        };
        const fact = async (type, row, stamp, data) => env.DB.prepare("INSERT OR IGNORE INTO activity_archive_facts (event_type,event_id,parent_id,child_id,event_at,data_json) VALUES (?,?,?,?,?,?)")
            .bind(type, row.id, row.parent_id, row.child_id, toDate(stamp).toISOString(), JSON.stringify(data)).run();
        for (const row of ledger) {
            const group = groupFor(row, row.created_at);
            group.net += Number(row.amount);
            if (["task", "task_set"].includes(row.source_type) && Number(row.amount) > 0) {
                group.earned += Number(row.amount);
                await fact("earned", row, row.created_at, { amount: row.amount, created_at: toDate(row.created_at).toISOString() });
            }
        }
        for (const row of submissions) {
            const group = groupFor(row, row.submitted_at);
            group[row.status === "approved" ? "approved" : "rejected"]++;
            if (row.status === "approved") await fact("task", row, row.submitted_at, { task_id: row.task_id, category_id: row.category_id, submitted_at: toDate(row.submitted_at).toISOString(), period_key: row.period_key });
        }
        for (const row of redemptions) {
            const group = groupFor(row, row.requested_at);
            group.requested++;
            group.cancelled++;
        }
        for (const group of groups.values()) {
            const archiveId = `archive:${group.childId}:${group.month}`;
            const end = reportWindowRange("monthly", new Date(Date.parse(group.month + "-01T00:00:00Z") - offsetMinutes * 60000), offsetMinutes).end;
            await env.DB.prepare(`INSERT INTO activity_archives (id,parent_id,child_id,month_key,net_points,earned_points,history_complete,tasks_approved,tasks_rejected,rewards_requested,rewards_cancelled,archived_at)
VALUES (?,?,?,?,?,?,1,?,?,?,?,?) ON CONFLICT(parent_id,child_id,month_key) DO UPDATE SET
net_points=activity_archives.net_points+excluded.net_points,earned_points=activity_archives.earned_points+excluded.earned_points,
tasks_approved=activity_archives.tasks_approved+excluded.tasks_approved,tasks_rejected=activity_archives.tasks_rejected+excluded.tasks_rejected,
rewards_requested=activity_archives.rewards_requested+excluded.rewards_requested,rewards_cancelled=activity_archives.rewards_cancelled+excluded.rewards_cancelled,archived_at=excluded.archived_at`)
                .bind(archiveId, group.parentId, group.childId, group.month, group.net, group.earned, group.approved, group.rejected, group.requested, group.cancelled, at).run();
            const previous = await env.DB.prepare("SELECT id FROM point_ledger WHERE source_type='activity_archive' AND source_id=? AND parent_id=? AND child_id=?").bind(archiveId, group.parentId, group.childId).first();
            if (previous) await env.DB.prepare("UPDATE point_ledger SET amount=amount+? WHERE id=?").bind(group.net, previous.id).run();
            else if (group.net) await env.DB.prepare("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,period_key,note,created_at) VALUES (?,?,?,?,'activity_archive',?,?,?,?)")
                .bind(id(), group.childId, group.parentId, group.net, archiveId, group.month, "Monthly activity archive", end).run();
        }
        for (const [table, rows] of [["point_ledger", ledger], ["task_submissions", submissions], ["reward_redemptions", redemptions]]) {
            for (const row of rows) await env.DB.prepare(`DELETE FROM ${table} WHERE id=? AND parent_id=? AND child_id=?`).bind(row.id, row.parent_id, row.child_id).run();
        }
        const notifications = await env.DB.prepare("DELETE FROM notifications WHERE datetime(created_at)<datetime(?) AND read_at IS NOT NULL").bind(cutoffIso).run();
        return { archiveGroups: groups.size, archivedLedgerEntries: ledger.length, deletedLedgerEntries: ledger.length, deletedSubmissions: submissions.length, deletedRedemptions: redemptions.length, deletedNotifications: notifications.meta.changes };
    });
}

export async function hardDeleteSoftDeleted(env, cutoffIso, at = nowIso()) {
    await ensureRequiredSettlementProgress(env);
    await ensureTaskSetSchema(env);
    const expiredSessions = await env.DB.prepare("DELETE FROM sessions WHERE datetime(expires_at)<datetime(?)").bind(at).run();
    const hasTaskHelp = await tableExists(env, "task_help");
    const hasSubReq = await tableExists(env, "submission_requests");
    const hasDeadlineExempt = await tableExists(env, "task_submission_deadline_exemptions");
    const extraTaskChecks = [
        "  AND NOT EXISTS (SELECT 1 FROM task_set_members WHERE task_id=tasks.id)",
        ...(hasTaskHelp ? ["  AND NOT EXISTS (SELECT 1 FROM task_help WHERE task_id=tasks.id)"] : []),
        ...(hasSubReq ? ["  AND NOT EXISTS (SELECT 1 FROM submission_requests WHERE task_id=tasks.id)"] : []),
        ...(hasDeadlineExempt ? ["  AND NOT EXISTS (SELECT 1 FROM task_submission_deadline_exemptions WHERE task_id=tasks.id)"] : [])
    ].join("\n");
    const taskCandidateSql = `SELECT id FROM tasks
WHERE deleted_at IS NOT NULL AND deleted_at<?
  AND NOT EXISTS (SELECT 1 FROM task_submissions WHERE task_id=tasks.id)
  AND NOT EXISTS (SELECT 1 FROM reward_prerequisites WHERE task_id=tasks.id)
  AND NOT EXISTS (SELECT 1 FROM achievements WHERE target_task_id=tasks.id)
  AND NOT EXISTS (SELECT 1 FROM task_required_penalties WHERE task_id=tasks.id)
  AND NOT EXISTS (SELECT 1 FROM task_required_settlement_progress WHERE task_id=tasks.id)
  AND NOT EXISTS (SELECT 1 FROM child_schedule_items WHERE task_id=tasks.id)
${extraTaskChecks}`;
    const taskAssignees = await env.DB.prepare(`DELETE FROM task_assignees WHERE task_id IN (${taskCandidateSql})`).bind(cutoffIso).run();
    const tasks = await env.DB.prepare(`DELETE FROM tasks WHERE id IN (${taskCandidateSql})`).bind(cutoffIso).run();
    const rewardCandidateSql = `SELECT id FROM rewards
WHERE deleted_at IS NOT NULL AND deleted_at<?
  AND NOT EXISTS (SELECT 1 FROM reward_redemptions WHERE reward_id=rewards.id)
  AND NOT EXISTS (SELECT 1 FROM achievements WHERE unlock_reward_id=rewards.id)`;
    const rewardAssignees = await env.DB.prepare(`DELETE FROM reward_assignees WHERE reward_id IN (${rewardCandidateSql})`).bind(cutoffIso).run();
    const rewardPrerequisites = await env.DB.prepare(`DELETE FROM reward_prerequisites WHERE reward_id IN (${rewardCandidateSql})`).bind(cutoffIso).run();
    const rewards = await env.DB.prepare(`DELETE FROM rewards WHERE id IN (${rewardCandidateSql})`).bind(cutoffIso).run();
    const achievements = await env.DB.prepare(`DELETE FROM achievements
WHERE deleted_at IS NOT NULL AND deleted_at<?
  AND NOT EXISTS (SELECT 1 FROM child_achievements WHERE achievement_id=achievements.id)`).bind(cutoffIso).run();
    const feedbackTemplates = await env.DB.prepare(`DELETE FROM feedback_templates
WHERE deleted_at IS NOT NULL AND deleted_at<?
  AND NOT EXISTS (SELECT 1 FROM point_ledger WHERE source_id=feedback_templates.id AND source_type IN ('praise', 'criticism', 'feedback_recall'))`).bind(cutoffIso).run();
    return {
        expiredSessions: expiredSessions?.meta?.changes || 0,
        taskAssignees: taskAssignees?.meta?.changes || 0,
        tasks: tasks?.meta?.changes || 0,
        rewardAssignees: rewardAssignees?.meta?.changes || 0,
        rewardPrerequisites: rewardPrerequisites?.meta?.changes || 0,
        rewards: rewards?.meta?.changes || 0,
        achievements: achievements?.meta?.changes || 0,
        feedbackTemplates: feedbackTemplates?.meta?.changes || 0
    };
}

export async function cleanupAiJobHistory(env, cutoffIso) {
    const cleanupJobs = [
        { table: "ai_generation_queue", sql: "DELETE FROM ai_generation_queue WHERE status IN ('completed', 'failed') AND COALESCE(completed_at, created_at)<?" },
        { table: "ai_scheduled_refresh_runs", sql: "DELETE FROM ai_scheduled_refresh_runs WHERE status IN ('completed', 'completed_with_errors', 'failed') AND COALESCE(completed_at, triggered_at)<?" },
        { table: "ai_cartoon_report_jobs", sql: "DELETE FROM ai_cartoon_report_jobs WHERE status IN ('completed', 'failed') AND COALESCE(completed_at, updated_at, created_at)<?" }
    ];
    const deleted = {};
    for (const job of cleanupJobs) {
        deleted[job.table] = 0;
        if (await tableExists(env, job.table)) {
            const result = await env.DB.prepare(job.sql).bind(cutoffIso).run();
            deleted[job.table] = result?.meta?.changes || 0;
        }
    }
    return deleted;
}

const AI_JOB_STAT_TABLES = [
    { key: "generationQueue", table: "ai_generation_queue", label: "AI 文本队列", createdColumn: "created_at", failureStatuses: ["failed"], terminalStatuses: ["completed", "failed"] },
    { key: "scheduledRefreshRuns", table: "ai_scheduled_refresh_runs", label: "定时 AI 刷新", createdColumn: "triggered_at", failureStatuses: ["failed", "completed_with_errors"], terminalStatuses: ["completed", "completed_with_errors", "failed"] },
    { key: "cartoonReportJobs", table: "ai_cartoon_report_jobs", label: "周/月报绘图队列", createdColumn: "created_at", failureStatuses: ["failed"], terminalStatuses: ["completed", "failed"] }
];

function sqlStringList(values) {
    return values.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(", ");
}

async function aiJobTableStats(env, spec, sinceIso) {
    if (!(await tableExists(env, spec.table))) {
        return { ...spec, exists: false, total: 0, backlog: 0, pending: 0, processing: 0, failedRecent: 0, terminalRecent: 0, failureRate: 0, statusCounts: {} };
    }
    const rows = (await env.DB.prepare(`SELECT status, COUNT(*) count FROM ${spec.table} GROUP BY status`).all()).results;
    const statusCounts = {};
    for (const row of rows) statusCounts[row.status] = Number(row.count || 0);
    const terminalList = sqlStringList(spec.terminalStatuses);
    const failureList = sqlStringList(spec.failureStatuses);
    const recent = await env.DB.prepare(`SELECT COUNT(*) terminal_count,
  COALESCE(SUM(CASE WHEN status IN (${failureList}) THEN 1 ELSE 0 END), 0) failed_count
FROM ${spec.table}
WHERE ${spec.createdColumn}>=? AND status IN (${terminalList})`).bind(sinceIso).first();
    const terminalRecent = Number(recent?.terminal_count || 0);
    const failedRecent = Number(recent?.failed_count || 0);
    const pending = Number(statusCounts.pending || 0);
    const processing = Number(statusCounts.processing || 0);
    return {
        ...spec,
        exists: true,
        total: Object.values(statusCounts).reduce((sum, value) => sum + Number(value || 0), 0),
        backlog: pending + processing,
        pending,
        processing,
        failedRecent,
        terminalRecent,
        failureRate: terminalRecent > 0 ? failedRecent / terminalRecent : 0,
        statusCounts
    };
}

export async function getMaintenanceStats(env) {
    await ensureRetentionSchema(env);
    await ensureReportWindowIndexes(env);
    const [detailDays, shortDays, aiJobDays, lastRun, lastStats] = await Promise.all([
        settingNumber(env, "detail_retention_days", 365),
        settingNumber(env, "short_record_retention_days", 7),
        settingNumber(env, "ai_job_retention_days", DEFAULT_AI_JOB_RETENTION_DAYS),
        env.DB.prepare("SELECT value FROM system_settings WHERE key='cleanup_last_run_at'").first(),
        env.DB.prepare("SELECT value FROM system_settings WHERE key='cleanup_last_stats_json'").first()
    ]);
    let parsedLastStats = {};
    try {
        parsedLastStats = lastStats?.value ? JSON.parse(lastStats.value) : {};
    } catch {
        parsedLastStats = {};
    }
    const sinceIso = new Date(Date.now() - 7 * DAY_MS).toISOString();
    const queues = [];
    for (const spec of AI_JOB_STAT_TABLES) queues.push(await aiJobTableStats(env, spec, sinceIso));
    return {
        retentionDays: { detail: detailDays, shortRecord: shortDays, aiJob: aiJobDays },
        lastRunAt: lastRun?.value || "",
        lastRunStats: parsedLastStats,
        aiJobs: {
            since: sinceIso,
            queues,
            totalBacklog: queues.reduce((sum, item) => sum + Number(item.backlog || 0), 0),
            failedRecent: queues.reduce((sum, item) => sum + Number(item.failedRecent || 0), 0),
            terminalRecent: queues.reduce((sum, item) => sum + Number(item.terminalRecent || 0), 0)
        }
    };
}

export async function maybeRunMaintenance(env, at = nowIso(), settleRequired = true) {
    await ensureRetentionSchema(env);
    await ensureReportWindowIndexes(env);
    const last = await env.DB.prepare("SELECT value FROM system_settings WHERE key='cleanup_last_run_at'").first();
    if (last?.value && Date.parse(at) - toDate(last.value).getTime() < DAY_MS) return;
    const detailDays = await settingNumber(env, "detail_retention_days", 365);
    const shortDays = await settingNumber(env, "short_record_retention_days", 7);
    const aiJobDays = await settingNumber(env, "ai_job_retention_days", DEFAULT_AI_JOB_RETENTION_DAYS);
    const detailCutoff = new Date(Date.parse(at) - detailDays * DAY_MS).toISOString();
    const shortCutoff = new Date(Date.parse(at) - shortDays * DAY_MS).toISOString();
    const aiJobCutoff = new Date(Date.parse(at) - aiJobDays * DAY_MS).toISOString();
    try {
        const shortRetention = await cleanupShortRetention(env, shortCutoff);
        const requiredPenalties = settleRequired ? await settleRequiredTaskPenalties(env, at) : { settled: 0 };
        const offset = await timezoneOffsetMinutes(env);
        const activityArchive = await archiveOldActivity(env, detailCutoff, offset, at);
        const softDeleted = await hardDeleteSoftDeleted(env, detailCutoff, at);
        const aiJobHistory = await cleanupAiJobHistory(env, aiJobCutoff);
        await cleanupSystemErrorLogs(env, 92, at);
        const stats = {
            ranAt: at,
            retentionDays: { detail: detailDays, shortRecord: shortDays, aiJob: aiJobDays },
            cutoffs: { detail: detailCutoff, shortRecord: shortCutoff, aiJob: aiJobCutoff },
            shortRetention,
            requiredPenalties,
            activityArchive,
            softDeleted,
            aiJobHistory
        };
        await updateSetting(env, "cleanup_last_stats_json", JSON.stringify(stats));
        await updateSetting(env, "cleanup_last_run_at", at);
        return stats;
    } catch (error) {
        await logSystemError(env, {
            source: "maintenance",
            message: error?.message || String(error || "maintenance failed"),
            stack: error?.stack || "",
            status: 500
        });
        throw error;
    }
}

export async function bootstrap(env, at = nowIso(), maintenance = true) {
    return oncePerDb(env, "bootstrap", async () => {
        await ensureSystemSettings(env);
        await ensureSystemErrorLogs(env);
        await ensureAdmin(env);
        await ensureChildScheduleSchema(env);
        await ensureChildTaskWallOrderSchema(env);
        await ensureChildDailyReviewSchema(env);
        if (maintenance) await maybeRunMaintenance(env, at);
    });
}

export function ensureRewardOnceSchema(env) {
    return oncePerDb(env, "reward-once-schema", async () => {
        const schema = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='rewards'").first();
        if (!schema?.sql || String(schema.sql).includes("'once'")) return;
        await env.DB.prepare("PRAGMA foreign_keys = OFF").run();
        await env.DB.prepare("DROP TABLE IF EXISTS reward_assignees_backup").run();
        await env.DB.prepare("DROP TABLE IF EXISTS reward_redemptions_backup").run();
        await env.DB.prepare("DROP TABLE IF EXISTS rewards_new").run();
        await env.DB.prepare("CREATE TABLE reward_assignees_backup AS SELECT * FROM reward_assignees").run();
        await env.DB.prepare("CREATE TABLE reward_redemptions_backup AS SELECT * FROM reward_redemptions").run();
        await env.DB.prepare(`CREATE TABLE rewards_new (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cost_points INTEGER NOT NULL CHECK(cost_points >= 0),
  stock INTEGER,
  limit_period TEXT NOT NULL DEFAULT 'daily' CHECK(limit_period IN ('none', 'daily', 'weekly', 'monthly', 'once')),
  limit_count INTEGER,
  redeem_weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]',
  icon_type TEXT NOT NULL DEFAULT 'emoji',
  icon_value TEXT NOT NULL DEFAULT '🎁',
  is_active INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
        await env.DB.prepare(`INSERT INTO rewards_new (
  id, parent_id, title, description, cost_points, stock, limit_period, limit_count, redeem_weekdays,
  icon_type, icon_value, is_active, deleted_at, created_at, updated_at
) SELECT id, parent_id, title, description, cost_points, stock, limit_period, limit_count, '[1,2,3,4,5,6,0]',
  icon_type, icon_value, is_active, deleted_at, created_at, updated_at FROM rewards`).run();
        await env.DB.prepare("DROP TABLE reward_assignees").run();
        await env.DB.prepare("DROP TABLE reward_redemptions").run();
        await env.DB.prepare("DROP TABLE rewards").run();
        await env.DB.prepare("ALTER TABLE rewards_new RENAME TO rewards").run();
        await env.DB.prepare("CREATE TABLE reward_assignees (reward_id TEXT NOT NULL REFERENCES rewards(id), child_id TEXT NOT NULL REFERENCES children(id), PRIMARY KEY (reward_id, child_id))").run();
        await env.DB.prepare(`CREATE TABLE reward_redemptions (
  id TEXT PRIMARY KEY,
  reward_id TEXT NOT NULL REFERENCES rewards(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  parent_id TEXT NOT NULL REFERENCES users(id),
  period_key TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'redeemed', 'cancelled')),
  redeemed_at TEXT,
  cancelled_at TEXT,
  hidden_from_child_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`).run();
        await env.DB.prepare("INSERT INTO reward_assignees SELECT * FROM reward_assignees_backup").run();
        await env.DB.prepare("INSERT INTO reward_redemptions (id, reward_id, child_id, parent_id, period_key, requested_at, status, redeemed_at, cancelled_at, created_at) SELECT id, reward_id, child_id, parent_id, period_key, requested_at, status, redeemed_at, cancelled_at, created_at FROM reward_redemptions_backup").run();
        await env.DB.prepare("DROP TABLE reward_assignees_backup").run();
        await env.DB.prepare("DROP TABLE reward_redemptions_backup").run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_redemptions_parent_status ON reward_redemptions(parent_id, status)").run();
        await env.DB.prepare("PRAGMA foreign_keys = ON").run();
    });
}

export async function ensureRedemptionAmountSchema(env) {
    return oncePerDb(env, "redemption-amount", async () => {
        await ensureColumn(env, "reward_redemptions", "charged_points", "charged_points INTEGER");
        await env.DB.prepare(`UPDATE reward_redemptions SET charged_points=(
SELECT -SUM(amount) FROM point_ledger WHERE source_type='reward' AND source_id=reward_redemptions.id
AND parent_id=reward_redemptions.parent_id AND child_id=reward_redemptions.child_id)
WHERE charged_points IS NULL`).run();
    });
}

export async function redemptionChargedPoints(env, redemption) {
    await ensureRedemptionAmountSchema(env);
    const row = await env.DB.prepare("SELECT charged_points FROM reward_redemptions WHERE id=? AND parent_id=? AND child_id=?")
        .bind(redemption.id, redemption.parent_id, redemption.child_id).first();
    if (row?.charged_points !== null && row?.charged_points !== undefined) return Number(row.charged_points);
    const debit = await env.DB.prepare("SELECT -SUM(amount) points FROM point_ledger WHERE source_type='reward' AND source_id=? AND parent_id=? AND child_id=?")
        .bind(redemption.id, redemption.parent_id, redemption.child_id).first();
    if (debit?.points === null || debit?.points === undefined)
        throw fail("HISTORICAL_AMOUNT_UNAVAILABLE", "原兑换扣分明细已缺失，无法核实退款金额", 409);
    await env.DB.prepare("UPDATE reward_redemptions SET charged_points=? WHERE id=? AND parent_id=?")
        .bind(debit.points, redemption.id, redemption.parent_id).run();
    return Number(debit.points);
}

export async function reverseRequiredPenalty(env, sub, audit) {
    const penalty = await env.DB.prepare(`SELECT p.* FROM task_required_penalties p
WHERE task_id=? AND child_id=? AND parent_id=? AND period_key=? AND penalty_points>0
AND (SELECT COUNT(*) FROM task_submissions s WHERE s.task_id=p.task_id AND s.child_id=p.child_id
 AND s.parent_id=p.parent_id AND s.period_key=p.period_key AND s.status='approved')>=p.required_count`)
        .bind(sub.task_id, sub.child_id, sub.parent_id, sub.period_key).first();
    if (!penalty) return;
    const rows = (await env.DB.prepare(`SELECT amount FROM point_ledger WHERE source_type='task_required_penalty'
AND source_id=? AND child_id=? AND parent_id=? AND period_key=?`)
        .bind(sub.task_id, sub.child_id, sub.parent_id, sub.period_key).all()).results;
    if (!rows.length) return;
    const remaining = Math.max(0, -rows.reduce((sum, row) => sum + Number(row.amount || 0), 0));
    if (remaining > 0) {
        await env.DB.prepare(`INSERT INTO point_ledger
(id,child_id,parent_id,amount,source_type,source_id,period_key,note,actor_type,actor_id,actor_label_snapshot,created_at)
VALUES (?,?,?,?,'task_required_penalty',?,?,'跨周期审核通过，退回必做扣分',?,?,?,?)`)
            .bind(id(), sub.child_id, sub.parent_id, remaining, sub.task_id, sub.period_key, audit.type, audit.id, audit.label, nowIso()).run();
    }
}

export async function findActiveSession(env, request) {
    const tokens = cookies(request, "session");
    if (!tokens.length) return null;
    const now = nowIso();
    for (const token of tokens) {
        const hashed = hashSessionToken(token);
        const session = await env.DB.prepare("SELECT * FROM sessions WHERE token IN (?, ?) AND datetime(expires_at) > datetime(?)")
            .bind(hashed, token, now).first();
        if (!session) continue;
        if (session.token === token) {
            await env.DB.prepare("UPDATE sessions SET token=? WHERE token=?").bind(hashed, token).run();
            session.token = hashed;
        }
        return { token, session };
    }
    return null;
}

export async function actorFromRequest(request, env) {
    const active = await findActiveSession(env, request);
    if (!active) return null;
    const { session } = active;
    if (session.actor_type === "child") {
        const child = await env.DB.prepare("SELECT c.id, c.parent_id, c.username, c.display_name FROM children c JOIN users p ON p.id=c.parent_id WHERE c.id=? AND c.status='active' AND c.deleted_at IS NULL AND p.status='active' AND p.deleted_at IS NULL")
            .bind(session.actor_id).first();
        return child
            ? { type: "child", id: child.id, role: "child", parentId: child.parent_id, parent_id: child.parent_id, username: child.username, displayName: child.display_name }
            : null;
    }
    if (session.actor_type === "user" && String(session.actor_id || "").startsWith("delegate:")) {
        await ensureParentDelegatesSchema(env);
        const delegateId = String(session.actor_id).slice("delegate:".length);
        const delegate = await env.DB.prepare(`SELECT d.id, d.parent_id, d.username, d.display_name, d.operator_label, u.display_name parent_display_name
FROM parent_delegates d
JOIN users u ON u.id=d.parent_id
WHERE d.id=? AND d.status='active' AND d.deleted_at IS NULL AND u.status='active' AND u.deleted_at IS NULL`)
            .bind(delegateId).first();
        return delegate ? {
            type: "user",
            id: delegate.parent_id,
            delegateId: delegate.id,
            role: "parent_delegate",
            parentId: delegate.parent_id,
            parent_id: delegate.parent_id,
            username: delegate.username,
            displayName: delegate.display_name,
            operatorLabel: delegate.operator_label || delegate.display_name || delegate.parent_display_name
        } : null;
    }
    const user = await env.DB.prepare("SELECT id, role, username, display_name, operator_label FROM users WHERE id=? AND status='active' AND deleted_at IS NULL")
        .bind(session.actor_id).first();
    return user ? { type: "user", id: user.id, role: user.role, username: user.username, displayName: user.display_name, operatorLabel: user.operator_label || user.display_name } : null;
}

export function requireRole(actor, roles) {
    if (!actor) throw fail("UNAUTHENTICATED", "请先登录", 401);
    if (!roles.includes(actor.role)) throw fail("FORBIDDEN", "没有权限执行此操作", 403);
    return actor;
}

export function parentOwnerId(actor) {
    return actor?.role === "parent_delegate" ? actor.parentId || actor.parent_id || actor.id : actor?.id;
}

export function actorAudit(actor) {
    if (!actor) return { type: "system", id: "", label: "system" };
    if (actor.role === "parent_delegate") {
        return { type: "user", id: `delegate:${actor.delegateId || ""}`, label: actor.operatorLabel || actor.displayName || "协同管理" };
    }
    if (actor.role === "parent") {
        return { type: "user", id: actor.id, label: actor.operatorLabel || actor.displayName || "家长" };
    }
    if (actor.role === "child") {
        return { type: "child", id: actor.id, label: actor.displayName || "孩子" };
    }
    return { type: actor.type || "user", id: actor.id || "", label: actor.displayName || actor.username || "操作者" };
}

export async function childIdsForParent(env, parentId) {
    const rows = await env.DB.prepare("SELECT id FROM children WHERE parent_id=? AND deleted_at IS NULL").bind(parentId).all();
    return rows.results.map((row) => row.id);
}

export async function activeAiChild(env, parentId, childId) {
    return env.DB.prepare(`SELECT c.* FROM children c JOIN users p ON p.id=c.parent_id
WHERE c.id=? AND c.parent_id=? AND c.status='active' AND c.deleted_at IS NULL AND c.ai_enabled=1
AND p.status='active' AND p.deleted_at IS NULL`).bind(childId, parentId).first();
}

export async function usernameExists(env, username, ignore) {
    const normalized = String(username || "").trim();
    if (!normalized) return false;
    const user = await env.DB.prepare("SELECT id FROM users WHERE username=? AND deleted_at IS NULL").bind(normalized).first();
    if (user && ignore !== `user:${user.id}`) return true;
    const child = await env.DB.prepare("SELECT id FROM children WHERE username=? AND deleted_at IS NULL").bind(normalized).first();
    if (child && ignore !== `child:${child.id}`) return true;
    await ensureParentDelegatesSchema(env);
    const delegate = await env.DB.prepare("SELECT id FROM parent_delegates WHERE username=? AND deleted_at IS NULL").bind(normalized).first();
    return !!(delegate && ignore !== `delegate:${delegate.id}`);
}

export async function validateChildIds(env, parentId, childIds) {
    if (!childIds || !childIds.length) return;
    const placeholders = childIds.map(() => "?").join(",");
    const rows = await env.DB.prepare(`SELECT id FROM children WHERE id IN (${placeholders}) AND parent_id=? AND deleted_at IS NULL`)
        .bind(...childIds, parentId).all();
    const valid = new Set(rows.results.map((r) => r.id));
    const invalid = childIds.filter((cid) => !valid.has(cid));
    if (invalid.length) throw fail("FORBIDDEN", `孩子 ID 不属于当前家长: ${invalid.join(", ")}`, 403);
}

export async function validateTaskIds(env, parentId, taskIds) {
    if (!taskIds || !taskIds.length) return;
    const placeholders = taskIds.map(() => "?").join(",");
    const rows = await env.DB.prepare(`SELECT id FROM tasks WHERE id IN (${placeholders}) AND parent_id=? AND deleted_at IS NULL`)
        .bind(...taskIds, parentId).all();
    const valid = new Set(rows.results.map((r) => r.id));
    const invalid = taskIds.filter((tid) => !valid.has(tid));
    if (invalid.length) throw fail("FORBIDDEN", `任务 ID 不属于当前家长: ${invalid.join(", ")}`, 403);
}

export async function validateCategoryOwnership(env, parentId, categoryId) {
    if (!categoryId) return;
    const cat = await env.DB.prepare("SELECT id, is_system FROM task_categories WHERE id=? AND is_active=1 AND ((is_system=1 AND owner_id IS NULL) OR owner_id=?)")
        .bind(categoryId, parentId).first();
    if (!cat) throw fail("FORBIDDEN", "分类不存在或不属于当前家长", 403);
}

export async function replaceAssignees(env, parentId, table, key, keyValue, childIds) {
    await validateChildIds(env, parentId, childIds || []);
    await env.DB.prepare(`DELETE FROM ${table} WHERE ${key}=?`).bind(keyValue).run();
    for (const childId of new Set(childIds || [])) {
        await env.DB.prepare(`INSERT INTO ${table} (${key}, child_id) VALUES (?, ?)`).bind(keyValue, childId).run();
    }
}

export async function replaceRewardPrerequisites(env, parentId, rewardId, prerequisites = []) {
    for (const item of prerequisites) {
        const count = Number(item.requiredCount ?? item.required_count ?? 1);
        if (!(item.taskId || item.task_id) || !Number.isInteger(count) || count < 1) {
            throw fail("BAD_REQUEST", "奖励前置任务和次数无效，次数必须为正整数", 400);
        }
    }
    const taskIds = prerequisites.map((item) => String(item.taskId || item.task_id || "").trim()).filter(Boolean);
    await validateTaskIds(env, parentId, taskIds);
    await env.DB.prepare("DELETE FROM reward_prerequisites WHERE reward_id=?").bind(rewardId).run();
    for (const item of prerequisites) {
        const taskId = String(item.taskId || item.task_id || "").trim();
        const requiredCount = Math.max(1, Number(item.requiredCount || item.required_count || 1));
        if (taskId) {
            await env.DB.prepare("INSERT OR REPLACE INTO reward_prerequisites (reward_id, task_id, required_count) VALUES (?, ?, ?)")
                .bind(rewardId, taskId, requiredCount).run();
        }
    }
}

export async function rewardPrerequisites(env, rewardId) {
    return (await env.DB.prepare(`SELECT rp.task_id, rp.required_count, t.title, t.period
FROM reward_prerequisites rp
JOIN tasks t ON t.id=rp.task_id
WHERE rp.reward_id=?
ORDER BY t.created_at DESC`).bind(rewardId).all()).results;
}

export async function completedTaskCount(env, childId, taskId, periodKeyValue = null) {
    const periodClause = periodKeyValue ? " AND period_key=?" : "";
    const params = periodKeyValue ? [childId, taskId, periodKeyValue] : [childId, taskId];
    const row = await env.DB.prepare(`SELECT COUNT(*) v FROM task_submissions WHERE child_id=? AND task_id=? AND status='approved'${periodClause}`)
        .bind(...params).first();
    await ensureArchiveFacts(env);
    const archived = await env.DB.prepare(`SELECT COUNT(*) v FROM activity_archive_facts f JOIN children c ON c.id=f.child_id AND c.parent_id=f.parent_id
WHERE f.child_id=? AND f.event_type='task' AND json_extract(f.data_json,'$.task_id')=?${periodKeyValue ? " AND json_extract(f.data_json,'$.period_key')=?" : ""}`).bind(...params).first();
    return Number(row?.v || 0) + Number(archived?.v || 0);
}

export async function missingRewardTasks(env, ids, child, offset, at = nowIso()) {
    const missing = new Map();
    if (!ids.length) return missing;
    await ensureArchiveFacts(env);
    const periods = ["daily", "weekly", "monthly"].map((period) => prerequisitePeriodKey(period, at, offset));
    const rows = (await env.DB.prepare(`WITH required AS (
        SELECT rp.reward_id, t.id task_id, rp.required_count,
          CASE WHEN ta.child_id IS NOT NULL AND t.deleted_at IS NULL AND t.is_active=1 THEN t.title ELSE '前置任务' END title,
          CASE t.period WHEN 'daily' THEN ? WHEN 'weekly' THEN ? WHEN 'monthly' THEN ? END pkey
        FROM reward_prerequisites rp JOIN tasks t ON t.id=rp.task_id AND t.parent_id=?
        LEFT JOIN task_assignees ta ON ta.task_id=t.id AND ta.child_id=?
        WHERE rp.reward_id IN (SELECT value FROM json_each(?))
    ), facts AS (
        SELECT task_id, period_key FROM task_submissions WHERE parent_id=? AND child_id=? AND status='approved'
        UNION ALL SELECT json_extract(data_json,'$.task_id'), json_extract(data_json,'$.period_key')
        FROM activity_archive_facts WHERE parent_id=? AND child_id=? AND event_type='task'
    )
    SELECT r.reward_id,r.task_id,r.title,r.required_count,COUNT(f.task_id) completed FROM required r
    LEFT JOIN facts f ON f.task_id=r.task_id AND (r.pkey IS NULL OR f.period_key=r.pkey)
    GROUP BY r.reward_id,r.task_id HAVING COUNT(f.task_id)<r.required_count`)
        .bind(...periods, child.parent_id, child.id, JSON.stringify(ids), child.parent_id, child.id, child.parent_id, child.id).all()).results;
    for (const { reward_id, ...item } of rows) {
        if (!missing.has(reward_id)) missing.set(reward_id, []);
        missing.get(reward_id).push(item);
    }
    return missing;
}

export async function rewardLockedByAchievement(env, rewardId, childId) {
    const rows = (await env.DB.prepare(`SELECT a.id, ca.unlocked_at
FROM achievements a
LEFT JOIN child_achievements ca ON ca.achievement_id=a.id AND ca.child_id=?
WHERE a.unlock_reward_id=? AND a.is_active=1 AND a.deleted_at IS NULL`)
        .bind(childId, rewardId).all()).results;
    return rows.length > 0 && rows.every((row) => !row.unlocked_at);
}

export async function lockedRewardIdsByAchievement(env, rewardIds, childId) {
    if (!rewardIds.length) return new Set();
    const placeholders = rewardIds.map(() => "?").join(",");
    const rows = (await env.DB.prepare(`SELECT a.unlock_reward_id
FROM achievements a
LEFT JOIN child_achievements ca ON ca.achievement_id=a.id AND ca.child_id=?
WHERE a.unlock_reward_id IN (${placeholders}) AND a.is_active=1 AND a.deleted_at IS NULL
GROUP BY a.unlock_reward_id
HAVING COUNT(*) > 0 AND SUM(CASE WHEN ca.unlocked_at IS NOT NULL THEN 1 ELSE 0 END)=0`)
        .bind(childId, ...rewardIds).all()).results;
    return new Set(rows.map((row) => row.unlock_reward_id));
}

export async function replaceRewardAchievementRequirement(env, parentId, rewardId, achievementId) {
    const requiredAchievementId = String(achievementId || "").trim();
    let achievement = null;
    if (requiredAchievementId) {
        achievement = await env.DB.prepare("SELECT id FROM achievements WHERE id=? AND parent_id=? AND deleted_at IS NULL")
            .bind(requiredAchievementId, parentId).first();
        if (!achievement) return false;
    }
    const now = nowIso();
    await env.DB.prepare("UPDATE achievements SET unlock_reward_id=NULL, updated_at=? WHERE parent_id=? AND unlock_reward_id=? AND deleted_at IS NULL")
        .bind(now, parentId, rewardId).run();
    if (achievement) {
        await env.DB.prepare("UPDATE achievements SET unlock_reward_id=?, updated_at=? WHERE id=? AND parent_id=? AND deleted_at IS NULL")
            .bind(rewardId, now, achievement.id, parentId).run();
    }
    return true;
}

export async function deleteAchievementWithExclusiveReward(env, parentId, achievementId) {
    const achievement = await env.DB.prepare("SELECT id, unlock_reward_id FROM achievements WHERE id=? AND parent_id=? AND deleted_at IS NULL")
        .bind(achievementId, parentId).first();
    if (!achievement) return null;
    const now = nowIso();
    await env.DB.prepare("UPDATE achievements SET deleted_at=?, is_active=0, updated_at=? WHERE id=?").bind(now, now, achievement.id).run();
    await env.DB.prepare("DELETE FROM child_achievements WHERE achievement_id=?").bind(achievement.id).run();
    const disabledUnlockRewardIds = [];
    if (achievement.unlock_reward_id) {
        await env.DB.prepare("UPDATE rewards SET is_active=0, updated_at=? WHERE id=? AND parent_id=? AND deleted_at IS NULL")
            .bind(now, achievement.unlock_reward_id, parentId).run();
        disabledUnlockRewardIds.push(achievement.unlock_reward_id);
    }
    return { deletedUnlockReward: false, disabledUnlockRewardIds };
}

export const ACHIEVEMENT_RULE_TYPES = new Set([
    "tasks_completed",
    "total_earned",
    "balance",
    "streak_days",
    "redemptions",
    "specific_task_completed",
    "same_task_streak",
    "category_tasks",
    "category_streak",
    "praise_count",
    "praise_streak",
    "no_criticism_days",
    "no_criticism_window"
]);
export const ACHIEVEMENT_WINDOW_TYPES = new Set(["all_time", "current_week", "current_month", "custom"]);

export function normalizeAchievementInput(input = {}) {
    const requestedRule = input.ruleType || input.rule_type || input.metric || "tasks_completed";
    const ruleType = ACHIEVEMENT_RULE_TYPES.has(requestedRule) ? requestedRule : "tasks_completed";
    const requestedWindow = input.windowType || input.window_type || "all_time";
    const windowType = ACHIEVEMENT_WINDOW_TYPES.has(requestedWindow) ? requestedWindow : "all_time";
    const threshold = ruleType === "no_criticism_window" ? 1 : Math.max(0, Number(input.threshold || 1));
    const windowStart = windowType === "custom" ? String(input.windowStart || input.window_start || "").slice(0, 10) || null : null;
    const windowEnd = windowType === "custom" ? String(input.windowEnd || input.window_end || "").slice(0, 10) || null : null;
    const targetTaskId = ruleType === "same_task_streak" || ruleType === "specific_task_completed" ? String(input.targetTaskId || input.target_task_id || "") || null : null;
    const targetCategoryId = ruleType === "category_tasks" || ruleType === "category_streak" ? String(input.targetCategoryId || input.target_category_id || "") || null : null;
    const metric = ["same_task_streak", "specific_task_completed", "category_tasks", "category_streak"].includes(ruleType) ? "tasks_completed"
        : ["praise_count", "praise_streak", "no_criticism_days", "no_criticism_window"].includes(ruleType) ? "total_earned"
            : ruleType;
    return { ruleType, metric, threshold, windowType, windowStart, windowEnd, targetTaskId, targetCategoryId };
}

export function countRowsInWindow(rows, dateKey, achievement, offset, now) {
    const windowType = achievement.window_type || "all_time";
    return rows.filter((row) => inAchievementWindow(row[dateKey], windowType, now, offset, achievement.window_start, achievement.window_end)).length;
}

export async function balance(env, childId) {
    const row = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) balance FROM point_ledger WHERE child_id=?").bind(childId).first();
    return Number(row?.balance || 0);
}

export async function balancesForChildren(env, childIds) {
    if (!childIds.length) return new Map();
    const placeholders = childIds.map(() => "?").join(",");
    const rows = (await env.DB.prepare(`SELECT child_id, COALESCE(SUM(amount), 0) balance FROM point_ledger WHERE child_id IN (${placeholders}) GROUP BY child_id`)
        .bind(...childIds).all()).results;
    return new Map(rows.map((row) => [row.child_id, Number(row.balance || 0)]));
}

export async function recalcAchievements(env, parentId, childId, at = nowIso()) {
    const achievements = await env.DB.prepare("SELECT * FROM achievements WHERE parent_id=? AND is_active=1 AND deleted_at IS NULL").bind(parentId).all();
    const offset = await timezoneOffsetMinutes(env);
    const now = at;
    const current = await balance(env, childId);
    const approvedTasks = (await env.DB.prepare(`SELECT s.task_id, s.submitted_at, t.category_id
FROM task_submissions s
JOIN tasks t ON t.id=s.task_id
WHERE s.child_id=? AND s.status='approved'`).bind(childId).all()).results;
    approvedTasks.push(...await archivedFacts(env, parentId, childId, "task"));
    const positiveLedger = (await env.DB.prepare("SELECT amount, created_at FROM point_ledger WHERE child_id=? AND parent_id=? AND amount > 0 AND source_type IN ('task','task_set','praise') AND revoked_at IS NULL").bind(childId, parentId).all()).results;
    positiveLedger.push(...await archivedFacts(env, parentId, childId, "earned"));
    const feedbackLedger = (await env.DB.prepare("SELECT source_type, created_at FROM point_ledger WHERE child_id=? AND source_type IN ('praise', 'criticism') AND revoked_at IS NULL").bind(childId).all()).results;
    const redemptions = (await env.DB.prepare("SELECT requested_at FROM reward_redemptions WHERE child_id=? AND status IN ('pending','redeemed')").bind(childId).all()).results;
    const unknownDays = [];
    const missingMonths = (await env.DB.prepare("SELECT month_key FROM activity_archives WHERE parent_id=? AND child_id=? AND history_complete=0").bind(parentId, childId).all()).results;
    for (const { month_key } of missingMonths) {
        const [year, month] = month_key.split("-").map(Number);
        const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
        for (let day = 1; day <= count; day++) unknownDays.push(new Date(Date.UTC(year, month - 1, day, 12) - offset * 60000).toISOString());
    }
    const absenceEvents = [...feedbackLedger.filter((row) => row.source_type === "criticism").map((row) => row.created_at), ...unknownDays];
    const notifications = [];
    await env.DB.transaction(async () => {
        for (const achievement of achievements.results) {
            const normalized = {
                ...achievement,
                rule_type: achievement.rule_type || achievement.metric || "tasks_completed",
                window_type: achievement.window_type || "all_time"
            };
            let value = 0;
            if (normalized.rule_type === "balance") value = current;
            else if (normalized.rule_type === "streak_days") value = consecutiveDayStreak(approvedTasks.map((row) => row.submitted_at), offset);
            else if (normalized.rule_type === "same_task_streak") {
                const taskIds = normalized.target_task_id ? [normalized.target_task_id] : [...new Set(approvedTasks.map((row) => row.task_id))];
                value = Math.max(0, ...taskIds.map((taskId) => consecutiveSameTaskStreak(approvedTasks.filter((row) => row.task_id === taskId).map((row) => row.submitted_at), offset)));
            } else if (normalized.rule_type === "specific_task_completed") {
                const rows = normalized.target_task_id ? approvedTasks.filter((row) => row.task_id === normalized.target_task_id) : approvedTasks;
                value = countRowsInWindow(rows, "submitted_at", normalized, offset, now);
            } else if (normalized.rule_type === "category_tasks") {
                const rows = approvedTasks.filter((row) => !normalized.target_category_id || row.category_id === normalized.target_category_id);
                value = countRowsInWindow(rows, "submitted_at", normalized, offset, now);
            } else if (normalized.rule_type === "category_streak") {
                const rows = approvedTasks.filter((row) => !normalized.target_category_id || row.category_id === normalized.target_category_id);
                value = consecutiveDayStreak(rows.map((row) => row.submitted_at), offset);
            } else if (normalized.rule_type === "praise_count") {
                value = countRowsInWindow(feedbackLedger.filter((row) => row.source_type === "praise"), "created_at", normalized, offset, now);
            } else if (normalized.rule_type === "praise_streak") {
                value = consecutiveDayStreak(feedbackLedger.filter((row) => row.source_type === "praise").map((row) => row.created_at), offset);
            } else if (normalized.rule_type === "no_criticism_days") {
                value = daysWithoutEvents(absenceEvents, now, offset, Math.max(1, Number(normalized.threshold)));
            } else if (normalized.rule_type === "no_criticism_window") {
                const count = countRowsInWindow(absenceEvents.map((created_at) => ({ created_at })), "created_at", normalized, offset, now);
                value = count === 0 ? 1 : 0;
            } else if (normalized.rule_type === "total_earned") {
                value = positiveLedger
                    .filter((row) => inAchievementWindow(row.created_at, normalized.window_type, now, offset, normalized.window_start, normalized.window_end))
                    .reduce((sum, row) => sum + Number(row.amount || 0), 0);
            } else if (normalized.rule_type === "redemptions") {
                value = countRowsInWindow(redemptions, "requested_at", normalized, offset, now);
            } else {
                value = countRowsInWindow(approvedTasks, "submitted_at", normalized, offset, now);
            }
            if (value >= Number(normalized.threshold)) {
                const already = await env.DB.prepare("SELECT 1 FROM child_achievements WHERE child_id=? AND achievement_id=?")
                    .bind(childId, achievement.id).first();
                if (!already) {
                    const displayed = await env.DB.prepare("SELECT COUNT(*) count FROM child_achievements WHERE child_id=? AND hidden_from_child_at IS NULL")
                        .bind(childId).first();
                    await env.DB.prepare("INSERT INTO child_achievements (child_id, achievement_id, unlocked_at, hidden_from_child_at) VALUES (?, ?, ?, ?)")
                        .bind(childId, achievement.id, now, Number(displayed?.count || 0) >= 3 ? now : null).run();
                    if (achievement.unlock_reward_id) {
                        notifications.push({
                            recipientType: "child",
                            recipientId: childId,
                            actorType: "system",
                            actorId: null,
                            title: "奖励资格已解锁",
                            body: "你解锁了新的奖励兑换资格。",
                            eventType: "achievement_reward",
                            relatedType: "reward",
                            relatedId: achievement.unlock_reward_id
                        });
                    }
                }
            }
        }
    });
    for (const notification of notifications) await notify(env, notification);
}

export async function listWithAssignees(env, kind, parentId) {
    const rows = await env.DB.prepare(`SELECT * FROM ${kind} WHERE parent_id=? AND deleted_at IS NULL ORDER BY created_at DESC`).bind(parentId).all();
    const table = kind === "tasks" ? "task_assignees" : "reward_assignees";
    const key = kind === "tasks" ? "task_id" : "reward_id";
    const ids = rows.results.map((row) => row.id);
    if (!ids.length) return [];
    const placeholders = ids.map(() => "?").join(",");
    const [assignmentRows, prerequisiteRows, achievementRows, taskSetRows] = await Promise.all([
        env.DB.prepare(`SELECT ${key} item_id, child_id FROM ${table} WHERE ${key} IN (${placeholders})`).bind(...ids).all(),
        kind === "rewards"
            ? env.DB.prepare(`SELECT rp.reward_id, rp.task_id, rp.required_count, t.title, t.period
FROM reward_prerequisites rp JOIN tasks t ON t.id=rp.task_id
WHERE rp.reward_id IN (${placeholders}) ORDER BY t.created_at DESC`).bind(...ids).all()
            : { results: [] },
        kind === "rewards"
            ? env.DB.prepare(`SELECT id, title, unlock_reward_id FROM achievements
WHERE parent_id=? AND unlock_reward_id IN (${placeholders}) AND deleted_at IS NULL
ORDER BY updated_at DESC, created_at DESC`).bind(parentId, ...ids).all()
            : { results: [] },
        kind === "tasks"
            ? env.DB.prepare(`SELECT m.task_id, ts.id task_set_id, ts.title task_set_title, ts.is_active task_set_active
FROM task_set_members m JOIN task_sets ts ON ts.id=m.task_set_id
WHERE m.task_id IN (${placeholders}) AND ts.deleted_at IS NULL`).bind(...ids).all()
            : { results: [] }
    ]);
    const assignees = new Map();
    for (const row of assignmentRows.results) {
        const current = assignees.get(row.item_id) || [];
        current.push(row.child_id);
        assignees.set(row.item_id, current);
    }
    const prerequisites = new Map();
    for (const row of prerequisiteRows.results) {
        const current = prerequisites.get(row.reward_id) || [];
        current.push({ task_id: row.task_id, required_count: row.required_count, title: row.title, period: row.period });
        prerequisites.set(row.reward_id, current);
    }
    const requiredAchievements = new Map();
    for (const row of achievementRows.results) {
        if (!requiredAchievements.has(row.unlock_reward_id)) requiredAchievements.set(row.unlock_reward_id, row);
    }
    const taskSets = new Map(taskSetRows.results.map((row) => [row.task_id, row]));
    return rows.results.map((row) => {
        let completionStandards = [];
        try { completionStandards = normalizeCompletionStandards(JSON.parse(row.completion_standards_json || "[]")); }
        catch { completionStandards = []; }
        const requiredAchievement = requiredAchievements.get(row.id);
        return {
            ...row,
            enabledWeekdays: normalizeWeekdays(row.enabled_weekdays),
            redeemWeekdays: normalizeWeekdays(row.redeem_weekdays),
            completionStandards: kind === "tasks" ? completionStandards : [],
            submissionDeadline: kind === "tasks" ? normalizeTaskSubmissionDeadline(row.period, row.submission_deadline_json) : null,
            prerequisites: kind === "rewards" ? (prerequisites.get(row.id) || []) : [],
            requiredAchievementId: requiredAchievement?.id || "",
            requiredAchievementTitle: requiredAchievement?.title || "",
            assignees: assignees.get(row.id) || [],
            taskSetId: taskSets.get(row.id)?.task_set_id || "",
            taskSetTitle: taskSets.get(row.id)?.task_set_title || "",
            taskSetActive: Number(taskSets.get(row.id)?.task_set_active || 0)
        };
    });
}

export async function listConfig(env, parentId) {
    await Promise.all([ensureFeedbackSchema(env), ensureRequiredTaskSchema(env), ensureTaskSetSchema(env)]);
    const [categories, tasks, taskSets, rewards, achievements, feedbackTemplates] = await Promise.all([
        env.DB.prepare("SELECT * FROM task_categories WHERE is_active=1 AND ((is_system=1 AND id NOT IN (SELECT source_system_id FROM task_categories WHERE owner_id=? AND source_system_id IS NOT NULL)) OR owner_id=?) ORDER BY is_system DESC, created_at DESC").bind(parentId, parentId).all(),
        listWithAssignees(env, "tasks", parentId),
        listTaskSets(env, parentId),
        listWithAssignees(env, "rewards", parentId),
        env.DB.prepare("SELECT * FROM achievements WHERE parent_id=? AND deleted_at IS NULL ORDER BY created_at DESC").bind(parentId).all(),
        env.DB.prepare("SELECT * FROM feedback_templates WHERE parent_id=? AND deleted_at IS NULL ORDER BY kind, created_at DESC").bind(parentId).all()
    ]);
    return {
        categories: categories.results,
        tasks,
        taskSets,
        rewards,
        achievements: achievements.results,
        feedbackTemplates: feedbackTemplates.results
    };
}

export function normalizeFeedbackConfig(input) {
    const kind = input.kind || "praise";
    const title = String(input.title || "").trim();
    const points = Number(input.points ?? 0);
    const error = validateEnum(kind, ["praise", "criticism"], "条款类型")
        || validateInput(title, INPUT_RULES.title, "标题")
        || (!title ? "请填写标题" : null)
        || validateInput(points, INPUT_RULES.points, "积分")
        || (points < 0 ? "积分不能小于 0" : null);
    if (error) throw fail("BAD_REQUEST", error, 400);
    return { kind, title, points };
}

export function normalizeRewardConfig(input) {
    const title = String(input.title || "").trim();
    const costPoints = Number(input.costPoints ?? input.cost_points ?? 0);
    const stock = input.stock ?? null;
    const limitPeriod = input.limitPeriod || input.limit_period || "daily";
    const limitCount = limitPeriod === "once" ? 1 : (input.limitCount ?? input.limit_count ?? 1);
    const error = validateInput(title, INPUT_RULES.title, "标题")
        || (!title ? "请填写标题" : null)
        || validateInput(costPoints, INPUT_RULES.costPoints, "积分")
        || validateEnum(limitPeriod, ["none", "daily", "weekly", "monthly", "once"], "限制周期")
        || (stock !== null ? validateInput(stock, INPUT_RULES.stock, "库存") : null);
    if (error) throw fail("BAD_REQUEST", error, 400);
    if (limitPeriod !== "none" && (!Number.isInteger(Number(limitCount)) || Number(limitCount) < 1)) {
        throw fail("BAD_REQUEST", "奖励周期次数必须为正整数", 400);
    }
    return { title, costPoints, stock, limitPeriod, limitCount: limitPeriod === "none" ? null : Number(limitCount) };
}

export function normalizeTaskConfig(input) {
    const period = input.period || "daily";
    const limitCount = Number(input.limitCount ?? input.limit_count ?? 1);
    const isRequired = period !== "once" && Number(input.isRequired ?? input.is_required ?? 0) === 1 ? 1 : 0;
    const requiredCount = isRequired ? Number(input.requiredCount ?? input.required_count ?? 1) : 0;
    const requiredPenaltyPoints = isRequired ? Number(input.requiredPenaltyPoints ?? input.required_penalty_points ?? 0) : 0;
    const points = Number(input.points ?? 0);
    const title = String(input.title || "").trim();
    const error = validateEnum(period, ["daily", "weekly", "monthly", "once"], "周期")
        || validateInput(title, INPUT_RULES.title, "标题")
        || (!title ? "请填写标题" : null)
        || (!Number.isInteger(limitCount) || limitCount < 1 || limitCount > 9999 ? "周期最多次数必须为 1–9999 的整数" : null)
        || (isRequired && (!Number.isInteger(requiredCount) || requiredCount < 1 || requiredCount > limitCount) ? "必做次数必须为正整数，且不能超过周期最多次数" : null)
        || (!Number.isInteger(requiredPenaltyPoints) || requiredPenaltyPoints < 0 || requiredPenaltyPoints > 999999 ? "未达标扣分必须为 0–999999 的整数" : null)
        || (!Number.isFinite(points) || points < 0 || points > 999999 ? "任务积分必须在 0–999999 之间" : null);
    if (error) throw fail("BAD_REQUEST", error, 400);
    const rawDeadline = input.submissionDeadline ?? input.submission_deadline ?? input.submission_deadline_json;
    const submissionDeadline = normalizeTaskSubmissionDeadline(period, rawDeadline);
    if (rawDeadline && rawDeadline !== "null" && !submissionDeadline) throw fail("BAD_REQUEST", "提交截止时间格式无效", 400);
    const gradingMode = input.gradingMode ?? input.grading_mode ?? "fixed";
    if (!["fixed", "completion"].includes(gradingMode)) throw fail("BAD_REQUEST", "给分方式无效", 400);
    let rawStandards = input.completionStandards ?? input.completion_standards ?? input.completion_standards_json ?? [];
    if (typeof rawStandards === "string") {
        try { rawStandards = JSON.parse(rawStandards); } catch { throw fail("BAD_REQUEST", "完成程度标准格式无效", 400); }
    }
    if (gradingMode === "completion" && (!Array.isArray(rawStandards) || !rawStandards.length || rawStandards.some((item) => !String(item?.label || "").trim() || !Number.isFinite(Number(item.points)) || Number(item.points) < 0 || Number(item.points) > 999999))) {
        throw fail("BAD_REQUEST", "完成程度给分需要有效的文字标准和积分", 400);
    }
    const completionStandards = gradingMode === "completion" ? normalizeCompletionStandards(rawStandards) : [];
    if (gradingMode === "completion" && new Set(rawStandards.map((item) => String(item.label).trim())).size !== rawStandards.length) {
        throw fail("BAD_REQUEST", "完成程度标准名称不能重复", 400);
    }
    return { period, limitCount, isRequired, requiredCount, requiredPenaltyPoints, gradingMode, completionStandards, submissionDeadline };
}

export async function childUsageForPeriod(env, table, idColumn, itemId, childId, periodKeyValue, activeStatuses) {
    const placeholders = activeStatuses.map(() => "?").join(",");
    const row = await env.DB.prepare(`SELECT COUNT(*) v FROM ${table} WHERE ${idColumn}=? AND child_id=? AND period_key=? AND status IN (${placeholders})`)
        .bind(itemId, childId, periodKeyValue, ...activeStatuses).first();
    return Number(row?.v || 0);
}

export async function childUsageCountsForPeriods(env, table, idColumn, childId, itemPeriods, activeStatuses) {
    if (!itemPeriods.length) return new Map();
    const itemIds = [...new Set(itemPeriods.map((item) => item.itemId))];
    const periodKeys = [...new Set(itemPeriods.map((item) => item.periodKey))];
    const statusPlaceholders = activeStatuses.map(() => "?").join(",");
    const itemPlaceholders = itemIds.map(() => "?").join(",");
    const periodPlaceholders = periodKeys.map(() => "?").join(",");
    const rows = (await env.DB.prepare(`SELECT ${idColumn} item_id, period_key, COUNT(*) v FROM ${table} WHERE child_id=? AND status IN (${statusPlaceholders}) AND ${idColumn} IN (${itemPlaceholders}) AND period_key IN (${periodPlaceholders}) GROUP BY ${idColumn}, period_key`)
        .bind(childId, ...activeStatuses, ...itemIds, ...periodKeys).all()).results;
    return new Map(rows.map((row) => [`${row.item_id}:${row.period_key}`, Number(row.v || 0)]));
}

export async function childLatestTaskStatuses(env, childId, itemPeriods) {
    if (!itemPeriods.length) return { latest: new Map(), rejected: new Map() };
    const taskIds = [...new Set(itemPeriods.map((item) => item.itemId))];
    const periodKeys = [...new Set(itemPeriods.map((item) => item.periodKey))];
    const taskPlaceholders = taskIds.map(() => "?").join(",");
    const periodPlaceholders = periodKeys.map(() => "?").join(",");
    const latestRows = (await env.DB.prepare(`SELECT task_id, period_key, status, review_note FROM task_submissions WHERE child_id=? AND task_id IN (${taskPlaceholders}) AND period_key IN (${periodPlaceholders}) ORDER BY submitted_at DESC`)
        .bind(childId, ...taskIds, ...periodKeys).all()).results;
    const rejectedRows = (await env.DB.prepare(`SELECT task_id, period_key, status, review_note FROM task_submissions WHERE child_id=? AND status='rejected' AND task_id IN (${taskPlaceholders}) AND period_key IN (${periodPlaceholders}) ORDER BY reviewed_at DESC`)
        .bind(childId, ...taskIds, ...periodKeys).all()).results;
    const latest = new Map();
    const rejected = new Map();
    for (const row of latestRows) {
        const key = `${row.task_id}:${row.period_key}`;
        if (!latest.has(key)) latest.set(key, row);
    }
    for (const row of rejectedRows) {
        const key = `${row.task_id}:${row.period_key}`;
        if (row.status === "rejected" && !rejected.has(key)) rejected.set(key, row);
    }
    return { latest, rejected };
}

export async function notify(env, input) {
    await ensureOperatorAuditSchema(env);
    const createdAt = input.createdAt || nowIso();
    await env.DB.prepare("INSERT INTO notifications (id, recipient_type, recipient_id, actor_type, actor_id, actor_label_snapshot, title, body, event_type, related_type, related_id, requires_ack, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id(), input.recipientType, input.recipientId, input.actorType, input.actorId || null, input.actorLabel || input.actorLabelSnapshot || "", input.title, input.body || "", input.eventType, input.relatedType || null, input.relatedId || null, input.requiresAck ? 1 : 0, createdAt).run();
}

export function notificationRecipient(actor) {
    return actor.role === "child" ? { type: "child", id: actor.id } : { type: "user", id: actor.id };
}

export function eventTypeLabel(value) {
    const labels = {
        task_submitted: "任务",
        task_approved: "任务",
        task_rejected: "任务",
        reward_requested: "奖励",
        reward_redeemed: "奖励",
        reward_cancelled: "奖励",
        reward_refund: "奖励退还",
        achievement_reward: "成就奖励",
        praise: "表扬",
        criticism: "批评",
        task_required_penalty: "必做扣分",
        task_set_completed: "任务集奖励",
        task_set: "任务集奖励",
        help_requested: "孩子求助",
        help_received: "求助回应"
    };
    return labels[value] || "消息";
}

function sourceIds(rows, predicate, field) {
    return [...new Set(rows.filter(predicate).map((row) => row[field]).filter(Boolean))];
}

async function sourceMaps(env, input) {
    const maps = {
        tasksBySubmission: new Map(),
        rewardsByRedemption: new Map(),
        rewards: new Map(),
        feedbackTemplates: new Map(),
        tasks: new Map(),
        ledgers: new Map(),
        recallSources: new Map(),
        taskSetSettlements: new Map()
    };
    const load = async (ids, sql, target) => {
        if (!ids.length) return;
        const rows = (await env.DB.prepare(`${sql} IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
        for (const row of rows) target.set(row.id, row);
    };
    await Promise.all([
        load(input.taskSubmissionIds, "SELECT s.id, t.title, t.grading_mode, ts.title task_set_title FROM task_submissions s JOIN tasks t ON t.id=s.task_id LEFT JOIN task_sets ts ON ts.id=s.task_set_id WHERE s.id", maps.tasksBySubmission),
        load(input.rewardRedemptionIds, "SELECT rr.id, r.title FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id WHERE rr.id", maps.rewardsByRedemption),
        load(input.rewardIds, "SELECT id, title FROM rewards WHERE id", maps.rewards),
        load(input.templateIds, "SELECT id, title FROM feedback_templates WHERE id", maps.feedbackTemplates),
        load(input.taskIds, "SELECT id, title FROM tasks WHERE id", maps.tasks),
        load(input.ledgerIds, "SELECT pl.id, pl.source_type, pl.source_id, ft.title AS feedback_title, t.title AS task_title FROM point_ledger pl LEFT JOIN feedback_templates ft ON ft.id=pl.source_id LEFT JOIN tasks t ON t.id=pl.source_id WHERE pl.id", maps.ledgers),
        load(input.recallIds, "SELECT pl.id, pl.source_type, ft.title FROM point_ledger pl LEFT JOIN feedback_templates ft ON ft.id=pl.source_id WHERE pl.id", maps.recallSources),
        load(input.taskSetSettlementIds || [], "SELECT ss.id, ts.title FROM task_set_settlements ss JOIN task_sets ts ON ts.id=ss.task_set_id WHERE ss.id", maps.taskSetSettlements)
    ]);
    return maps;
}

export async function withNotificationSources(env, rows) {
    const maps = await sourceMaps(env, {
        taskSubmissionIds: sourceIds(rows, (item) => item.related_type === "task_submission", "related_id"),
        rewardRedemptionIds: sourceIds(rows, (item) => item.related_type === "reward_redemption", "related_id"),
        rewardIds: sourceIds(rows, (item) => item.related_type === "reward", "related_id"),
        templateIds: [],
        taskIds: [],
        ledgerIds: sourceIds(rows, (item) => item.related_type === "point_ledger", "related_id"),
        recallIds: [],
        taskSetSettlementIds: sourceIds(rows, (item) => item.related_type === "task_set_settlement", "related_id")
    });
    const ledgerRows = [...maps.ledgers.values()];
    const recallIds = sourceIds(ledgerRows, (row) => row.source_type === "feedback_recall", "source_id");
    if (recallIds.length) {
        const recalls = await sourceMaps(env, { taskSubmissionIds: [], rewardRedemptionIds: [], rewardIds: [], templateIds: [], taskIds: [], ledgerIds: [], recallIds, taskSetSettlementIds: [] });
        maps.recallSources = recalls.recallSources;
    }
    return rows.map((item) => {
        let source = null;
        if (item.related_type === "task_submission") {
            const row = maps.tasksBySubmission.get(item.related_id);
            if (row?.title) source = row.task_set_title ? { sourceTypeLabel: "任务集", sourceLabel: `任务集：${row.task_set_title} / 子任务：${row.title}` } : { sourceTypeLabel: "任务", sourceLabel: `任务：${row.title}` };
        } else if (item.related_type === "reward_redemption") {
            const row = maps.rewardsByRedemption.get(item.related_id);
            if (row?.title) source = { sourceTypeLabel: "奖励", sourceLabel: `奖励：${row.title}` };
        } else if (item.related_type === "reward") {
            const row = maps.rewards.get(item.related_id);
            if (row?.title) source = { sourceTypeLabel: "奖励", sourceLabel: `奖励：${row.title}` };
        } else if (item.related_type === "task_set_settlement") {
            const row = maps.taskSetSettlements.get(item.related_id);
            if (row?.title) source = { sourceTypeLabel: "任务集奖励", sourceLabel: `任务集：${row.title}` };
        } else if (item.related_type === "point_ledger") {
            const row = maps.ledgers.get(item.related_id);
            if (row?.feedback_title) {
                const label = row.source_type === "criticism" ? "批评" : "表扬";
                source = { sourceTypeLabel: label, sourceLabel: `${label}：${row.feedback_title}` };
            } else if (row?.source_type === "feedback_recall") {
                const original = maps.recallSources.get(row.source_id);
                if (original?.title) {
                    const label = original.source_type === "criticism" ? "批评" : "表扬";
                    source = { sourceTypeLabel: `${label}撤回`, sourceLabel: `${label}：${original.title}` };
                } else if (original?.source_type) {
                    const label = eventTypeLabel(original.source_type);
                    source = { sourceTypeLabel: `${label}撤回`, sourceLabel: label };
                }
            } else if (row?.source_type === "task_required_penalty") {
                source = row.task_title ? { sourceTypeLabel: "必做扣分", sourceLabel: `任务：${row.task_title}` } : { sourceTypeLabel: "必做扣分", sourceLabel: "必做扣分" };
            } else if (row?.source_type) {
                const label = eventTypeLabel(row.source_type);
                source = { sourceTypeLabel: label, sourceLabel: label };
            }
        }
        const fallback = eventTypeLabel(item.event_type);
        const taskSubmission = item.related_type === "task_submission" ? maps.tasksBySubmission.get(item.related_id) : null;
        return { ...item, actorLabel: item.actor_label_snapshot || "", requiresCompletionSelection: taskSubmission?.grading_mode === "completion", ...(source || { sourceTypeLabel: fallback, sourceLabel: fallback }) };
    });
}

export async function withLedgerSources(env, rows, offset) {
    const maps = await sourceMaps(env, {
        taskSubmissionIds: sourceIds(rows, (row) => row.source_type === "task", "source_id"),
        rewardRedemptionIds: sourceIds(rows, (row) => ["reward", "reward_cancel", "reward_refund"].includes(row.source_type), "source_id"),
        rewardIds: [],
        templateIds: sourceIds(rows, (row) => row.source_type === "praise" || row.source_type === "criticism", "source_id"),
        taskIds: sourceIds(rows, (row) => row.source_type === "task_required_penalty", "source_id"),
        ledgerIds: [],
        recallIds: sourceIds(rows, (row) => row.source_type === "feedback_recall", "source_id"),
        taskSetSettlementIds: sourceIds(rows, (row) => row.source_type === "task_set", "source_id")
    });
    return rows.map((row) => {
        let source = null;
        if (row.source_type === "task") {
            const found = maps.tasksBySubmission.get(row.source_id);
            if (found?.title) source = { sourceTypeLabel: "任务", sourceLabel: `任务：${found.title}` };
        } else if (["reward", "reward_cancel", "reward_refund"].includes(row.source_type)) {
            const found = maps.rewardsByRedemption.get(row.source_id);
            if (found?.title) source = { sourceTypeLabel: row.source_type === "reward" ? "奖励兑换" : "奖励退还", sourceLabel: `奖励：${found.title}` };
        } else if (row.source_type === "praise" || row.source_type === "criticism") {
            const label = row.source_type === "praise" ? "表扬" : "批评";
            const found = maps.feedbackTemplates.get(row.source_id);
            source = found?.title ? { sourceTypeLabel: label, sourceLabel: `${label}：${found.title}` } : { sourceTypeLabel: label, sourceLabel: label };
        } else if (row.source_type === "task_required_penalty") {
            const label = Number(row.amount) > 0 ? "必做扣分退回" : "必做扣分";
            const found = maps.tasks.get(row.source_id);
            source = found?.title ? { sourceTypeLabel: label, sourceLabel: `任务：${found.title}` } : { sourceTypeLabel: label, sourceLabel: label };
        } else if (row.source_type === "task_set") {
            const found = maps.taskSetSettlements.get(row.source_id);
            source = found?.title ? { sourceTypeLabel: "任务集奖励", sourceLabel: `任务集：${found.title}` } : { sourceTypeLabel: "任务集奖励", sourceLabel: "任务集奖励" };
        } else if (row.source_type === "feedback_recall") {
            const original = maps.recallSources.get(row.source_id);
            if (original?.title) {
                const label = original.source_type === "criticism" ? "批评" : "表扬";
                source = { sourceTypeLabel: `${label}撤回`, sourceLabel: `${label}撤回：${original.title}` };
            } else if (original?.source_type) {
                const label = eventTypeLabel(original.source_type);
                source = { sourceTypeLabel: `${label}撤回`, sourceLabel: `${label}撤回` };
            }
        }
        const fallback = eventTypeLabel(row.source_type);
        return {
            ...row,
            actorLabel: row.actor_label_snapshot || "",
            localCreatedAt: localTimeText(row.created_at, offset),
            ...(source || { sourceTypeLabel: fallback, sourceLabel: fallback })
        };
    });
}

export function sessionCookie(value, env, request, maxAgeDays = SESSION_DAYS) {
    const rawForwarded = String(request?.headers?.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
    let proto = (rawForwarded === "https" || rawForwarded === "http")
        ? rawForwarded
        : (request?.url ? new URL(request.url).protocol.replace(":", "") : "")
            || (env.APP_URL ? new URL(env.APP_URL).protocol.replace(":", "") : "http");
    const browserSource = request?.headers?.get("origin") || request?.headers?.get("referer") || "";
    if (proto === "https" && browserSource) {
        try {
            if (new URL(browserSource).protocol === "http:") proto = "http";
        } catch {}
    }
    const secure = proto === "https" ? "; Secure" : "";
    return `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeDays * 86400}${secure}`;
}

export function validateNonGetRequest(request, env) {
    if (request.method === "GET" || request.method === "HEAD") return;
    const origin = request.headers.get("origin");
    const referer = request.headers.get("referer");
    if (!origin && !referer) {
        if (env.ENVIRONMENT === "production") throw fail("FORBIDDEN", "请求缺少来源信息", 403);
        return;
    }
    const url = new URL(request.url);
    const allowed = new Set([url.origin]);
    const rawForwardedProto = String(request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
    if (rawForwardedProto === "https" || rawForwardedProto === "http") {
        allowed.add(`${rawForwardedProto}://${url.host}`);
    }
    if (env.APP_URL) {
        try { allowed.add(new URL(env.APP_URL).origin); } catch {}
    }
    let sourceOrigin;
    try {
        sourceOrigin = new URL(origin || referer || "").origin;
    } catch {
        throw fail("FORBIDDEN", "请求来源格式不正确", 403);
    }
    if (!allowed.has(sourceOrigin)) {
        throw fail("FORBIDDEN", "请求来源不允许", 403);
    }
}
