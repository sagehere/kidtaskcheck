# FEATURE_INDEX

最近更新：2026-12-30

历史审计背景见 [BUSINESS_AUDIT](BUSINESS_AUDIT.md)。下面的“注意事项”描述当前目标约束与维护入口。

本文件按“用户可感知功能”组织维护入口。P0 是默认必须读取文件；P1 是实现跨界或需要上下文时再读；P2 是 schema、测试、部署或高风险排查时谨慎读取。

> **2026-12-30 架构加固与业务精简总览**
> - **已移除模块**：管理员图库（`/admin/gallery-images`）、配置组（`/config-groups*`）、Web Push / Webhook / 只读事件接口（`/parent/delivery*`、`/api/events`、`public/parent-push.js`）、多孩轮值（`/tasks/rotation`）、AI 任务草稿（`/parent/task-drafts`、`/tasks/batch`）、打印清单图与日程表绘图（`print-checklist-image`、`schedule-image`）、家庭合作目标（`family_goals`）、今日批量免扣（`/tasks/daily-exemptions`）、冻结积分与补救状态机（`/feedback-events/:id/remedy`、`/task-required-penalties/:ledgerId/remedy`）、旧逐轮/指定日期任务集与待决定流程（`/task-set-settlements/:id/resolve`）、昨日回顾 HTTP 423 写拦截与强制倒计时、兼容冗余接口 `/dashboard/child-summary`。
> - **前端模块化**：`src/ParentApp.tsx` 拆分为 `src/parent/{shared,TodayPanels,FamilyPanels,RulesPanels,ReportsPanels,SettingsPanels}.tsx`；`EmojiSelect` 改为使用 `src/lib/emojiData.ts`（34 KB 精简目录）；`ChildApp` 隔离 `DeadlineCountdown` 消除每秒全局重渲染；`App.tsx` 增加全局 `AppErrorBoundary`。
> - **后端模块化与安全加固**：抽出 `server/api/lib/{security,task-sets,config-port,reports}.js`；`sessions.token` 存 SHA-256 哈希；密码最低 6 位且恒定时间比对；支持 `DATA_ENCRYPTION_KEY` AES-256-GCM 加密 AI API Key；强化 SSRF 防护与 `TRUST_PROXY` 限流校验；`domain.ts` 通过 `scripts/sync-domain.mjs` 单源生成 `domain.js`。

## UI 体验设计

- 功能说明：三个角色应用共用响应式导航 Shell；桌面宽屏使用侧栏、平板使用图标轨道、手机使用底部导航。家长端分为今日、家庭、规则、报告、设置；管理员端分为总览、账号、系统、日志（已移除图库）；孩子端保留今日、奖励、伙伴和仓库，停用伙伴时只显示三个入口。
- P0：`src/components/Shell.tsx`、`src/styles.css`、`src/ParentApp.tsx`、`src/parent/*`、`src/ChildApp.tsx`、`src/AdminApp.tsx`
- 修改注意事项：孩子仓库按需加载；家长 AI 草稿只在设置页初始化，不被轮询覆盖；移动端底部导航为内容预留安全区；规则页默认展示现有启用配置，新增表单按需展开；首屏仅加载待办所需数据，规则与设置进入对应工作区时按需加载。
- 最近更新时间：2026-12-30

## 1. 登录、会话与角色入口

- 功能说明：用户登录、退出、获取当前身份，并按 admin/parent/parent_delegate/child 进入对应页面。
- 用户入口：登录页、右上角退出、应用首次加载。
- P0：`src/App.tsx`、`src/api/client.ts`、`server/api/routes/auth.js`、`server/api/router.mjs`、`server/api/lib/security.js`
- P1：`server/api/utils.js`、`src/components/Shell.tsx`、`src/types/api.ts`
- P2：`migrations/0001_initial.sql`、`migrations/0049_business_simplification.sql`、`tests/api.test.ts`、`tests/security-hardening.test.ts`
- 主要调用链：`App Login.submit` -> `api("/auth/login")` -> `handleApiRequest` -> `handleAuthRoutes`; `App.loadMe` -> `/auth/me`; `Shell.logout` -> `/auth/logout`
- 相关状态：`sessions`（`token` 存 SHA-256 哈希）、`login_attempts`、`users.status`、`users.role`
- 相关接口：`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`
- 修改注意事项：密码最低 6 位，验证使用恒定时间比对；修改/重置密码吊销该用户所有旧会话；登录限流仅在 `TRUST_PROXY=true` 时信任 `X-Forwarded-For` 等代理头，否则固定读取 `req.socket.remoteAddress`；`login_attempts` 在 0049 迁移重建主键防同毫秒冲突；会话默认 180 天，支持“记住我”长期滚动会话；生产模式拒绝默认弱密码；所有 JSON API 强制 `Cache-Control: no-store`，`findActiveSession` 兼容多同名 `session` Cookie 并以 `datetime(expires_at)` 比较；前端区分连接异常与未登录并在登录后即时校验会话 Cookie。
- 最近更新时间：2027-01-01

