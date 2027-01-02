import { approvedGrowth, reopenGrowth } from "../growth.js";
import { isWeekdayAllowed, normalizeTaskSubmissionDeadline, periodKey, signedPoints } from "../../../src/lib/domain.js";
import { leaveRoute } from "../leave.js";
import { ensureTrial } from "../trial.js";
import { enqueueRefresh, ensureAiGenerationQueue, refreshPlan, retireTextJobs, textTargets } from "../ai/queue.js";
import {
    AiProviderError,
    enqueueCartoonReportJob,
    generateParentAiGreeting,
    generateReportCommentary,
    getParentAiServiceConfig,
    listModels,
    loadCartoonReportJob,
    previousCompletedReportRange,
    processCartoonReportJobs,
    publicCartoonJob
} from "../ai/index.js";
import { renderChildExportPrint, renderChildGrowthReport, renderChildSchedulePrint } from "../lib/reports.js";
import {
    INPUT_RULES,
    REPORT_CONTENT_SECTION_KEYS,
    actorAudit,
    awardTaskSetBonusIfReady,
    body,
    cookie,
    deleteAchievementWithExclusiveReward,
    encryptSecret,
    ensureParentDelegatesSchema,
    ensureRedemptionAmountSchema,
    ensureRequiredTaskSchema,
    ensureRewardOnceSchema,
    ensureTaskSetSchema,
    fail,
    getParentReportContentSettings,
    hashPassword,
    hashSessionToken,
    id,
    listTaskSets,
    listWithAssignees,
    localTimeText,
    normalizeAchievementInput,
    normalizeCompletionStandards,
    normalizeFeedbackConfig,
    normalizeRewardConfig,
    normalizeTaskConfig,
    notify,
    nowIso,
    ok,
    recalcAchievements,
    redemptionChargedPoints,
    replaceAssignees,
    replaceRewardAchievementRequirement,
    replaceRewardPrerequisites,
    requireRole,
    reverseRequiredPenalty,
    saveParentReportContentSettings,
    settingNumber,
    taskSetEligibleChildIds,
    taskSetWindowInput,
    timezoneOffsetMinutes,
    usernameExists,
    validateCategoryOwnership,
    validateChildIds,
    validateEnum,
    validateHttpsUrl,
    validateInput,
    validatePasswordStrength,
    validateTaskIds,
    verifyPassword,
    weekdayJson
} from "../utils.js";

function completionStandards(row) {
    try {
        return normalizeCompletionStandards(JSON.parse(row.completion_standards_json || "[]"));
    } catch {
        return [];
    }
}

async function createOneTask(env, a, input) {
    const title = String(input.title || "").trim();
    const err = validateInput(title, INPUT_RULES.title, "标题")
        || validateInput(input.points, INPUT_RULES.points, "积分")
        || validateInput(input.limitCount, INPUT_RULES.limitCount, "次数限制")
        || validateEnum(input.period || "daily", ["daily", "weekly", "monthly", "once"], "周期")
        || validateEnum(input.iconType || "emoji", ["emoji"], "图标类型");
    if (err) return fail("BAD_REQUEST", err, 400);
    await validateCategoryOwnership(env, a.id, input.categoryId);
    await ensureRequiredTaskSchema(env);
    const taskId = id();
    const { period, limitCount, isRequired, requiredCount, requiredPenaltyPoints, gradingMode, completionStandards: standards, submissionDeadline } = normalizeTaskConfig(input);
    await validateChildIds(env, a.id, input.childIds || []);
    await env.DB.prepare(`INSERT INTO tasks
(id, parent_id, category_id, title, description, period, point_type, points, icon_type, icon_value, limit_count, enabled_weekdays, is_active, is_required, required_count, required_penalty_points, required_remedy_enabled, required_remedy_condition, required_remedy_points, required_remedy_deadline_hours, grading_mode, completion_standards_json, submission_deadline_json)
VALUES (?, ?, ?, ?, ?, ?, 'earn', ?, 'emoji', ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 24, ?, ?, ?)`)
        .bind(taskId, a.id, input.categoryId, title, input.description || "", period, Number(input.points || 0), input.iconValue || "✅", limitCount, weekdayJson(input.enabledWeekdays || input.enabled_weekdays), input.isActive === false ? 0 : 1, isRequired, requiredCount, requiredPenaltyPoints, gradingMode, JSON.stringify(standards), JSON.stringify(submissionDeadline))
        .run();
    await replaceAssignees(env, a.id, "task_assignees", "task_id", taskId, input.childIds || []);
    return ok(true);
}

export async function handleParentRoutes(path, method, request, env, actor, url, ctx) {
    const run = async () => {
        try {
            return await handleParentRoutesInner(path, method, request, env, actor, url, ctx);
        } catch (error) {
            if (error instanceof AiProviderError) {
                return fail(error.code || "AI_PROVIDER_ERROR", error.message || "AI 服务暂时不可用", error.status === 504 ? 504 : 502);
            }
            throw error;
        }
    };
    if (!["GET", "HEAD"].includes(method) && (["/parent/starter", "/parent/ai-service", "/parent/ai-service/refresh"].includes(path) || /^\/(tasks|task-categories|task-sets|task-submissions|rewards|reward-redemptions|achievements|feedback-templates)(\/|$)|^\/children\/[^/]+\/feedback-events/.test(path))) {
        try {
            return await env.DB.transaction(async () => {
                const result = await run();
                if (result instanceof Response && !result.ok) throw result;
                return result;
            });
        } catch (error) {
            if (error instanceof Response) return error;
            throw error;
        }
    }
    return run();
}

