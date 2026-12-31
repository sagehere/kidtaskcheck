import {
    ensureAchievementSchema,
    ensureCategorySchema,
    ensureFeedbackSchema,
    ensureRequiredTaskSchema,
    ensureRewardOnceSchema,
    fail,
    id,
    listConfig,
    normalizeAchievementInput,
    normalizeFeedbackConfig,
    normalizeRewardConfig,
    normalizeTaskConfig,
    nowIso,
    replaceAssignees,
    replaceRewardAchievementRequirement,
    replaceRewardPrerequisites,
    weekdayJson
} from "../utils.js";
import { ensureTaskSetSchema, taskSetWindowInput } from "./task-sets.js";

export async function exportFamilyConfig(env, parentId) {
    const config = await listConfig(env, parentId);
    const categoryNames = new Map(config.categories.map((category) => [category.id, category.name]));
    const taskNames = new Map(config.tasks.map((task) => [task.id, task.title]));
    const children = (await env.DB.prepare("SELECT id, display_name FROM children WHERE parent_id=? AND deleted_at IS NULL")
        .bind(parentId)
        .all()).results;
    const childNames = new Map(children.map((child) => [child.id, child.display_name]));
    const assigneeNames = (item) => (item.assignees || []).map((childId) => childNames.get(childId)).filter(Boolean);
    return {
        version: 6,
        exportedAt: nowIso(),
        categories: config.categories.map((item) => ({
            name: item.name,
            icon_type: "emoji",
            icon_value: item.icon_value,
            is_system: item.is_system
        })),
        tasks: config.tasks.map((item) => ({
            is_active: item.is_active,
            ref: item.id,
            grading_mode: item.grading_mode,
            completion_standards_json: item.completion_standards_json,
            title: item.title,
            description: item.description,
            category_name: categoryNames.get(item.category_id) || "",
            period: item.period,
            points: item.points,
            limit_count: item.limit_count,
            enabled_weekdays: item.enabled_weekdays,
            is_required: item.is_required,
            required_count: item.required_count,
            required_penalty_points: item.required_penalty_points,
            submission_deadline: item.submissionDeadline,
            assignee_names: assigneeNames(item),
            icon_type: "emoji",
            icon_value: item.icon_value
        })),
        taskSets: (config.taskSets || []).map((item) => ({
            title: item.title,
            description: item.description,
            icon_type: "emoji",
            icon_value: item.icon_value,
            is_active: item.is_active,
            window_type: item.windowType || item.window_type || "daily",
            bonus_points: Number(item.bonusPoints ?? item.bonus_points ?? 0),
            members: (item.members || []).map((member) => ({
                task_ref: member.task_id,
                title: member.title,
                period: config.tasks.find((task) => task.id === member.task_id)?.period || "daily"
            }))
        })),
        rewards: config.rewards.map((item) => ({
            is_active: item.is_active,
            title: item.title,
            description: item.description,
            cost_points: item.cost_points,
            stock: item.stock,
            limit_period: item.limit_period,
            limit_count: item.limit_count,
            redeem_weekdays: item.redeem_weekdays,
            prerequisites: (item.prerequisites || []).map((prerequisite) => ({
                required_count: prerequisite.required_count,
                task_ref: prerequisite.task_id,
                task_period: config.tasks.find((task) => task.id === prerequisite.task_id)?.period,
                task_title: taskNames.get(prerequisite.task_id) || prerequisite.title || ""
            })),
            required_achievement_title: item.requiredAchievementTitle,
            assignee_names: assigneeNames(item),
            icon_type: "emoji",
            icon_value: item.icon_value
        })),
        achievements: config.achievements.map((item) => ({
            is_active: item.is_active,
            title: item.title,
            description: item.description,
            metric: item.metric,
            rule_type: item.rule_type,
            threshold: item.threshold,
            window_type: item.window_type,
            window_start: item.window_start,
            window_end: item.window_end,
            target_task_ref: item.target_task_id || null,
            target_task_period: item.target_task_id ? (config.tasks.find((task) => task.id === item.target_task_id)?.period || null) : null,
            target_task_title: item.target_task_id ? (taskNames.get(item.target_task_id) || "") : "",
            target_category_name: item.target_category_id ? (categoryNames.get(item.target_category_id) || "") : "",
            icon_type: "emoji",
            icon_value: item.icon_value
        })),
        feedbackTemplates: config.feedbackTemplates.map((item) => ({
            is_active: item.is_active,
            kind: item.kind,
            title: item.title,
            description: item.description,
            points: item.points,
            icon_type: "emoji",
            icon_value: item.icon_value
        }))
    };
}