## 2. 管理员后台

- 功能说明：管理员管理家长账号、系统时区、系统错误日志、维护统计、AI 队列健康度和管理员自身资料（已移除图库模块）。
- 用户入口：管理员登录后的后台页面。
- P0：`src/AdminApp.tsx`、`server/api/routes/admin.js`、`server/api/utils.js`
- P1：`src/types/api.ts`、`src/components/UI.tsx`、`server/api/router.mjs`
- P2：`migrations/0001_initial.sql`、`migrations/0018_system_error_logs_and_ai_queue_controls.sql`、`tests/api.test.ts`
- 主要调用链：`AdminApp.load` -> `/admin/users`、`/admin/system-settings`、`/admin/system-error-logs`、`/admin/maintenance-stats` -> `handleAdminRoutes`
- 相关状态：`users`、`system_settings.timezone_offset_minutes`、`system_settings.cleanup_last_*`、`system_error_logs`、AI job tables
- 相关接口：`GET/POST /api/admin/users`、`PATCH/DELETE /api/admin/users/:id`、`PATCH /api/admin/profile`、`GET/PATCH /api/admin/system-settings`、`GET /api/admin/maintenance-stats`、`GET/POST /api/admin/system-error-logs`
- 修改注意事项：删除家长是归档/停用而非硬删，且同时阻断所属孩子与协管会话；时区影响报表和 scheduled AI；维护统计只读展示最近清理数量、AI 队列积压和 7 天失败率。
- 最近更新时间：2026-12-30

## 3. 家长待办审核

- 功能说明：家长审核孩子提交的任务、核销或取消奖励兑换、确认孩子求助，并从站内通知中心快捷处理。
- 用户入口：家长首页“今日”标签、站内通知中心快捷操作。
- P0：`src/parent/TodayPanels.tsx`、`src/components/Shell.tsx`、`server/api/routes/parent.js`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`server/api/lib/task-sets.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0003_notifications.sql`、`migrations/0013_concurrency_idempotency.sql`、`tests/concurrency.test.ts`、`tests/notifications.test.ts`
- 主要调用链：`ParentApp.review`/`Shell.quickAction` -> `/task-submissions/:id/review`; `ParentApp.finishRedemption`/`Shell.quickAction` -> `/reward-redemptions/:id/redeem|cancel`; `PATCH /tasks/help/:id`；空闲轮询仅刷新 `/dashboard/parent`。
- 相关状态：`task_submissions`、`reward_redemptions`、`point_ledger`、`notifications`、`child_help_requests`
- 相关接口：`GET/PATCH /api/task-submissions/:id/review`、`PATCH /api/reward-redemptions/:id/redeem`、`PATCH /api/reward-redemptions/:id/cancel`、`PATCH /api/tasks/help/:id`、`GET /api/dashboard/parent`
- 修改注意事项：审核和兑换需事务与幂等保护；审核通过后**立即**发放基础任务积分，若所属任务集在当前周期集齐全部成员则同步发放一次性 `bonus_points`；积分余额只从 `point_ledger` 汇总；`grading_mode=completion` 的任务审核必须从家长待办选择档位，不能走通知中心无档位快捷通过；必做任务跨周期审核通过达标时退回实际 `penalty_points`。
- 最近更新时间：2026-12-30

## 4. 孩子账号、协同管理、起步向导与家长资料