async function handleParentRoutesInner(path, method, request, env, actor, url, ctx) {
    if (path === "/tasks/leave" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureTaskSetSchema(env);
        return leaveRoute(env, a.id, await body(request));
    }
    const help = path.match(/^\/tasks\/help\/([^/]+)$/);
    if (help && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureTrial(env);
        const row = await env.DB.prepare(`SELECT h.child_id, h.acknowledged_at, t.title FROM task_help h
            JOIN tasks t ON t.id=h.task_id AND t.parent_id=h.parent_id
            JOIN children c ON c.id=h.child_id AND c.parent_id=h.parent_id AND c.deleted_at IS NULL
            WHERE h.parent_id=? AND h.id=?`).bind(a.id, help[1]).first();
        if (!row) return fail("NOT_FOUND", "求助已失效", 404);
        if (row.acknowledged_at) return ok(true);
        await env.DB.prepare("UPDATE task_help SET acknowledged_at=? WHERE parent_id=? AND id=?").bind(nowIso(), a.id, help[1]).run();
        await env.DB.prepare("UPDATE notifications SET read_at=? WHERE recipient_type='user' AND recipient_id=? AND related_type='task_help' AND related_id=? AND read_at IS NULL")
            .bind(nowIso(), a.id, help[1]).run();
        const audit = actorAudit(a);
        await notify(env, {
            recipientType: "child",
            recipientId: row.child_id,
            actorType: "user",
            actorId: audit.id,
            actorLabel: audit.label,
            title: "家长已收到",
            body: `已收到「${row.title}」的求助`,
            eventType: "help_received"
        });
        return ok(true);
    }
    if (path === "/parent/report-settings" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return ok(await getParentReportContentSettings(env, a.id));
    }
    if (path === "/parent/report-settings" && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        if (!input || typeof input !== "object" || Array.isArray(input)) {
            return fail("BAD_REQUEST", "报表内容设置格式无效");
        }
        const current = await getParentReportContentSettings(env, a.id);
        for (const [type, sections] of Object.entries(input)) {
            if (!Object.prototype.hasOwnProperty.call(REPORT_CONTENT_SECTION_KEYS, type)) {
                return fail("BAD_REQUEST", "报表类型无效");
            }
            if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
                return fail("BAD_REQUEST", "报表章节格式无效");
            }
            for (const [section, enabled] of Object.entries(sections)) {
                if (!REPORT_CONTENT_SECTION_KEYS[type].includes(section)) return fail("BAD_REQUEST", "报表章节无效");
                if (typeof enabled !== "boolean") return fail("BAD_REQUEST", "报表章节开关必须为布尔值");
                current[type][section] = enabled;
            }
        }
        return ok(await saveParentReportContentSettings(env, a.id, current));
    }
    if (path === "/parent/profile" && method === "PATCH") {
        const a = requireRole(actor, ["parent"]);
        const input = await body(request);
        const parent = await env.DB.prepare("SELECT * FROM users WHERE id=? AND role='parent' AND status='active' AND deleted_at IS NULL").bind(a.id).first();
        if (!parent) return fail("NOT_FOUND", "家长账号不存在", 404);
        const operatorLabel = input.operatorLabel !== undefined ? String(input.operatorLabel || "").trim().slice(0, 50) : parent.operator_label || "";
        const newPassword = String(input.newPassword || "");
        if (newPassword) {
            const currentPassword = String(input.currentPassword || "");
            if (!currentPassword) return fail("BAD_REQUEST", "请输入当前密码");
            if (!(await verifyPassword(currentPassword, parent.password_hash))) return fail("BAD_CREDENTIALS", "当前密码不正确", 401);
            const pwErr = validatePasswordStrength(newPassword, "新密码");
            if (pwErr) return fail("BAD_REQUEST", pwErr);
            const passwordHash = await hashPassword(newPassword);
            const currentToken = cookie(request, "session");
            const keepHash = currentToken ? hashSessionToken(currentToken) : "";
            await env.DB.transaction(async () => {
                await env.DB.prepare("UPDATE users SET password_hash=?, operator_label=?, updated_at=? WHERE id=? AND role='parent'")
                    .bind(passwordHash, operatorLabel, nowIso(), a.id).run();
                await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=? AND token NOT IN (?, ?)")
                    .bind(a.id, keepHash, currentToken || "").run();
            });
            return ok(true);
        }
        await env.DB.prepare("UPDATE users SET operator_label=?, updated_at=? WHERE id=? AND role='parent'")
            .bind(operatorLabel, nowIso(), a.id).run();
        return ok(true);
    }
    if (path === "/parent/delegates" && method === "GET") {
        const a = requireRole(actor, ["parent"]);
        await ensureParentDelegatesSchema(env);
        return ok((await env.DB.prepare("SELECT id, username, display_name, operator_label, status, created_at, updated_at FROM parent_delegates WHERE parent_id=? AND deleted_at IS NULL ORDER BY created_at DESC")
            .bind(a.id).all()).results);
    }
    if (path === "/parent/delegates" && method === "POST") {
        const a = requireRole(actor, ["parent"]);
        await ensureParentDelegatesSchema(env);
        const input = await body(request);
        const username = String(input.username || "").trim();
        const displayName = String(input.displayName || input.display_name || username).trim();
        const password = String(input.password || "");
        const operatorLabel = String(input.operatorLabel || input.operator_label || displayName).trim().slice(0, 50);
        const err = validateInput(username, INPUT_RULES.username, "账号")
            || validateInput(displayName, INPUT_RULES.displayName, "显示名")
            || validatePasswordStrength(password, "密码");
        if (err) return fail("BAD_REQUEST", err, 400);
        if (await usernameExists(env, username)) return fail("USERNAME_EXISTS", "账号已存在，请换一个用户名", 409);
        await env.DB.prepare("INSERT INTO parent_delegates (id, parent_id, username, password_hash, display_name, operator_label, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)")
            .bind(id(), a.id, username, await hashPassword(password), displayName || username, operatorLabel, nowIso(), nowIso()).run();
        return ok(true);
    }
    const delegatePatch = path.match(/^\/parent\/delegates\/([^/]+)$/);
    if (delegatePatch && method === "PATCH") {
        const a = requireRole(actor, ["parent"]);
        await ensureParentDelegatesSchema(env);
        const input = await body(request);
        const delegate = await env.DB.prepare("SELECT * FROM parent_delegates WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(delegatePatch[1], a.id).first();
        if (!delegate) return fail("NOT_FOUND", "协同管理账号不存在", 404);
        const updates = [];
        const params = [];
        if (input.displayName !== undefined || input.display_name !== undefined) {
            const displayName = String(input.displayName ?? input.display_name ?? "").trim();
            const err = validateInput(displayName, INPUT_RULES.displayName, "显示名");
            if (err) return fail("BAD_REQUEST", err, 400);
            updates.push("display_name=?");
            params.push(displayName || delegate.username);
        }
        if (input.operatorLabel !== undefined || input.operator_label !== undefined) {
            updates.push("operator_label=?");
            params.push(String(input.operatorLabel ?? input.operator_label ?? "").trim().slice(0, 50));
        }
        if (input.status !== undefined) {
            const statusErr = validateEnum(input.status, ["active", "disabled"], "状态");
            if (statusErr) return fail("BAD_REQUEST", statusErr, 400);
            updates.push("status=?");
            params.push(input.status);
        }
        if (input.password) {
            const pwErr = validatePasswordStrength(input.password, "密码");
            if (pwErr) return fail("BAD_REQUEST", pwErr, 400);
            updates.push("password_hash=?");
            params.push(await hashPassword(String(input.password)));
        }
        if (!updates.length) return ok(true);
        params.push(nowIso(), delegatePatch[1], a.id);
        await env.DB.transaction(async () => {
            await env.DB.prepare(`UPDATE parent_delegates SET ${updates.join(", ")}, updated_at=? WHERE id=? AND parent_id=?`).bind(...params).run();
            if (input.password || input.status === "disabled") {
                await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=?").bind(`delegate:${delegatePatch[1]}`).run();
            }
        });
        return ok(true);
    }
    if (delegatePatch && method === "DELETE") {
        const a = requireRole(actor, ["parent"]);
        await ensureParentDelegatesSchema(env);
        await env.DB.transaction(async () => {
            const now = nowIso();
            await env.DB.prepare("UPDATE parent_delegates SET status='disabled', deleted_at=?, updated_at=? WHERE id=? AND parent_id=? AND deleted_at IS NULL")
                .bind(now, now, delegatePatch[1], a.id).run();
            await env.DB.prepare("DELETE FROM sessions WHERE actor_type='user' AND actor_id=?").bind(`delegate:${delegatePatch[1]}`).run();
        });
        return ok(true);
    }
    if (path === "/parent/ai-service" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const config = await getParentAiServiceConfig(env, a.id);
        return ok({
            nickname: config.nickname,
            hideFreeText: config.hideFreeText,
            baseUrl: config.baseUrl,
            model: config.model,
            prompt: config.prompt,
            reportPrompt: config.reportPrompt,
            monthlyPrompt: config.monthlyPrompt,
            imageBaseUrl: config.imageBaseUrl,
            imageModel: config.imageModel,
            imagePrompt: config.imagePrompt,
            imageSize: config.imageSize,
            imageQuality: config.imageQuality,
            imageFormat: config.imageFormat,
            imageN: config.imageN,
            hasKey: config.hasKey,
            hasImageKey: config.hasImageKey,
            updatedAt: config.updatedAt
        });
    }
    if (path === "/parent/ai-service" && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const current = await getParentAiServiceConfig(env, a.id);
        const nickname = input.nickname === undefined ? current.nickname : input.nickname;
        const hideFreeText = input.hideFreeText === undefined ? current.hideFreeText : input.hideFreeText;
        if (typeof nickname !== "string" || nickname.length > 32 || typeof hideFreeText !== "boolean") {
            return fail("BAD_REQUEST", "请检查 AI 昵称和隐私设置");
        }
        const nextBaseUrl = input.baseUrl !== undefined ? String(input.baseUrl).trim().replace(/\/+$/, "") : current.baseUrl;
        const nextModel = input.model !== undefined ? String(input.model).trim() : current.model;
        const nextPrompt = input.prompt !== undefined ? String(input.prompt).trim() : current.prompt;
        const nextReportPrompt = input.reportPrompt !== undefined ? String(input.reportPrompt).trim() : (current.reportPrompt || "");
        const nextMonthlyPrompt = input.monthlyPrompt !== undefined ? String(input.monthlyPrompt).trim() : (current.monthlyPrompt || "");
        const nextImageBaseUrl = input.imageBaseUrl !== undefined ? String(input.imageBaseUrl).trim().replace(/\/+$/, "") : (current.imageBaseUrl || "");
        const nextImageModel = input.imageModel !== undefined ? String(input.imageModel).trim() : (current.imageModel || "gpt-image-2");
        const nextImagePrompt = input.imagePrompt !== undefined ? String(input.imagePrompt).trim() : (current.imagePrompt || "");
        const nextImageSize = input.imageSize !== undefined ? String(input.imageSize).trim() : (current.imageSize || "1248x1760");
        const nextImageQuality = input.imageQuality !== undefined ? String(input.imageQuality).trim() : (current.imageQuality || "low");
        const nextImageFormat = input.imageFormat !== undefined ? String(input.imageFormat).trim() : (current.imageFormat || "jpeg");
        const rawImageN = input.imageN !== undefined ? Number(input.imageN) : Number(current.imageN || 1);
        const nextImageN = Number.isInteger(rawImageN) ? Math.min(10, Math.max(1, rawImageN)) : 1;
        if (!nextBaseUrl || !nextModel || !nextPrompt) return fail("BAD_REQUEST", "请完整填写 AI 服务配置");
        const urlErr = validateHttpsUrl(nextBaseUrl, "AI Base URL");
        if (urlErr) return fail("BAD_REQUEST", urlErr);
        if (nextImageBaseUrl) {
            const imageUrlErr = validateHttpsUrl(nextImageBaseUrl, "绘图 AI Base URL");
            if (imageUrlErr) return fail("BAD_REQUEST", imageUrlErr);
        }
        if (nextImageFormat && !["png", "jpeg", "webp"].includes(nextImageFormat)) {
            return fail("BAD_REQUEST", "图片格式须为 png、jpeg 或 webp");
        }
        if (nextImageQuality && !["low", "medium", "high", "auto"].includes(nextImageQuality)) {
            return fail("BAD_REQUEST", "图片画质须为 low、medium、high 或 auto");
        }
        const nextApiKey = input.apiKey !== undefined && String(input.apiKey).trim() ? String(input.apiKey).trim() : current.apiKey;
        const nextImageApiKey = input.imageApiKey !== undefined && String(input.imageApiKey).trim() ? String(input.imageApiKey).trim() : current.imageApiKey;
        const storedApiKey = encryptSecret(nextApiKey, env);
        const storedImageApiKey = encryptSecret(nextImageApiKey, env);
        const updatedAt = nowIso();
        await env.DB.prepare(`INSERT INTO parent_ai_service_settings
(parent_id, base_url, api_key, model, prompt, report_prompt, monthly_prompt, image_base_url, image_api_key, image_model, image_prompt, image_size, image_quality, image_format, image_n, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(parent_id) DO UPDATE SET base_url=excluded.base_url, api_key=excluded.api_key, model=excluded.model, prompt=excluded.prompt, report_prompt=excluded.report_prompt, monthly_prompt=excluded.monthly_prompt, image_base_url=excluded.image_base_url, image_api_key=excluded.image_api_key, image_model=excluded.image_model, image_prompt=excluded.image_prompt, image_size=excluded.image_size, image_quality=excluded.image_quality, image_format=excluded.image_format, image_n=excluded.image_n, updated_at=excluded.updated_at`)
            .bind(a.id, nextBaseUrl, storedApiKey, nextModel, nextPrompt, nextReportPrompt, nextMonthlyPrompt, nextImageBaseUrl, storedImageApiKey, nextImageModel, nextImagePrompt, nextImageSize, nextImageQuality, nextImageFormat, nextImageN, updatedAt).run();
        const offset = await timezoneOffsetMinutes(env);
        if (nickname.trim() !== current.nickname || hideFreeText !== current.hideFreeText) {
            const privacy = { nickname: nickname.trim(), hideFreeText, version: id() };
            await env.DB.prepare("UPDATE parent_ai_service_settings SET privacy_json=? WHERE parent_id=?")
                .bind(JSON.stringify(privacy), a.id).run();
            for (const table of ["ai_generation_queue", "ai_cartoon_report_jobs"]) {
                await env.DB.prepare(`UPDATE ${table} SET status='pending', lease_token=NULL, locked_until=NULL WHERE parent_id=? AND status='processing'`).bind(a.id).run();
            }
        }
        const previous = textTargets(current, offset, updatedAt);
        const saved = await getParentAiServiceConfig(env, a.id);
        const changed = textTargets(saved, offset, updatedAt).filter((t, i) => t.version !== previous[i].version);
        for (const target of changed) await retireTextJobs(env, a.id, target);
        return ok({
            nickname: saved.nickname,
            hideFreeText: saved.hideFreeText,
            baseUrl: nextBaseUrl,
            model: nextModel,
            prompt: nextPrompt,
            reportPrompt: nextReportPrompt,
            monthlyPrompt: nextMonthlyPrompt,
            imageBaseUrl: nextImageBaseUrl,
            imageModel: nextImageModel,
            imagePrompt: nextImagePrompt,
            imageSize: nextImageSize,
            imageQuality: nextImageQuality,
            imageFormat: nextImageFormat,
            imageN: nextImageN,
            hasKey: !!nextApiKey,
            hasImageKey: !!nextImageApiKey,
            updatedAt
        });
    }
    if (path === "/parent/ai-service/refresh" && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureAiGenerationQueue(env);
        const offset = await timezoneOffsetMinutes(env);
        const [day, week, month] = textTargets({}, offset);
        const rows = await env.DB.prepare(`SELECT q.status, COUNT(*) n FROM ai_generation_queue q
            JOIN children c ON c.id=q.child_id AND c.parent_id=q.parent_id
            WHERE q.parent_id=? AND c.ai_enabled=1 AND c.status='active' AND c.deleted_at IS NULL
            AND COALESCE(q.error_code,'') <> 'superseded'
            AND ((q.type='greeting' AND q.period_key=?) OR (q.type='report_weekly' AND q.period_key=?)
              OR (q.type='report_monthly' AND q.period_key=?))
            GROUP BY q.status`).bind(a.id, day.period, week.period, month.period).all();
        return ok(Object.fromEntries(rows.results.map((row) => [row.status, row.n])));
    }
    if (path === "/parent/ai-service/refresh" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const config = await getParentAiServiceConfig(env, a.id);
        if (!config.baseUrl || !config.apiKey || !config.model) {
            return fail("BAD_REQUEST", "请先完整保存 AI 服务配置");
        }
        const offset = await timezoneOffsetMinutes(env);
        const targets = textTargets(config, offset);
        const plan = await refreshPlan(env, a.id, targets);
        return ok({ queued: await enqueueRefresh(env, a.id, plan) });
    }
    if (path === "/parent/ai-service/models" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const current = await getParentAiServiceConfig(env, a.id);
        const baseUrl = String(input.baseUrl || current.baseUrl || "").replace(/\/+$/, "");
        if (!baseUrl) return fail("BAD_REQUEST", "请先设置 baseUrl");
        const urlErr = validateHttpsUrl(baseUrl, "AI Base URL");
        if (urlErr) return fail("BAD_REQUEST", urlErr);
        const apiKey = input.apiKey !== undefined && String(input.apiKey).trim() ? String(input.apiKey).trim() : current.apiKey;
        return ok({ models: await listModels(baseUrl, apiKey, env) });
    }
    if (path === "/parent/ai-service/test" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const current = await getParentAiServiceConfig(env, a.id);
        const baseUrl = String(input.baseUrl || current.baseUrl || "").replace(/\/+$/, "");
        const apiKey = input.apiKey !== undefined && String(input.apiKey).trim() ? String(input.apiKey).trim() : current.apiKey;
        if (!baseUrl) return fail("BAD_REQUEST", "请先设置 Base URL");
        const urlErr = validateHttpsUrl(baseUrl, "AI Base URL");
        if (urlErr) return fail("BAD_REQUEST", urlErr);
        const models = await listModels(baseUrl, apiKey, env);
        return ok({ ok: true, models });
    }
    if (path === "/parent/ai-service/preview" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const type = String(input.type || "");
        if (!["greeting", "weeklyReport", "monthlyReport"].includes(type)) {
            return fail("BAD_REQUEST", "无效的 AI 测试类型", 400);
        }
        const child = await env.DB.prepare("SELECT id, parent_id, display_name, ai_enabled, gender, birth_date FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL")
            .bind(String(input.childId || ""), a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        if (!child.ai_enabled) return fail("BAD_REQUEST", "请先为该孩子启用 AI", 400);
        const config = await getParentAiServiceConfig(env, a.id);
        if (!config.baseUrl || !config.apiKey || !config.model || !config.prompt) {
            return fail("BAD_REQUEST", "请先完整保存 AI 服务配置", 400);
        }
        const offset = await timezoneOffsetMinutes(env);
        const saveCache = input.saveCache !== false;
        let text = "";
        if (type === "greeting") {
            text = await generateParentAiGreeting(env, child, offset, true, { cache: saveCache, ai: { throwOnError: true } });
        } else {
            const period = type === "monthlyReport" ? "monthly" : "weekly";
            const range = previousCompletedReportRange(period, nowIso(), offset);
            text = await generateReportCommentary(env, child, period, range.label, offset, true, { cache: saveCache, range, ai: { throwOnError: true } });
        }
        if (!text) return fail("AI_EMPTY_RESPONSE", "AI response did not include text", 502);
        return ok({ text, cached: saveCache });
    }
    if (path === "/parent/ai-service/cartoon-report" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const period = String(input.period || "") === "monthly" ? "monthly" : String(input.period || "") === "weekly" ? "weekly" : "";
        if (!period) return fail("BAD_REQUEST", "无效的报表周期", 400);
        const child = await env.DB.prepare("SELECT id, parent_id, display_name, ai_enabled, gender, birth_date FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL")
            .bind(String(input.childId || ""), a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        if (!child.ai_enabled) return fail("BAD_REQUEST", "请先为该孩子启用 AI", 400);
        const config = await getParentAiServiceConfig(env, a.id);
        if (!config.imageBaseUrl || !config.imageApiKey || !config.imageModel || !config.imagePrompt) {
            return fail("BAD_REQUEST", "请先完整保存周/月报绘图配置", 400);
        }
        const imageUrlErr = validateHttpsUrl(config.imageBaseUrl, "绘图 AI Base URL");
        if (imageUrlErr) return fail("BAD_REQUEST", imageUrlErr, 400);
        const offset = await timezoneOffsetMinutes(env);
        const range = previousCompletedReportRange(period, nowIso(), offset);
        const job = await enqueueCartoonReportJob(env, {
            parentId: a.id,
            childId: child.id,
            periodType: period,
            periodKey: range.label,
            resetFailed: !!input.retry,
            force: !!input.force
        });
        ctx?.waitUntil?.(processCartoonReportJobs(env, { maxJobs: 1 }));
        return ok(publicCartoonJob(job));
    }
    const cartoonReportJob = path.match(/^\/parent\/ai-service\/cartoon-report\/([^/]+)$/);
    if (cartoonReportJob && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const job = await loadCartoonReportJob(env, a.id, cartoonReportJob[1]);
        if (!job) return fail("NOT_FOUND", "卡通报告任务不存在", 404);
        return ok(publicCartoonJob(job));
    }
    if (path === "/parent/starter" && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const {
            username, displayName, password, token, childId: existing, scene = "放学后",
            names = ["整理书包", "阅读", "选一次家庭游戏"], scores = [3, 5, 8]
        } = await body(request);
        if (typeof token !== "string" || !/^[a-f0-9]{32}$/.test(token)
            || !["放学后", "起床", "阅读", "家务"].includes(scene)
            || !Array.isArray(names) || names.length !== 3 || names.some((n) => typeof n !== "string" || !n.trim() || n.length > 100)
            || names[0].trim() === names[1].trim()
            || !Array.isArray(scores) || scores.length !== 3 || scores.some((n) => !Number.isInteger(n) || n < 0 || n > 999999)) {
            return fail("BAD_REQUEST", "请检查场景、不同的任务名和积分");
        }
        const childId = existing ?? `starter-${a.id}-${token}`;
        const reward = `starter-reward-${a.id}-${token}`;
        if (typeof childId !== "string" || !childId.trim()) return fail("BAD_REQUEST", "请选择孩子");
        if (await env.DB.prepare("SELECT 1 FROM rewards WHERE parent_id=? AND id=?").bind(a.id, reward).first()) return ok(true);
        if (existing != null) {
            await validateChildIds(env, a.id, [childId]);
            if (await env.DB.prepare("SELECT 1 FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id WHERE t.parent_id=? AND ta.child_id=? AND t.deleted_at IS NULL AND t.title IN (?,?)").bind(a.id, childId, names[0].trim(), names[1].trim()).first()) {
                return fail("CONFLICT", "孩子已有同名任务，请调整名称", 409);
            }
        } else {
            const pwErr = validatePasswordStrength(password, "孩子密码");
            if (pwErr || ![username, displayName].every((s) => typeof s === "string" && s.trim() && s.length <= 128)) {
                return fail("BAD_REQUEST", pwErr || "请填写孩子账号、显示名和密码");
            }
            if (await env.DB.prepare("SELECT 1 FROM children WHERE parent_id=? AND deleted_at IS NULL").bind(a.id).first()) {
                return fail("CONFLICT", "家庭已有孩子，请刷新后追加", 409);
            }
            if (await usernameExists(env, username.trim())) return fail("USERNAME_EXISTS", "账号已存在", 409);
            await env.DB.prepare("INSERT INTO children(id,parent_id,username,password_hash,display_name,ai_enabled) VALUES(?,?,?,?,?,0)")
                .bind(childId, a.id, username.trim(), await hashPassword(password), displayName.trim()).run();
        }
        const prior = await env.DB.prepare("SELECT id FROM task_categories WHERE owner_id=? AND name=?").bind(a.id, scene).first();
        const categoryId = prior?.id || id();
        if (!prior) await env.DB.prepare("INSERT INTO task_categories(id,owner_id,name) VALUES(?,?,?)").bind(categoryId, a.id, scene).run();
        for (const i of [0, 1]) {
            const result = await createOneTask(env, a, { title: names[i], points: scores[i], limitCount: 1, categoryId, childIds: [childId] });
            if (!result.ok) return result;
        }
        const { title, costPoints } = normalizeRewardConfig({ title: names[2], costPoints: scores[2] });
        await env.DB.prepare("INSERT INTO rewards(id,parent_id,title,cost_points,limit_period,limit_count,redeem_weekdays) VALUES(?,?,?,?,'daily',1,?)")
            .bind(reward, a.id, title, costPoints, weekdayJson()).run();
        await env.DB.prepare("INSERT INTO reward_assignees(reward_id,child_id) VALUES(?,?)").bind(reward, childId).run();
        return ok(true);
    }
    if (path === "/children") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") {
            return ok((await env.DB.prepare("SELECT id, username, display_name, status, ai_enabled, gender, birth_date, daily_review_enabled FROM children WHERE parent_id=? AND deleted_at IS NULL ORDER BY created_at DESC").bind(a.id).all()).results);
        }
        const input = await body(request);
        if (method === "POST") {
            const username = String(input.username || "").trim();
            const err = validateInput(username, INPUT_RULES.username, "账号")
                || validateInput(input.displayName, INPUT_RULES.displayName, "显示名")
                || validatePasswordStrength(input.password, "密码");
            if (err) return fail("BAD_REQUEST", err);
            if (await usernameExists(env, username)) return fail("USERNAME_EXISTS", "账号已存在，请换一个用户名", 409);
            await env.DB.prepare("INSERT INTO children (id, parent_id, username, password_hash, display_name, ai_enabled, gender, birth_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                .bind(id(), a.id, username, await hashPassword(String(input.password)), String(input.displayName || "").trim() || username, input.aiEnabled ? 1 : 0, input.gender || "", input.birthDate || null).run();
            return ok(true);
        }
    }
    const childPatch = path.match(/^\/children\/([^/]+)$/);
    if (childPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const child = await env.DB.prepare("SELECT id FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(childPatch[1], a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        const updates = [];
        const params = [];
        if (input.displayName !== undefined) {
            updates.push("display_name=?");
            params.push(input.displayName);
        }
        if (input.password) {
            const pwErr = validatePasswordStrength(input.password, "密码");
            if (pwErr) return fail("BAD_REQUEST", pwErr);
            updates.push("password_hash=?");
            params.push(await hashPassword(String(input.password)));
        }
        if (input.status !== undefined) {
            const statusErr = validateEnum(input.status, ["active", "disabled"], "状态");
            if (statusErr) return fail("BAD_REQUEST", statusErr);
            updates.push("status=?");
            params.push(input.status);
        }
        if (input.aiEnabled !== undefined) {
            updates.push("ai_enabled=?");
            params.push(input.aiEnabled ? 1 : 0);
        }
        if (input.dailyReviewEnabled !== undefined) {
            if (typeof input.dailyReviewEnabled !== "boolean") return fail("BAD_REQUEST", "昨日表现回顾开关必须为 true 或 false", 400);
            updates.push("daily_review_enabled=?");
            params.push(input.dailyReviewEnabled ? 1 : 0);
        }
        if (input.gender !== undefined) {
            if (input.gender && !["male", "female"].includes(input.gender)) return fail("BAD_REQUEST", "性别取值须为 male、female 或空", 400);
            updates.push("gender=?");
            params.push(input.gender || "");
        }
        if (input.birthDate !== undefined) {
            if (input.birthDate) {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.birthDate))) return fail("BAD_REQUEST", "出生日期格式须为 YYYY-MM-DD", 400);
                if (String(input.birthDate) > nowIso().slice(0, 10)) return fail("BAD_REQUEST", "出生日期不能晚于今天", 400);
            }
            updates.push("birth_date=?");
            params.push(input.birthDate || null);
        }
        if (updates.length) {
            params.push(nowIso(), childPatch[1]);
            await env.DB.transaction(async () => {
                await env.DB.prepare(`UPDATE children SET ${updates.join(", ")}, updated_at=? WHERE id=?`).bind(...params).run();
                if (input.password || input.status === "disabled") {
                    await env.DB.prepare("DELETE FROM sessions WHERE actor_type='child' AND actor_id=?").bind(childPatch[1]).run();
                }
            });
        }
        return ok(true);
    }
    if (childPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await env.DB.transaction(async () => {
            const now = nowIso();
            await env.DB.prepare("UPDATE children SET deleted_at=?, status='disabled', updated_at=? WHERE id=? AND parent_id=? AND deleted_at IS NULL")
                .bind(now, now, childPatch[1], a.id).run();
            await env.DB.prepare("DELETE FROM sessions WHERE actor_type='child' AND actor_id=?").bind(childPatch[1]).run();
        });
        return ok(true);
    }
    const childExport = path.match(/^\/children\/([^/]+)\/export-print$/);
    if (childExport && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return renderChildExportPrint(env, a.id, childExport[1]);
    }
    const childSchedulePrint = path.match(/^\/children\/([^/]+)\/schedule-print$/);
    if (childSchedulePrint && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return renderChildSchedulePrint(env, a.id, childSchedulePrint[1]);
    }
    const childReport = path.match(/^\/children\/([^/]+)\/report$/);
    if (childReport && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        return renderChildGrowthReport(env, a.id, childReport[1], url);
    }
    const childWarehouse = path.match(/^\/children\/([^/]+)\/warehouse$/);
    if (childWarehouse && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureRedemptionAmountSchema(env);
        const child = await env.DB.prepare("SELECT id FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(childWarehouse[1], a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        return ok((await env.DB.prepare(`SELECT rr.*, r.title, r.description, r.icon_type, r.icon_value, rr.charged_points AS cost_points, r.redeem_weekdays
FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id
WHERE rr.child_id=? AND rr.parent_id=? AND r.parent_id=rr.parent_id AND rr.status='redeemed'
ORDER BY rr.requested_at DESC`).bind(child.id, a.id).all()).results);
    }
    const feedbackEvent = path.match(/^\/children\/([^/]+)\/feedback-events$/);
    if (feedbackEvent && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const child = await env.DB.prepare("SELECT id FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(feedbackEvent[1], a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        const shortDays = await settingNumber(env, "short_record_retention_days", 7);
        const cutoff = new Date(Date.now() - shortDays * 86400000).toISOString();
        const rows = (await env.DB.prepare(`SELECT pl.*, ft.title template_title, ft.kind template_kind
FROM point_ledger pl
LEFT JOIN feedback_templates ft ON ft.id=pl.source_id
WHERE pl.child_id=? AND pl.parent_id=? AND pl.source_type IN ('praise','criticism') AND pl.revoked_at IS NULL AND datetime(pl.created_at)>=datetime(?)
ORDER BY datetime(pl.created_at) DESC, pl.created_at DESC, pl.id DESC`).bind(child.id, a.id, cutoff).all()).results;
        const offset = await timezoneOffsetMinutes(env);
        return ok(rows.map((row) => ({ ...row, localCreatedAt: localTimeText(row.created_at, offset) })));
    }
    if (feedbackEvent && method === "POST") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const audit = actorAudit(a);
        const input = await body(request);
        const child = await env.DB.prepare("SELECT id, display_name FROM children WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(feedbackEvent[1], a.id).first();
        if (!child) return fail("NOT_FOUND", "孩子账号不存在", 404);
        const template = await env.DB.prepare("SELECT * FROM feedback_templates WHERE id=? AND parent_id=? AND is_active=1 AND deleted_at IS NULL").bind(input.templateId, a.id).first();
        if (!template) return fail("NOT_FOUND", "表扬或批评条款不存在", 404);
        const ledgerId = id();
        const points = Math.abs(Number(template.points || 0));
        const amount = template.kind === "praise" ? points : -points;
        const now = nowIso();
        const label = template.kind === "praise" ? "表扬" : "批评";
        const note = template.description ? `${template.title}：${template.description}` : template.title;
        await env.DB.prepare(`INSERT INTO point_ledger
(id, child_id, parent_id, amount, source_type, source_id, period_key, note, actor_type, actor_id, actor_label_snapshot, created_at)
VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`)
            .bind(ledgerId, child.id, a.id, amount, template.kind, template.id, note, audit.type, audit.id, audit.label, now).run();
        await recalcAchievements(env, a.id, child.id);
        await notify(env, {
            recipientType: "child",
            recipientId: child.id,
            actorType: audit.type,
            actorId: audit.id || a.id,
            actorLabel: audit.label,
            title: `收到一条${label}`,
            body: `${note}，${amount >= 0 ? "增加" : "扣除"} ${points} 积分。`,
            eventType: template.kind,
            relatedType: "point_ledger",
            relatedId: ledgerId,
            requiresAck: true,
            createdAt: now
        });
        return ok(true);
    }
    if (path === "/feedback-templates") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") {
            return ok((await env.DB.prepare("SELECT * FROM feedback_templates WHERE parent_id=? AND deleted_at IS NULL ORDER BY kind, created_at DESC").bind(a.id).all()).results);
        }
        const input = await body(request);
        if (method === "POST") {
            const { kind, title, points } = normalizeFeedbackConfig(input);
            await env.DB.prepare(`INSERT INTO feedback_templates
(id, parent_id, kind, title, description, points, icon_type, icon_value, is_active, is_remediable, remedy_condition, remedy_points, remedy_deadline_hours)
VALUES (?, ?, ?, ?, ?, ?, 'emoji', ?, ?, 0, '', 0, 24)`)
                .bind(id(), a.id, kind, title, input.description || "", points, input.iconValue || (kind === "praise" ? "✨" : "⚠️"), input.isActive === false ? 0 : 1).run();
            return ok(true);
        }
    }
    const feedbackPatch = path.match(/^\/feedback-templates\/([^/]+)$/);
    if (feedbackPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const { kind, title, points } = normalizeFeedbackConfig(input);
        const found = await env.DB.prepare("SELECT id FROM feedback_templates WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(feedbackPatch[1], a.id).first();
        if (!found) return fail("NOT_FOUND", "表扬或批评条款不存在", 404);
        await env.DB.prepare("UPDATE feedback_templates SET kind=?, title=?, description=?, points=?, icon_type='emoji', icon_value=?, is_active=?, is_remediable=0, remedy_condition='', remedy_points=0, updated_at=? WHERE id=?")
            .bind(kind, title, input.description || "", points, input.iconValue || (kind === "praise" ? "✨" : "⚠️"), input.isActive === false ? 0 : 1, nowIso(), feedbackPatch[1]).run();
        return ok(true);
    }
    if (feedbackPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const found = await env.DB.prepare("SELECT id FROM feedback_templates WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(feedbackPatch[1], a.id).first();
        if (!found) return fail("NOT_FOUND", "表扬或批评条款不存在", 404);
        await env.DB.prepare("UPDATE feedback_templates SET deleted_at=?, is_active=0, updated_at=? WHERE id=?").bind(nowIso(), nowIso(), feedbackPatch[1]).run();
        return ok(true);
    }
    if (path === "/task-categories") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") {
            return ok((await env.DB.prepare("SELECT * FROM task_categories WHERE is_active=1 AND ((is_system=1 AND id NOT IN (SELECT source_system_id FROM task_categories WHERE owner_id=? AND source_system_id IS NOT NULL)) OR owner_id=?) ORDER BY is_system DESC, created_at DESC").bind(a.id, a.id).all()).results);
        }
        const input = await body(request);
        if (method === "POST") {
            await env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value, is_system) VALUES (?, ?, ?, 'emoji', ?, 0)")
                .bind(id(), a.id, input.name, input.iconValue || "⭐").run();
            return ok(true);
        }
    }
    const categoryPatch = path.match(/^\/task-categories\/([^/]+)$/);
    if (categoryPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const category = await env.DB.prepare("SELECT * FROM task_categories WHERE id=? AND is_active=1 AND (owner_id=? OR is_system=1)").bind(categoryPatch[1], a.id).first();
        if (!category) return fail("NOT_FOUND", "任务分类不存在或不可编辑", 404);
        let targetId = category.id;
        if (category.is_system) {
            const existing = await env.DB.prepare("SELECT id FROM task_categories WHERE owner_id=? AND name=? AND is_system=0 AND is_active=1").bind(a.id, category.name).first();
            targetId = existing?.id || id();
            if (!existing) {
                await env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value, is_system, source_system_id) VALUES (?, ?, ?, 'emoji', ?, 0, ?)")
                    .bind(targetId, a.id, category.name, category.icon_value, category.id).run();
            }
        }
        await env.DB.prepare("UPDATE task_categories SET name=?, icon_type='emoji', icon_value=? WHERE id=? AND owner_id=?")
            .bind(input.name, input.iconValue || "⭐", targetId, a.id).run();
        return ok(true);
    }
    if (categoryPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const category = await env.DB.prepare("SELECT * FROM task_categories WHERE id=? AND is_active=1 AND (owner_id=? OR is_system=1)").bind(categoryPatch[1], a.id).first();
        if (!category) return fail("NOT_FOUND", "任务分类不存在", 404);
        const deletedAt = nowIso();
        let targetId = category.id;
        if (category.is_system) {
            const existing = await env.DB.prepare("SELECT id FROM task_categories WHERE owner_id=? AND source_system_id=?").bind(a.id, category.id).first();
            targetId = existing?.id || id();
            if (existing) {
                await env.DB.prepare("UPDATE task_categories SET is_active=0 WHERE id=? AND owner_id=?").bind(targetId, a.id).run();
            } else {
                await env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value, is_system, is_active, source_system_id) VALUES (?, ?, ?, 'emoji', ?, 0, 0, ?)")
                    .bind(targetId, a.id, category.name, category.icon_value, category.id).run();
            }
        } else {
            await env.DB.prepare("UPDATE task_categories SET is_active=0 WHERE id=? AND owner_id=?").bind(targetId, a.id).run();
        }
        await env.DB.prepare("UPDATE tasks SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND category_id IN (?, ?) AND deleted_at IS NULL")
            .bind(deletedAt, deletedAt, a.id, category.id, targetId).run();
        return ok(true);
    }
    if (path === "/task-sets") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureTaskSetSchema(env);
        if (method === "GET") return ok(await listTaskSets(env, a.id));
        if (method === "POST") {
            const input = await body(request);
            const title = String(input.title || "").trim();
            const taskIds = [...new Set(Array.isArray(input.taskIds) ? input.taskIds.filter(Boolean) : [])];
            const error = validateInput(title, INPUT_RULES.title, "标题") || validateInput(input.description || "", INPUT_RULES.description, "说明");
            if (error) return fail("BAD_REQUEST", error, 400);
            if (taskIds.length < 1) return fail("BAD_REQUEST", "任务集至少需要一个子任务", 400);
            const placeholders = taskIds.map(() => "?").join(",");
            const tasks = (await env.DB.prepare(`SELECT * FROM tasks WHERE parent_id=? AND id IN (${placeholders}) AND deleted_at IS NULL AND is_active=1 AND point_type='earn'`).bind(a.id, ...taskIds).all()).results;
            if (tasks.length !== taskIds.length) return fail("BAD_REQUEST", "子任务必须属于当前家庭、启用且为赚取积分任务", 400);
            const cfg = taskSetWindowInput(input, tasks);
            if (cfg.error) return fail("BAD_REQUEST", cfg.error, 400);
            const occupied = await env.DB.prepare(`SELECT task_id FROM task_set_members WHERE task_id IN (${placeholders})`).bind(...taskIds).all();
            if (occupied.results.length) return fail("CONFLICT", "子任务已属于其他任务集", 409);
            const eligible = await taskSetEligibleChildIds(env, a.id, taskIds);
            if (!eligible.length) return fail("BAD_REQUEST", "至少要有一名儿童同时拥有全部子任务", 400);
            const setId = id();
            const active = input.isActive === false ? 0 : 1;
            await env.DB.prepare("INSERT INTO task_sets (id, parent_id, title, description, icon_type, icon_value, is_active, settlement_mode, window_type, bonus_points, window_weekdays) VALUES (?, ?, ?, ?, 'emoji', ?, ?, 'window', ?, ?, '[0,1,2,3,4,5,6]')")
                .bind(setId, a.id, title, input.description || "", input.iconValue || "🧩", active, cfg.windowType, cfg.bonusPoints).run();
            for (let index = 0; index < taskIds.length; index++) {
                await env.DB.prepare("INSERT INTO task_set_members (task_set_id, task_id, sort_order) VALUES (?, ?, ?)").bind(setId, taskIds[index], index).run();
            }
            return ok({ id: setId });
        }
    }
    const taskSetPatch = path.match(/^\/task-sets\/([^/]+)$/);
    if (taskSetPatch && (method === "PATCH" || method === "DELETE")) {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureTaskSetSchema(env);
        const current = await env.DB.prepare("SELECT * FROM task_sets WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(taskSetPatch[1], a.id).first();
        if (!current) return fail("NOT_FOUND", "任务集不存在", 404);
        if (method === "DELETE") {
            const now = nowIso();
            await env.DB.prepare("UPDATE task_sets SET deleted_at=?, is_active=0, updated_at=? WHERE id=?").bind(now, now, current.id).run();
            await env.DB.prepare("DELETE FROM task_set_members WHERE task_set_id=?").bind(current.id).run();
            return ok(true);
        }
        const input = await body(request);
        const title = String(input.title ?? current.title).trim();
        const error = validateInput(title, INPUT_RULES.title, "标题") || validateInput(input.description || "", INPUT_RULES.description, "说明");
        if (error) return fail("BAD_REQUEST", error, 400);
        const previousIds = (await env.DB.prepare("SELECT task_id FROM task_set_members WHERE task_set_id=? ORDER BY sort_order").bind(current.id).all()).results.map((row) => row.task_id);
        const taskIds = input.taskIds === undefined ? previousIds : [...new Set(Array.isArray(input.taskIds) ? input.taskIds.filter(Boolean) : [])];
        if (taskIds.length < 1) return fail("BAD_REQUEST", "任务集至少需要一个子任务", 400);
        const placeholders = taskIds.map(() => "?").join(",");
        const tasks = (await env.DB.prepare(`SELECT * FROM tasks WHERE parent_id=? AND id IN (${placeholders}) AND deleted_at IS NULL AND is_active=1 AND point_type='earn'`).bind(a.id, ...taskIds).all()).results;
        if (tasks.length !== taskIds.length) return fail("BAD_REQUEST", "子任务必须属于当前家庭、启用且为赚取积分任务", 400);
        const cfg = taskSetWindowInput({ ...input, windowType: input.windowType ?? input.window_type ?? current.window_type, bonusPoints: input.bonusPoints ?? input.bonus_points ?? current.bonus_points }, tasks);
        if (cfg.error) return fail("BAD_REQUEST", cfg.error, 400);
        const occupied = await env.DB.prepare(`SELECT task_id FROM task_set_members WHERE task_id IN (${placeholders}) AND task_set_id<>?`).bind(...taskIds, current.id).all();
        if (occupied.results.length) return fail("CONFLICT", "子任务已属于其他任务集", 409);
        if (!(await taskSetEligibleChildIds(env, a.id, taskIds)).length) return fail("BAD_REQUEST", "至少要有一名儿童同时拥有全部子任务", 400);
        const desiredActive = input.isActive === undefined ? Number(current.is_active) : (input.isActive === false ? 0 : 1);
        await env.DB.prepare("UPDATE task_sets SET title=?, description=?, icon_type='emoji', icon_value=?, is_active=?, settlement_mode='window', window_type=?, bonus_points=?, updated_at=? WHERE id=?")
            .bind(title, input.description ?? current.description, input.iconValue ?? current.icon_value, desiredActive, cfg.windowType, cfg.bonusPoints, nowIso(), current.id).run();
        await env.DB.prepare("DELETE FROM task_set_members WHERE task_set_id=?").bind(current.id).run();
        for (let index = 0; index < taskIds.length; index++) {
            await env.DB.prepare("INSERT INTO task_set_members (task_set_id, task_id, sort_order) VALUES (?, ?, ?)").bind(current.id, taskIds[index], index).run();
        }
        return ok(true);
    }
    if (path === "/tasks") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") {
            await Promise.all([ensureRequiredTaskSchema(env), ensureTaskSetSchema(env)]);
            return ok(await listWithAssignees(env, "tasks", a.id));
        }
        const input = await body(request);
        if (method === "POST") return createOneTask(env, a, input);
    }
    const taskExemption = path.match(/^\/tasks\/([^/]+)\/required-penalty-exemptions$/);
    if (taskExemption && (method === "POST" || method === "DELETE")) {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        await ensureRequiredTaskSchema(env);
        const task = await env.DB.prepare("SELECT t.id, t.parent_id, t.period, t.required_count, t.title FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id AND ta.child_id=? JOIN children c ON c.id=ta.child_id AND c.parent_id=t.parent_id AND c.status='active' AND c.deleted_at IS NULL WHERE t.id=? AND t.parent_id=? AND t.is_required=1 AND t.required_count>0 AND t.is_active=1 AND t.deleted_at IS NULL")
            .bind(input.childId, taskExemption[1], a.id).first();
        if (!task) return fail("NOT_FOUND", "可豁免的必做任务不存在", 404);
        const at = nowIso();
        const periodKeyValue = periodKey(task.period, at, await timezoneOffsetMinutes(env));
        const existing = await env.DB.prepare("SELECT id FROM task_required_penalties WHERE task_id=? AND child_id=? AND period_key=?")
            .bind(task.id, input.childId, periodKeyValue).first();
        if (method === "DELETE") {
            if (input.periodKey !== undefined && input.periodKey !== periodKeyValue) return fail("STALE", "豁免周期已变化，请刷新后重试", 409);
            if (!existing) return fail("NOT_FOUND", "本周期未豁免", 404);
            const exemption = await env.DB.prepare("SELECT id FROM task_required_penalties WHERE id=? AND parent_id=? AND penalty_points=0").bind(existing.id, a.id).first();
            if (!exemption) return fail("ALREADY_SETTLED", "本周期已结算，不能撤销豁免", 409);
            await env.DB.prepare("DELETE FROM task_required_penalties WHERE id=?").bind(exemption.id).run();
            return ok(true);
        }
        if (existing) return fail("ALREADY_SETTLED", "该任务本周期已结算或已豁免", 409);
        await env.DB.prepare("INSERT INTO task_required_penalties (id, task_id, child_id, parent_id, period_key, required_count, actual_count, penalty_points, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)")
            .bind(id(), task.id, input.childId, a.id, periodKeyValue, task.required_count, at).run();
        return ok(true);
    }
    const deadlineExemption = path.match(/^\/tasks\/([^/]+)\/submission-deadline-exemptions$/);
    if (deadlineExemption && (method === "POST" || method === "DELETE")) {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        await ensureRequiredTaskSchema(env);
        const task = await env.DB.prepare("SELECT t.* FROM tasks t JOIN task_assignees ta ON ta.task_id=t.id AND ta.child_id=? JOIN children c ON c.id=ta.child_id AND c.parent_id=t.parent_id AND c.status='active' AND c.deleted_at IS NULL WHERE t.id=? AND t.parent_id=? AND t.is_active=1 AND t.deleted_at IS NULL")
            .bind(input.childId, deadlineExemption[1], a.id).first();
        if (!task || !normalizeTaskSubmissionDeadline(task.period, task.submission_deadline_json)) {
            return fail("NOT_FOUND", "可解除截止时间的任务不存在", 404);
        }
        const periodKeyValue = periodKey(task.period, nowIso(), await timezoneOffsetMinutes(env));
        if (method === "DELETE") {
            const removed = await env.DB.prepare("DELETE FROM task_submission_deadline_exemptions WHERE task_id=? AND child_id=? AND parent_id=? AND period_key=?")
                .bind(task.id, input.childId, a.id, periodKeyValue).run();
            if (!(removed.meta?.changes || 0)) return fail("NOT_FOUND", "本周期未解除提交截止时间", 404);
            return ok(true);
        }
        const existing = await env.DB.prepare("SELECT 1 FROM task_submission_deadline_exemptions WHERE task_id=? AND child_id=? AND parent_id=? AND period_key=?")
            .bind(task.id, input.childId, a.id, periodKeyValue).first();
        if (existing) return fail("ALREADY_SETTLED", "该任务本周期提交截止时间已解除", 409);
        await env.DB.prepare("INSERT INTO task_submission_deadline_exemptions (task_id, child_id, parent_id, period_key) VALUES (?, ?, ?, ?)")
            .bind(task.id, input.childId, a.id, periodKeyValue).run();
        return ok(true);
    }
    const taskPatch = path.match(/^\/tasks\/([^/]+)$/);
    if (taskPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const task = await env.DB.prepare("SELECT id FROM tasks WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(taskPatch[1], a.id).first();
        if (!task) return fail("NOT_FOUND", "任务不存在", 404);
        const title = String(input.title || "").trim();
        const err = validateInput(title, INPUT_RULES.title, "标题")
            || validateInput(input.points, INPUT_RULES.points, "积分")
            || validateInput(input.limitCount, INPUT_RULES.limitCount, "次数限制")
            || validateEnum(input.period || "daily", ["daily", "weekly", "monthly", "once"], "周期")
            || validateEnum(input.iconType || "emoji", ["emoji"], "图标类型");
        if (err) return fail("BAD_REQUEST", err, 400);
        await validateCategoryOwnership(env, a.id, input.categoryId);
        await ensureRequiredTaskSchema(env);
        const { period, limitCount, isRequired, requiredCount, requiredPenaltyPoints, gradingMode, completionStandards: standards, submissionDeadline } = normalizeTaskConfig(input);
        await validateChildIds(env, a.id, input.childIds || []);
        await env.DB.prepare("UPDATE tasks SET category_id=?, title=?, description=?, period=?, point_type='earn', points=?, icon_type='emoji', icon_value=?, limit_count=?, enabled_weekdays=?, is_active=?, is_required=?, required_count=?, required_penalty_points=?, required_remedy_enabled=0, required_remedy_condition='', required_remedy_points=0, grading_mode=?, completion_standards_json=?, submission_deadline_json=?, updated_at=? WHERE id=?")
            .bind(input.categoryId, title, input.description || "", period, Number(input.points || 0), input.iconValue || "✅", limitCount, weekdayJson(input.enabledWeekdays || input.enabled_weekdays), input.isActive === false ? 0 : 1, isRequired, requiredCount, requiredPenaltyPoints, gradingMode, JSON.stringify(standards), JSON.stringify(submissionDeadline), nowIso(), taskPatch[1]).run();
        await replaceAssignees(env, a.id, "task_assignees", "task_id", taskPatch[1], input.childIds || []);
        return ok(true);
    }
    if (taskPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const task = await env.DB.prepare("SELECT id FROM tasks WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(taskPatch[1], a.id).first();
        if (!task) return fail("NOT_FOUND", "任务不存在", 404);
        const taskSetMember = await env.DB.prepare("SELECT task_set_id FROM task_set_members WHERE task_id=?").bind(taskPatch[1]).first();
        if (taskSetMember) return fail("TASK_SET_MEMBER", "请先在任务集中移除此子任务，再删除任务", 409);
        await env.DB.prepare("UPDATE tasks SET deleted_at=?, is_active=0, updated_at=? WHERE id=?").bind(nowIso(), nowIso(), taskPatch[1]).run();
        return ok(true);
    }
    if (path === "/rewards") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") return ok(await listWithAssignees(env, "rewards", a.id));
        const input = await body(request);
        if (method === "POST") {
            const { title, costPoints, stock, limitPeriod, limitCount } = normalizeRewardConfig(input);
            await ensureRewardOnceSchema(env);
            await validateChildIds(env, a.id, input.childIds || []);
            await validateTaskIds(env, a.id, (input.prerequisites || []).map((p) => p.taskId || p.task_id));
            const rewardId = id();
            const requiredAchievementId = input.requiredAchievementId || input.required_achievement_id || "";
            if (requiredAchievementId) {
                const achievement = await env.DB.prepare("SELECT id FROM achievements WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(requiredAchievementId, a.id).first();
                if (!achievement) return fail("NOT_FOUND", "成就称号不存在", 404);
            }
            await env.DB.prepare("INSERT INTO rewards (id, parent_id, title, description, cost_points, stock, limit_period, limit_count, redeem_weekdays, icon_type, icon_value, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'emoji', ?, ?)")
                .bind(rewardId, a.id, title, input.description || "", costPoints, stock, limitPeriod, limitCount, weekdayJson(input.redeemWeekdays || input.redeem_weekdays), input.iconValue || "🎁", input.isActive === false ? 0 : 1).run();
            await replaceAssignees(env, a.id, "reward_assignees", "reward_id", rewardId, input.childIds || []);
            await replaceRewardPrerequisites(env, a.id, rewardId, input.prerequisites || []);
            await replaceRewardAchievementRequirement(env, a.id, rewardId, requiredAchievementId);
            return ok(true);
        }
    }
    const rewardPatch = path.match(/^\/rewards\/([^/]+)$/);
    if (rewardPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        await ensureRewardOnceSchema(env);
        const reward = await env.DB.prepare("SELECT id FROM rewards WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(rewardPatch[1], a.id).first();
        if (!reward) return fail("NOT_FOUND", "奖励不存在", 404);
        const { title, costPoints, stock, limitPeriod, limitCount } = normalizeRewardConfig(input);
        const requiredAchievementId = input.requiredAchievementId || input.required_achievement_id || "";
        if (!(await replaceRewardAchievementRequirement(env, a.id, rewardPatch[1], requiredAchievementId))) {
            return fail("NOT_FOUND", "成就称号不存在", 404);
        }
        await env.DB.prepare("UPDATE rewards SET title=?, description=?, cost_points=?, stock=?, limit_period=?, limit_count=?, redeem_weekdays=?, icon_type='emoji', icon_value=?, is_active=?, updated_at=? WHERE id=?")
            .bind(title, input.description || "", costPoints, stock, limitPeriod, limitCount, weekdayJson(input.redeemWeekdays || input.redeem_weekdays), input.iconValue || "🎁", input.isActive === false ? 0 : 1, nowIso(), rewardPatch[1]).run();
        await replaceAssignees(env, a.id, "reward_assignees", "reward_id", rewardPatch[1], input.childIds || []);
        await replaceRewardPrerequisites(env, a.id, rewardPatch[1], input.prerequisites || []);
        return ok(true);
    }
    if (rewardPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        await ensureRewardOnceSchema(env);
        const reward = await env.DB.prepare("SELECT id FROM rewards WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(rewardPatch[1], a.id).first();
        if (!reward) return fail("NOT_FOUND", "奖励不存在", 404);
        await env.DB.prepare("UPDATE rewards SET deleted_at=?, is_active=0, updated_at=? WHERE id=?").bind(nowIso(), nowIso(), rewardPatch[1]).run();
        return ok(true);
    }
    if (path === "/achievements") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        if (method === "GET") {
            return ok((await env.DB.prepare("SELECT * FROM achievements WHERE parent_id=? AND deleted_at IS NULL ORDER BY created_at DESC").bind(a.id).all()).results);
        }
        const input = await body(request);
        if (method === "POST") {
            const rule = normalizeAchievementInput(input);
            if (rule.targetTaskId) await validateTaskIds(env, a.id, [rule.targetTaskId]);
            if (rule.targetCategoryId) await validateCategoryOwnership(env, a.id, rule.targetCategoryId);
            await env.DB.prepare(`INSERT INTO achievements (
  id, parent_id, title, description, metric, threshold, icon_type, icon_value,
  rule_type, window_type, window_start, window_end, target_task_id, target_category_id, unlock_reward_id
) VALUES (?, ?, ?, ?, ?, ?, 'emoji', ?, ?, ?, ?, ?, ?, ?, NULL)`)
                .bind(id(), a.id, input.title, input.description || "", rule.metric, rule.threshold, input.iconValue || "🏅", rule.ruleType, rule.windowType, rule.windowStart, rule.windowEnd, rule.targetTaskId, rule.targetCategoryId).run();
            return ok(true);
        }
    }
    const achievementPatch = path.match(/^\/achievements\/([^/]+)$/);
    if (achievementPatch && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const input = await body(request);
        const achievement = await env.DB.prepare("SELECT id FROM achievements WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(achievementPatch[1], a.id).first();
        if (!achievement) return fail("NOT_FOUND", "成就称号不存在", 404);
        const rule = normalizeAchievementInput(input);
        if (rule.targetTaskId) await validateTaskIds(env, a.id, [rule.targetTaskId]);
        if (rule.targetCategoryId) await validateCategoryOwnership(env, a.id, rule.targetCategoryId);
        await env.DB.prepare(`UPDATE achievements
SET title=?, description=?, metric=?, threshold=?, icon_type='emoji', icon_value=?,
    rule_type=?, window_type=?, window_start=?, window_end=?, target_task_id=?, target_category_id=?, updated_at=?
WHERE id=?`)
            .bind(input.title, input.description || "", rule.metric, rule.threshold, input.iconValue || "🏅", rule.ruleType, rule.windowType, rule.windowStart, rule.windowEnd, rule.targetTaskId, rule.targetCategoryId, nowIso(), achievementPatch[1]).run();
        return ok(true);
    }
    if (achievementPatch && method === "DELETE") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const result = await deleteAchievementWithExclusiveReward(env, a.id, achievementPatch[1]);
        if (!result) return fail("NOT_FOUND", "成就称号不存在", 404);
        return ok(result);
    }
    const review = path.match(/^\/task-submissions\/([^/]+)\/review$/);
    if (review && method === "GET") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const row = await env.DB.prepare("SELECT status FROM task_submissions WHERE id=? AND parent_id=?").bind(review[1], a.id).first();
        return row ? ok(row) : fail("NOT_FOUND", "提交不存在", 404);
    }
    if (review && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const audit = actorAudit(a);
        const input = await body(request);
        const sub = await env.DB.prepare("SELECT s.*, t.title, t.point_type, t.points, t.grading_mode, t.completion_standards_json FROM task_submissions s JOIN tasks t ON t.id=s.task_id WHERE s.id=? AND s.parent_id=? AND s.status='pending'")
            .bind(review[1], a.id).first();
        if (!sub) {
            const prior = await env.DB.prepare("SELECT status FROM task_submissions WHERE id=? AND parent_id=?").bind(review[1], a.id).first();
            return fail("NOT_FOUND", prior ? (prior.status === "approved" ? "该提交已通过" : "该提交已驳回") : "待审核任务不存在", 404);
        }
        const makeup = await env.DB.prepare("SELECT g.makeup,r.question,r.answer FROM growth_submissions g LEFT JOIN growth_queries r ON r.submission=g.submission AND r.parent_id=g.parent_id WHERE g.parent_id=? AND g.submission=? AND g.makeup=1").bind(a.id,sub.id).first();
        if(makeup && !input.approved && !String(input.note||"").trim())return fail("REASON","请说明补报未通过的原因");
        if(makeup?.question && !makeup.answer && input.approved)return fail("WAIT","请等待孩子补充说明");
        const status = input.approved ? "approved" : "rejected";
        if (status === "approved") {
            const existing = await env.DB.prepare("SELECT id FROM point_ledger WHERE source_type='task' AND source_id=?").bind(sub.id).first();
            if (existing) return fail("DUPLICATE_LEDGER", "该任务已审核通过，不能重复记账", 409);
        }
        const standards = status === "approved" && sub.grading_mode === "completion" ? completionStandards(sub) : [];
        const selectedStandard = standards.find((item) => item.label === String(input.completionLabel || input.completion_label || ""));
        if (status === "approved" && sub.grading_mode === "completion" && !selectedStandard) {
            return fail("BAD_REQUEST", "该任务需要在家长待办中选择完成程度标准", 400);
        }
        const awardedPoints = selectedStandard ? selectedStandard.points : Number(sub.points);
        const reviewNote = selectedStandard ? `任务审核通过：${selectedStandard.label}` : "任务审核通过";
        let bonusResult = null;
        await env.DB.transaction(async () => {
            const now = nowIso();
            await env.DB.prepare("UPDATE task_submissions SET status=?, reviewed_at=?, review_note=?, approved_points=? WHERE id=? AND status='pending'")
                .bind(status, now, input.note || "", status === "approved" ? awardedPoints : null, sub.id).run();
            if (status === "approved") {
                await env.DB.prepare("INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note, actor_type, actor_id, actor_label_snapshot, created_at) VALUES (?, ?, ?, ?, 'task', ?, ?, ?, ?, ?, ?, ?)")
                    .bind(id(), sub.child_id, a.id, signedPoints(sub.point_type, awardedPoints), sub.id, sub.period_key, reviewNote, audit.type, audit.id, audit.label, now).run();
                bonusResult = await awardTaskSetBonusIfReady(env, { ...sub, parent_id: a.id }, audit);
                await reverseRequiredPenalty(env, { ...sub, parent_id: a.id }, audit);
                await approvedGrowth(env, sub);
            } else await reopenGrowth(env, sub);
            await env.DB.prepare("UPDATE notifications SET read_at=? WHERE recipient_type='user' AND recipient_id=? AND related_type='task_submission' AND related_id=? AND read_at IS NULL")
                .bind(now, a.id, sub.id).run();
        });
        if (status === "approved") await recalcAchievements(env, a.id, sub.child_id);
        await notify(env, {
            recipientType: "child",
            recipientId: sub.child_id,
            actorType: audit.type,
            actorId: audit.id || a.id,
            actorLabel: audit.label,
            title: status === "approved" ? "任务审核通过" : "任务被驳回",
            body: status === "approved"
                ? (selectedStandard ? `家长已按「${selectedStandard.label}」通过你的任务，获得 +${awardedPoints} 积分。` : `家长已通过你的任务「${sub.title}」，获得 +${awardedPoints} 积分。`)
                : `「${sub.title}」${input.note || "家长驳回了这次任务提交。"}`,
            eventType: status === "approved" ? "task_approved" : "task_rejected",
            relatedType: "task_submission",
            relatedId: sub.id
        });
        return ok({ approved: status === "approved", awardedPoints: status === "approved" ? awardedPoints : 0, bonusAwarded: bonusResult?.bonusPoints || 0 });
    }
    const redemptionAction = path.match(/^\/reward-redemptions\/([^/]+)\/(redeem|cancel)$/);
    if (redemptionAction && method === "PATCH") {
        const a = requireRole(actor, ["parent", "parent_delegate"]);
        const audit = actorAudit(a);
        const redemption = await env.DB.prepare("SELECT rr.*, r.cost_points, r.redeem_weekdays FROM reward_redemptions rr JOIN rewards r ON r.id=rr.reward_id WHERE rr.id=? AND rr.parent_id=? AND rr.status='pending'")
            .bind(redemptionAction[1], a.id).first();
        if (!redemption) return fail("NOT_FOUND", "待处理兑换不存在", 404);
        if (redemptionAction[2] === "redeem") {
            const offset = await timezoneOffsetMinutes(env);
            if (!isWeekdayAllowed(redemption.redeem_weekdays, undefined, offset)) {
                return fail("REDEEM_WEEKDAY_BLOCKED", "今天不是该奖励允许核销的周几", 409);
            }
            await env.DB.prepare("UPDATE reward_redemptions SET status='redeemed', redeemed_at=? WHERE id=? AND status='pending'").bind(nowIso(), redemption.id).run();
        } else {
            const existingCancel = await env.DB.prepare("SELECT id FROM point_ledger WHERE source_type='reward_cancel' AND source_id=?").bind(redemption.id).first();
            if (existingCancel) return fail("DUPLICATE_LEDGER", "该兑换已取消，不能重复退分", 409);
            const refundPoints = await redemptionChargedPoints(env, redemption);
            const now = nowIso();
            await env.DB.batch([
                env.DB.prepare("UPDATE reward_redemptions SET status='cancelled', cancelled_at=? WHERE id=? AND status='pending'").bind(now, redemption.id),
                env.DB.prepare("INSERT INTO point_ledger (id, child_id, parent_id, amount, source_type, source_id, period_key, note, actor_type, actor_id, actor_label_snapshot, created_at) VALUES (?, ?, ?, ?, 'reward_cancel', ?, ?, ?, ?, ?, ?, ?)")
                    .bind(id(), redemption.child_id, a.id, refundPoints, redemption.id, redemption.period_key, "取消兑换退回", audit.type, audit.id, audit.label, now)
            ]);
            await recalcAchievements(env, a.id, redemption.child_id);
        }
        await notify(env, {
            recipientType: "child",
            recipientId: redemption.child_id,
            actorType: audit.type,
            actorId: audit.id || a.id,
            actorLabel: audit.label,
            title: redemptionAction[2] === "redeem" ? "奖励已核销" : "奖励兑换已取消",
            body: redemptionAction[2] === "redeem" ? "家长已核销你的奖励兑换。" : "家长取消了奖励兑换，积分已退回。",
            eventType: redemptionAction[2] === "redeem" ? "reward_redeemed" : "reward_cancelled",
            relatedType: "reward_redemption",
            relatedId: redemption.id
        });
        await env.DB.prepare("UPDATE notifications SET read_at=? WHERE recipient_type='user' AND recipient_id=? AND related_type='reward_redemption' AND related_id=? AND read_at IS NULL")
            .bind(nowIso(), a.id, redemption.id).run();
        return ok(true);
    }
    return null;
}