export async function importConfig(env, parentId, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw fail("BAD_REQUEST", "导入配置格式无效", 400);
    }
    const rawTasks = Array.isArray(input.tasks) ? input.tasks : [];
    const rawTaskSets = Array.isArray(input.taskSets) ? input.taskSets : [];
    const rawRewards = Array.isArray(input.rewards) ? input.rewards : [];
    const rawAchievements = Array.isArray(input.achievements) ? input.achievements : [];
    const rawFeedback = Array.isArray(input.feedbackTemplates || input.feedback_templates)
        ? (input.feedbackTemplates || input.feedback_templates)
        : [];
    const rawCategories = Array.isArray(input.categories) ? input.categories : [];

    // Validate every item before entering the overwrite transaction.
    for (const item of rawTasks) normalizeTaskConfig(item);
    for (const item of rawRewards) normalizeRewardConfig(item);
    for (const item of rawFeedback) normalizeFeedbackConfig(item);

    await Promise.all([
        ensureCategorySchema(env),
        ensureRewardOnceSchema(env),
        ensureRequiredTaskSchema(env),
        ensureTaskSetSchema(env),
        ensureAchievementSchema(env),
        ensureFeedbackSchema(env)
    ]);

    return env.DB.transaction(async () => {
        const now = nowIso();
        const stats = {
            categories: { created: 0, skipped: 0 },
            tasks: { created: 0, skipped: 0 },
            taskSets: { created: 0, skipped: 0 },
            rewards: { created: 0, skipped: 0 },
            achievements: { created: 0, skipped: 0 },
            feedbackTemplates: { created: 0, skipped: 0 },
            ignoredAssignments: 0,
            warnings: []
        };
        if (Number(input.version || 0) < 5) {
            stats.warnings.push("旧格式可能缺少启停状态或给分档位；缺省按启用、固定给分导入");
        }

        const children = (await env.DB.prepare("SELECT id, display_name FROM children WHERE parent_id=? AND deleted_at IS NULL").bind(parentId).all()).results;
        const childMap = new Map(children.map((child) => [child.display_name, child.id]));

        // Overwrite current editable configuration atomically while preserving children & historical records.
        await env.DB.prepare("UPDATE tasks SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND deleted_at IS NULL").bind(now, now, parentId).run();
        await env.DB.prepare("UPDATE task_sets SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND deleted_at IS NULL").bind(now, now, parentId).run();
        await env.DB.prepare("UPDATE rewards SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND deleted_at IS NULL").bind(now, now, parentId).run();
        await env.DB.prepare("UPDATE achievements SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND deleted_at IS NULL").bind(now, now, parentId).run();
        await env.DB.prepare("UPDATE feedback_templates SET deleted_at=?, is_active=0, updated_at=? WHERE parent_id=? AND deleted_at IS NULL").bind(now, now, parentId).run();
        await env.DB.prepare("UPDATE task_categories SET is_active=0 WHERE owner_id=? AND is_system=0 AND is_active=1").bind(parentId).run();

        const systemRows = (await env.DB.prepare("SELECT id, name FROM task_categories WHERE is_system=1 AND is_active=1").all()).results;
        const categoryMap = new Map(systemRows.map((row) => [row.name, row.id]));
        for (const item of rawCategories) {
            const name = String(item.name || "").trim();
            if (!name || categoryMap.has(name)) {
                stats.categories.skipped += 1;
                continue;
            }
            const categoryId = id();
            await env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value, is_system, is_active) VALUES (?, ?, ?, 'emoji', ?, 0, 1)")
                .bind(categoryId, parentId, name, item.icon_value || item.iconValue || "⭐")
                .run();
            categoryMap.set(name, categoryId);
            stats.categories.created += 1;
        }
        const fallbackCategoryId = categoryMap.values().next().value;

        const createdTasks = [];
        const sourceMap = new Map();
        for (const item of rawTasks) {
            const title = String(item.title || "").trim();
            const categoryName = item.category_name || item.categoryName || "";
            const categoryId = categoryMap.get(categoryName) || fallbackCategoryId;
            if (!categoryId) throw fail("IMPORT_REFERENCE", `任务“${title}”：分类不存在`, 400);
            const normalized = normalizeTaskConfig(item);
            const taskId = id();
            const isActive = Number(item.is_active ?? item.isActive ?? 1) === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO tasks
(id, parent_id, category_id, title, description, period, point_type, points, icon_type, icon_value, limit_count, enabled_weekdays, is_active, is_required, required_count, required_penalty_points, required_remedy_enabled, required_remedy_condition, required_remedy_points, required_remedy_deadline_hours, grading_mode, completion_standards_json, submission_deadline_json)
VALUES (?, ?, ?, ?, ?, ?, 'earn', ?, 'emoji', ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 24, ?, ?, ?)`)
                .bind(
                    taskId, parentId, categoryId, title, item.description || "", normalized.period,
                    Number(item.points || 0), item.icon_value || item.iconValue || "✅",
                    normalized.limitCount, weekdayJson(item.enabledWeekdays || item.enabled_weekdays),
                    isActive, normalized.isRequired, normalized.requiredCount, normalized.requiredPenaltyPoints,
                    normalized.gradingMode, JSON.stringify(normalized.completionStandards), JSON.stringify(normalized.submissionDeadline)
                ).run();
            const requestedNames = item.assignee_names || item.assigneeNames || [];
            stats.ignoredAssignments += requestedNames.filter((name) => !childMap.has(name)).length;
            await replaceAssignees(env, parentId, "task_assignees", "task_id", taskId, requestedNames.map((name) => childMap.get(name)).filter(Boolean));
            const ref = item.ref || item.id;
            if (ref) {
                if (sourceMap.has(ref)) throw fail("IMPORT_REFERENCE", `重复的文件任务引用：${ref}`, 400);
                sourceMap.set(ref, taskId);
            }
            createdTasks.push({ id: taskId, title, period: normalized.period });
            stats.tasks.created += 1;
        }

        const resolveTask = (ref, title, period, label) => {
            if (ref && sourceMap.has(ref)) return sourceMap.get(ref);
            if (title) {
                const candidates = createdTasks.filter((task) => task.title === title && (!period || task.period === period));
                if (candidates.length === 1) return candidates[0].id;
                throw fail("IMPORT_REFERENCE", `${label}：任务“${title}”${candidates.length ? "存在同名歧义" : "不存在"}`, 400);
            }
            throw fail("IMPORT_REFERENCE", `${label}：无法解析任务引用`, 400);
        };

        const occupiedTaskIds = new Set();
        for (const item of rawTaskSets) {
            const title = String(item.title || "").trim();
            if (!title) { stats.taskSets.skipped += 1; continue; }
            const memberEntries = Array.isArray(item.members) ? item.members : [];
            const taskIds = memberEntries.map((member) =>
                resolveTask(member.task_ref || member.task_id, member.title, member.period, `任务集“${title}”`)
            );
            if (taskIds.length < 1 || new Set(taskIds).size !== taskIds.length) {
                throw fail("IMPORT_CONFIG", `任务集“${title}”：成员数量无效或重复`, 400);
            }
            if (taskIds.some((tid) => occupiedTaskIds.has(tid))) {
                throw fail("IMPORT_CONFIG", `任务集“${title}”：成员已属于其他任务集`, 400);
            }
            const members = taskIds.map((tid) => createdTasks.find((t) => t.id === tid));
            const periods = members.map((m) => m.period);
            const inferred = periods.includes("monthly") ? "monthly" : periods.includes("weekly") ? "weekly" : "daily";
            const windowCfg = taskSetWindowInput({ ...item, windowType: item.windowType ?? item.window_type ?? inferred }, members);
            if (windowCfg.error) throw fail("IMPORT_CONFIG", `任务集“${title}”：${windowCfg.error}`, 400);
            const taskSetId = id();
            const isActive = Number(item.is_active ?? item.isActive ?? 1) === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO task_sets
(id, parent_id, title, description, icon_type, icon_value, is_active, settlement_mode, window_type, bonus_points, window_weekdays)
VALUES (?, ?, ?, ?, 'emoji', ?, ?, 'window', ?, ?, '[0,1,2,3,4,5,6]')`)
                .bind(taskSetId, parentId, title, item.description || "", item.icon_value || item.iconValue || "🧩", isActive, windowCfg.windowType, windowCfg.bonusPoints)
                .run();
            for (let idx = 0; idx < taskIds.length; idx++) {
                await env.DB.prepare("INSERT INTO task_set_members (task_set_id, task_id, sort_order) VALUES (?, ?, ?)").bind(taskSetId, taskIds[idx], idx).run();
                occupiedTaskIds.add(taskIds[idx]);
            }
            stats.taskSets.created += 1;
        }

        const achievementByTitle = new Map();
        for (const item of rawAchievements) {
            const title = String(item.title || "").trim();
            if (!title) { stats.achievements.skipped += 1; continue; }
            const targetCategoryName = item.target_category_name || item.targetCategoryName || "";
            if (targetCategoryName && !categoryMap.has(targetCategoryName)) {
                throw fail("IMPORT_REFERENCE", `成就“${title}”：指定分类不存在`, 400);
            }
            const hasTargetTask = Boolean(item.target_task_ref || item.target_task_id || item.targetTaskId || item.target_task_title || item.targetTaskTitle);
            const rule = normalizeAchievementInput({
                ...item,
                targetTaskId: hasTargetTask
                    ? resolveTask(item.target_task_ref || item.target_task_id || item.targetTaskId, item.target_task_title || item.targetTaskTitle, item.target_task_period, `成就“${title}”`)
                    : null,
                targetCategoryId: targetCategoryName ? categoryMap.get(targetCategoryName) : null
            });
            const achievementId = id();
            const isActive = Number(item.is_active ?? item.isActive ?? 1) === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO achievements
(id, parent_id, title, description, metric, threshold, icon_type, icon_value, rule_type, window_type, window_start, window_end, target_task_id, target_category_id, unlock_reward_id, is_active)
VALUES (?, ?, ?, ?, ?, ?, 'emoji', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
                .bind(achievementId, parentId, title, item.description || "", rule.metric, rule.threshold, item.icon_value || item.iconValue || "🏅", rule.ruleType, rule.windowType, rule.windowStart, rule.windowEnd, rule.targetTaskId, rule.targetCategoryId, isActive)
                .run();
            const list = achievementByTitle.get(title) || [];
            list.push(achievementId);
            achievementByTitle.set(title, list);
            stats.achievements.created += 1;
        }

        for (const item of rawRewards) {
            const normalized = normalizeRewardConfig(item);
            const title = normalized.title;
            const rewardId = id();
            const isActive = Number(item.is_active ?? item.isActive ?? 1) === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO rewards
(id, parent_id, title, description, cost_points, stock, limit_period, limit_count, redeem_weekdays, icon_type, icon_value, is_active)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'emoji', ?, ?)`)
                .bind(rewardId, parentId, title, item.description || "", normalized.costPoints, normalized.stock, normalized.limitPeriod, normalized.limitCount, weekdayJson(item.redeemWeekdays || item.redeem_weekdays), item.icon_value || item.iconValue || "🎁", isActive)
                .run();
            const requestedNames = item.assignee_names || item.assigneeNames || [];
            stats.ignoredAssignments += requestedNames.filter((name) => !childMap.has(name)).length;
            await replaceAssignees(env, parentId, "reward_assignees", "reward_id", rewardId, requestedNames.map((name) => childMap.get(name)).filter(Boolean));
            const prerequisites = (item.prerequisites || []).map((p) => ({
                required_count: p.required_count ?? p.requiredCount,
                task_id: resolveTask(p.task_ref || p.task_id || p.taskId, p.task_title || p.taskTitle, p.task_period, `奖励“${title}”前置条件`)
            }));
            await replaceRewardPrerequisites(env, parentId, rewardId, prerequisites);
            const reqAchTitle = item.required_achievement_title || item.requiredAchievementTitle;
            if (reqAchTitle) {
                const matches = achievementByTitle.get(reqAchTitle) || [];
                if (matches.length !== 1) throw fail("IMPORT_REFERENCE", `前置成就不存在或同名歧义：${reqAchTitle}`, 400);
                await replaceRewardAchievementRequirement(env, parentId, rewardId, matches[0]);
            }
            stats.rewards.created += 1;
        }

        for (const item of rawFeedback) {
            const normalized = normalizeFeedbackConfig(item);
            const isActive = Number(item.is_active ?? item.isActive ?? 1) === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO feedback_templates
(id, parent_id, kind, title, description, points, icon_type, icon_value, is_active, is_remediable, remedy_condition, remedy_points, remedy_deadline_hours)
VALUES (?, ?, ?, ?, ?, ?, 'emoji', ?, ?, 0, '', 0, 24)`)
                .bind(id(), parentId, normalized.kind, normalized.title, item.description || "", normalized.points, item.icon_value || item.iconValue || (normalized.kind === "praise" ? "✨" : "⚠️"), isActive)
                .run();
            stats.feedbackTemplates.created += 1;
        }

        return stats;
    });
}

export async function clearCurrentConfig(env, parentId) {
    const current = await listConfig(env, parentId);
    const cleared = {
        categories: current.categories.filter((item) => Number(item.is_system || 0) === 0).length,
        tasks: current.tasks.length,
        taskSets: (current.taskSets || []).length,
        rewards: current.rewards.length,
        achievements: current.achievements.length,
        feedbackTemplates: current.feedbackTemplates.length
    };
    await importConfig(env, parentId, {
        version: 6,
        categories: [],
        tasks: [],
        taskSets: [],
        rewards: [],
        achievements: [],
        feedbackTemplates: []
    });
    return cleared;
}