- 功能说明：家长创建/编辑/归档孩子账号，设置孩子 AI/demographic 字段和昨日表现回顾开关，维护协同管理账号和操作称谓；支持新家庭起步向导与追加起步模板。
- 用户入口：家长“今日”起步向导、“家庭/设置”相关区域。
- P0：`src/parent/FamilyPanels.tsx`、`src/parent/SettingsPanels.tsx`、`src/parent/TodayPanels.tsx`、`server/api/routes/parent.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/App.tsx`、`src/components/Shell.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0011_ai_service_and_child_fields.sql`、`migrations/0020_parent_delegates_operator_cartoon_jobs.sql`、`migrations/0034_child_daily_review_settings.sql`、`tests/api.test.ts`、`tests/benchmark-features.test.ts`
- 相关接口：`GET/POST /api/children`、`PATCH/DELETE /api/children/:id`、`GET/POST /api/parent/delegates`、`PATCH/DELETE /api/parent/delegates/:id`、`PATCH /api/parent/profile`、`POST /api/parent/starter`
- 修改注意事项：跨家庭查询必须 SQL 层过滤 `parent_id`；协同账号以所属家长 ID 访问家庭业务；`/parent/delegates` 仅主家长可用；密码最低 6 位；昨日回顾仅保留开关配置（无阅读秒数倒计时或 423 拦截）。
- 最近更新时间：2026-12-30

## 5. 任务与分类配置

- 功能说明：家长维护任务分类、任务规则、分配孩子、周期限制、星期限制、展示图标和按完成程度给分标准。支持可选提交截止时间（家长可在待处理页按孩子和任务解除/撤销当前周期截止）以及必做任务配置（未达标由后端幂等直接扣分，无冻结/补救；家长可在今日页为当前周期单项豁免或撤销豁免）。
- 用户入口：家长“规则”页任务配置、新建任务及任务分类设置弹窗。
- P0：`src/parent/RulesPanels.tsx`、`server/api/routes/parent.js`、`src/lib/domain.ts`、`src/lib/domain.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/components/EmojiSelect.tsx`、`src/lib/emojiData.ts`
- P2：`migrations/0001_initial.sql`、`migrations/0022_required_tasks.sql`、`migrations/0031_task_submission_deadlines.sql`、`migrations/0032_task_submission_deadline_exemptions.sql`、`tests/domain.test.ts`、`tests/api.test.ts`、`tests/ledger.test.ts`
- 相关接口：`GET/POST /api/task-categories`、`PATCH/DELETE /api/task-categories/:id`、`GET/POST /api/tasks`、`PATCH/DELETE /api/tasks/:id`、`POST /api/task-submissions`、`POST/DELETE /api/tasks/:id/submission-deadline-exemptions`、`POST/DELETE /api/tasks/:id/required-penalty-exemptions`
- 修改注意事项：`domain.ts` 与 `domain.js` 通过 `npm run sync:domain` 单源同步，CI 通过 `npm run check:domain` 强检；必做扣分最多扣到可用积分 0 且不冻结，晚审核达标时退回实际扣分；当前周期豁免复用 `task_required_penalties` 写入 0 分记录；Emoji 目录由 `scripts/build-emoji-data.mjs` 生成为精简模块并在弹窗打开时懒加载。
- 最近更新时间：2026-12-30

## 6. 奖励、兑换、仓库与退款

- 功能说明：家长维护奖励和兑换规则，孩子兑换奖励，家长核销/取消/退款，孩子查看或清理仓库；仓库含奖励与隐藏成就两个标签。
- 用户入口：家长奖励配置、家长待办、孩子奖励/仓库页面。
- P0：`src/parent/RulesPanels.tsx`、`src/parent/TodayPanels.tsx`、`src/ChildApp.tsx`、`server/api/routes/parent.js`、`server/api/routes/child.js`
- P1：`server/api/routes/shared.js`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0001_initial.sql`、`migrations/0004_reward_once_period.sql`、`migrations/0009_weekdays_rewards_warehouse.sql`、`migrations/0010_retention_reports_feedback_recall.sql`、`tests/ledger.test.ts`、`tests/api.test.ts`
- 相关接口：`GET/POST /api/rewards`、`PATCH/DELETE /api/rewards/:id`、`POST /api/reward-redemptions`、`PATCH /api/reward-redemptions/:id/redeem|cancel|refund`、`GET /api/warehouse`、`PATCH /api/warehouse/clear-redeemed`、`GET /api/warehouse/achievements`
- 修改注意事项：兑换记录实际扣分 `charged_points`，取消/退款严格按实际扣分返还，无法核实的历史扣分拒绝猜测；库存按整个家庭原子校验；奖励前置任务与成就锁批量查询。
- 最近更新时间：2026-12-30

## 7. 成就规则

- 功能说明：家长维护成就、解锁规则、目标任务/分类/时间窗口和成就关联奖励；孩子成就墙最多展示 3 个称号，可在仓库中隐藏/替换。
- 用户入口：家长“规则”页中的成就表单，孩子端成就展示与仓库成就标签。
- P0：`src/parent/RulesPanels.tsx`、`server/api/routes/parent.js`、`src/lib/appHelpers.ts`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0006_achievement_rules.sql`、`migrations/0007_achievement_category_rules.sql`、`tests/api.test.ts`
- 相关接口：`GET/POST /api/achievements`、`PATCH/DELETE /api/achievements/:id`、`PATCH /api/child-achievements/:achievementId/visibility`
- 修改注意事项：成就墙展示上限 3 个在事务内强制校验；不从不完整历史归档反推“无批评”成就，既有成就不撤销。
- 最近更新时间：2026-12-30

## 8. 表扬批评与反馈召回

- 功能说明：家长维护反馈模板，对孩子记录表扬/批评，支持召回（已移除冻结积分与可补救批评状态机，批评扣分立即生效，召回即返还积分）。
- 用户入口：家长“规则”页中的反馈模板、“今日”页表扬与批评、孩子管理中的反馈记录入口。
- P0：`src/parent/RulesPanels.tsx`、`src/parent/TodayPanels.tsx`、`server/api/routes/parent.js`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0005_feedback_templates_and_timezone.sql`、`migrations/0010_retention_reports_feedback_recall.sql`、`migrations/0049_business_simplification.sql`、`tests/ledger.test.ts`
- 相关接口：`GET/POST /api/feedback-templates`、`PATCH/DELETE /api/feedback-templates/:id`、`GET/POST /api/children/:id/feedback-events`、`PATCH /api/feedback-events/:id/recall`
- 修改注意事项：迁移 0049 将历史仍处于冻结状态的账本记录统一结算为 `settled`；召回保留审计语义，弹窗候选列表保持内部滚动。
- 最近更新时间：2026-12-30

## 9. 跨日期请假（一步直达）

- 功能说明：家长在“今日 → 请假与撤销”直接为指定孩子设置连续请假日期范围或撤销已请假日期（移除了冗余的两步预览确认），并保留孩子端逐项打卡、求助与周进步统计（移除了家庭合作目标与今日批量免扣）。
- P0：`src/components/Leave.tsx`、`server/api/leave.js`、`server/api/trial.js`、`server/api/routes/{parent,child}.js`
- P1：`src/ChildApp.tsx`、`server/api/utils.js`、`src/lib/domain.{ts,js}`
- P2：`migrations/0044_family_trial.sql`、`migrations/0048_child_leave.sql`、`tests/benchmark-features.test.ts`
- 相关接口：`POST /api/tasks/leave`、`POST /api/task-submissions/help`、`PATCH /api/tasks/help/:id`、`GET /api/child-progress`
- 修改注意事项：每日任务排除请假日，周/月任务只要有剩余可做日期即保留原要求；旧提交仍可按原所属周期审核；必做补算与任务集统计按孩子过滤请假日。
- 最近更新时间：2026-12-30

## 10. 孩子端任务、积分、昨日回顾与固定卡片

- 功能说明：孩子查看今日任务、提交任务、查看积分、固定任务或奖励卡片、查看 AI 问候、按状态筛选、使用逐项打卡和标题朗读；昨日表现回顾改为**非阻塞可选提醒**，打开即可直接点击“知道了”签收，不再拦截提交/兑换操作（无 HTTP 423、无倒计时）。
- 用户入口：孩子登录后的首页、积分账本弹层、固定按钮。
- P0：`src/ChildApp.tsx`、`server/api/routes/child.js`、`server/api/router.mjs`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/components/Shell.tsx`、`src/components/LedgerModal.tsx`
- P2：`migrations/0008_child_pins.sql`、`migrations/0033_child_daily_reviews.sql`、`tests/api.test.ts`、`tests/daily-review.test.ts`
- 相关接口：`GET /api/dashboard/child`、`PATCH /api/child-daily-review/acknowledge`、`POST /api/task-submissions`、`PATCH /api/child-pins/:kind`、`PATCH /api/child-task-wall-order`、`GET /api/points/ledger`
- 修改注意事项：`DeadlineCountdown` 为独立子组件，截止倒计时仅局部每秒刷新而不触发整页重渲染；移除了冗余接口 `/dashboard/child-summary`；AI 问候最长 200 字，孩子端只读缓存。
- 最近更新时间：2026-12-30

## 11. 积分账本、报表、打印与归档

- 功能说明：家长/孩子查看积分账本（含 `task_set` 任务集奖励来源筛选），家长导出当前启用规则清单和已完成周/月成长报告，自定义报告章节开关，系统保留活动归档。
- 用户入口：家长“报告”页与孩子卡片账本入口、孩子积分账本。
- P0：`src/parent/ReportsPanels.tsx`、`src/components/LedgerModal.tsx`、`server/api/lib/reports.js`、`server/api/routes/parent.js`
- P1：`server/api/utils.js`、`server/api/ai/cache.js`、`src/lib/ledgerView.ts`、`src/types/api.ts`
- P2：`migrations/0010_retention_reports_feedback_recall.sql`、`migrations/0015_ai_report_commentaries.sql`、`migrations/0028_report_window_indexes.sql`、`tests/api.test.ts`、`tests/ledger.test.ts`
- 相关接口：`GET /api/points/ledger`、`GET /api/children/:id/export-print`、`GET /api/children/:id/report`、`GET/PATCH /api/parent/report-settings`
- 修改注意事项：报表复用 `collectReportComparison` 与已完成周期语义；所有 HTML 打印输出严格转义并附带严格 CSP 响应头；归档小批原子执行且维护 `point_ledger` 为唯一余额真相源。
- 最近更新时间：2026-12-30

## 12. 站内通知中心

- 功能说明：家长和孩子查看站内未读通知、按类别筛选、标记已读，家长可对任务/奖励/求助通知快捷处理（系统已移除 Web Push 浏览器推送、Webhook 外发及 `/api/events`）。
- 用户入口：全局 Shell 通知按钮和通知抽屉。
- P0：`src/components/Shell.tsx`、`server/api/routes/shared.js`
- P1：`server/api/routes/parent.js`、`server/api/routes/child.js`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0003_notifications.sql`、`tests/notifications.test.ts`
- 相关接口：`GET /api/notifications`、`GET /api/notifications?summary=1`、`PATCH /api/notifications/read-all`、`PATCH /api/notifications/:id/read`
- 修改注意事项：`summary=1` 只返回 `{ unread }`，完整列表在抽屉打开时加载；待处理项优先置顶。
- 最近更新时间：2026-12-30

## 13. AI 服务（文本 AI + 周/月报漫画绘图）

- 功能说明：家长配置 OpenAI-compatible 文本 AI（每日孩子问候、周/月报评语）与图片 AI（周/月报漫画报告图），支持隐私设置（昵称与隐藏自由文本）、模型拉取、连接测试、文本预览与替换缓存、一键刷新当前周期文本任务及异步漫画报告生成（已移除打印清单图、日程表图和 AI 任务草稿）。
- 用户入口：家长“设置”页 AI 服务配置、“报告”页漫画报告按钮、孩子端每日寄语。
- P0：`src/parent/SettingsPanels.tsx`、`src/parent/ReportsPanels.tsx`、`server/api/routes/parent.js`、`server/api/ai/{providers,prompt,cache,queue,cartoon-queue,orchestrator,scheduled,index}.js`
- P1：`server/api/lib/security.js`、`server/scheduler-tick.mjs`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0014_parent_ai_service_settings.sql`、`migrations/0019_parent_ai_image_settings.sql`、`migrations/0043_ai_privacy.sql`、`tests/ai.test.ts`、`tests/ai-providers.test.ts`、`tests/ai-recovery.test.ts`、`tests/api.test.ts`
- 相关接口：`GET/PATCH /api/parent/ai-service`、`POST /api/parent/ai-service/models`、`POST /api/parent/ai-service/test`、`POST /api/parent/ai-service/preview`、`POST /api/parent/ai-service/preview/cache`、`GET/POST /api/parent/ai-service/refresh`、`POST/GET /api/parent/ai-service/cartoon-report(/:jobId)`
- 修改注意事项：配置 `DATA_ENCRYPTION_KEY` 时文本与图片 API Key 在数据库内以 AES-256-GCM 密文存储；所有对外请求执行 SSRF 校验（`assertPublicUrl`）；隐私版本变更即时失效旧租约；scheduler 定时恢复 pending/过期 processing 的文本队列与 `ai_cartoon_report_jobs`。
- 最近更新时间：2026-12-30

## 14. 日程表已移除

迁移 0051 删除时段、任务关联、历史绘图任务与专用提示词。保留旧版迁移。升级前备份整个 SQLite 数据库。集中检查日期、任务周期、截止时间、打印清单独立保留。升级与回退验证见 tests/migration.test.ts。

## 15. JSON 配置备份导出、覆盖导入与清空

- 功能说明：家长在设置页导出完整家庭配置 JSON（v6，保留任务、分类、奖励、成就、反馈模板及任务集额外奖励规则），支持事务级**覆盖导入**以及一键清空当前配置（已移除冗余的配置组 `/config-groups*`）。
- 用户入口：家长“设置”页“配置备份与恢复”区域。
- P0：`src/parent/SettingsPanels.tsx`、`server/api/lib/config-port.js`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`
- P2：`tests/api.test.ts`、`tests/business-hardening.test.ts`
- 相关接口：`GET /api/config/export`、`POST /api/config/import`、`POST /api/config/clear-current`、`POST /api/testing/reset-parent-progress`（仅开发环境）
- 修改注意事项：覆盖导入在单个事务内软停用当前四类业务配置并按名称/引用重建（保留历史流水、孩子账号和提交记录）；任意校验或引用失败整批回滚。
- 最近更新时间：2026-12-30

## 16. 任务集（基础分即发 + 集齐额外奖励）

- 功能说明：家长可将多个本家庭启用的赚取积分任务编组为每日、每周或每月任务集并设置 `bonus_points` 额外奖励积分。孩子每完成并审核通过一个成员任务，**立即发放该任务的基础积分**；当同一周期内该任务集全部成员均审核通过后，系统自动一次性发放任务集额外奖励积分（`source_type = 'task_set'`），每周期至多发放一次，随下个自然周期重置。已移除旧版延迟扣分结算、逐轮模式、指定日期窗、未达成待决定审批及编辑锁。
- 用户入口：家长“规则”页任务集管理、孩子任务墙任务集进度条、打印清单与 JSON 配置备份。
- P0：`src/parent/RulesPanels.tsx`、`src/ChildApp.tsx`、`server/api/lib/task-sets.js`、`server/api/routes/{parent,child,shared}.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/lib/ledgerView.ts`
- P2：`migrations/0035_task_sets.sql`、`migrations/0049_business_simplification.sql`、`tests/task-sets.test.ts`、`tests/migration.test.ts`
- 相关接口：`GET/POST /api/task-sets`、`PATCH/DELETE /api/task-sets/:id`、`PATCH /api/task-submissions/:id/review`、`GET /api/dashboard/{parent,child}`、`GET/POST /api/config/{export,import}`
- 修改注意事项：每日任务集仅允许日任务，每周允许日/周任务，每月允许日/周/月任务；编辑成员、修改奖励分/周期或删除（软删除）任务集均不再被历史进度锁定；`task_set_bonus_awards` 按 `(task_set_id, child_id, cycle_key)` 唯一键保证幂等。
- 最近更新时间：2026-12-30


## 历史审计修复维护补充（2026-09-08）

- 登录与会话：主家长停用同时阻断孩子及协管登录/会话；恢复保留孩子原状态。
- 积分与成就：兑换快照记录实际扣分，取消/退款共用查询，未知历史金额拒绝猜测；晚审核仅冲回净处罚。赚取白名单为任务、任务集、未撤回表扬；旧归档缺失不能证明无批评，既有成就不撤销。
- 周期结算：无时区 SQLite 时间按 UTC；业务日期显式偏移；`domain.ts`/`.js` 由 `scripts/sync-domain.mjs` 单源同步。必做从当前规则生效周期分批补算，`task_required_settlement_progress` 保存进度。
- 并发 P0：`server/sqlite-db.mjs`、对应业务路由、`server/api/utils.js`；事务所属隔离与 `BEGIN IMMEDIATE`，读取检查和状态转换同事务，通知仅由成功转换者写入。P2：`tests/business-hardening.test.ts`、`tests/helpers/concurrent-request.mjs` 验证真实独立进程竞争。
- 归档：分家庭/孩子/业务月小批原子归档，事实保存可核实收入和日期；可变业务依赖保留。`historicalActivityIncomplete` 说明旧数据缺失，不能用月净额估计收入。P2：0039–0041 迁移和 `tests/migration.test.ts`。
- AI：scheduled 批次事务与补漏；`queue` / `cartoon-queue` 令牌保护结果、缓存、失败和重试；家庭/孩子有效性在入队、执行及提交检查；提供商请求置于事务外。P2：`tests/ai-recovery.test.ts`。
- UI：当前工作区重试并保留旧数据；AI 草稿不被加载覆盖。

## 17. 成长伙伴、两轮检查与补报

- P0 入口为孩子今日、伙伴和家长今日、家庭、报告。家长按孩子设置打卡、分组和伙伴，首页只显示待核实项，报告查看统计。另见 src/parent/FamilyPanels.tsx。界面见 src/Growth.tsx、src/growth.css、src/ChildApp.tsx、src/ParentApp.tsx、src/parent/TodayPanels.tsx。
- 服务端见 server/api/growth.js、router.mjs 和 routes/{child,parent,shared}.js。GET /api/growth 查看，POST /api/growth 提交动作，家长附 child 查询参数。孩子首页复用 dashboard 的日期、请假和任务。先应用至 migrations/0051_retire_schedule.sql。
- 检查标记独立于真实提交，必做按 required_count 展开。补报仅限日任务，原周期归属和实际申请时间分别保留。通过 /task-submissions 及原审核路由处理，保留原审核、任务集与净扣分冲回。要求补充时禁止直接通过。
- growth_profiles 按家庭及孩子存安排、近期打卡和伙伴物品。growth_events 独立记录收入和购买，按事件去重，任务经验在审批事务内记入提交时伙伴。growth_submissions 保留归属日期、申请详情和伙伴，growth_queries 保留待补充内容。家庭积分仍仅查 point_ledger。
- 回归见 tests/growth.test.ts、tests/migration.test.ts、tests/dashboard-benchmark.test.ts。提醒仅限页面运行且浏览器允许，AI 复用已有问候缓存。

### 成长伙伴验收补充

- 逐项证据见 docs/GROWTH_ACCEPTANCE.md。新增 tests/growth-view.test.tsx 与 tests/growth-browser.py，后者使用 tests/helpers/audit-ui-server.mjs 的隔离 GROWTH_AUDIT 模式。
- 家长安排支持 pauseGuide、pauseMakeup，伙伴和设备提醒单独配置。进化纪念从成长流水首次跨级日期计算。随行装扮归各伙伴，库存和收益上限归孩子。回顾排除已撤回、已冲正项目，复盘通过 source 关联原始事项，异议处理不计改进奖励。
- 成长报告只按可核实的记录计算。缺失日期、请假、未确认提醒与未匹配原因分开显示。旧记录无关联时不能推算相同原因。切换账号时按身份重建页面。
- 伙伴形象由 src/Growth.tsx 的 Buddy 按物种和等级选取 src/assets/pets/{物种英文名}-{阶段起始等级}.png。阶段起点为 1、6、16、31、51、81，须与 server/api/growth.js 相册里程碑同步。纪念回放用历史等级，未领养默认幼年期，图片失败显示动物表情。


### 伙伴食物与任务墙

- 成就墙在仓库，心愿在奖励，紧凑清单从任务墙打开。目标和补报在今日更多。停用伙伴后仍可在更多中复盘。
- server/api/growth.js 中的 approvedGrowth 按提交归属日的 task 事件累计第 1、3、5 项。达标和自主周奖励随首次事件发放，库存随审核事务保存。feed 事件和每日次数按孩子计算，不共用抚摸事件。家庭积分独立。
- server/api/routes/shared.js 提供家长待核实计数，详情按需加载。tests/growth.test.ts、tests/growth-browser.py 覆盖喂食和多端流程。

### 儿童悬浮伙伴

P0 见 src/FloatingPet.tsx、src/ChildApp.tsx、src/Growth.tsx 和 src/growth.css。拖动使用 Pointer Events，位置按孩子在本机浏览器存储，保存相对可移动区域的比例。PocketPartner 与家园共用 Buddy、FoodList 及原有 /growth 动作。测试见 tests/growth-browser.py 与 tests/growth-view.test.tsx。

### 伙伴互动反馈

src/PetSpeech.tsx 提供本地语库、去重选词和限时气泡。src/Growth.tsx 在伙伴动作成功后展示对应反馈，失败保留错误提示。悬浮位置由 src/FloatingPet.tsx 计算，家园使用 HouseReply。样式和减少动画策略见 src/growth.css。新增食物或伙伴时同步检查 tests/growth-view.test.tsx 与 tests/growth-browser.py。
