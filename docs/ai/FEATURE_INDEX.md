# FEATURE_INDEX

最近更新：2026-12-23

已确认实现缺陷与产品建议见 [BUSINESS_AUDIT](BUSINESS_AUDIT.md)。下面的“注意事项”包含目标约束，不代表所有边界场景均已正确实现。

本文件按“用户可感知功能”组织维护入口。P0 是默认必须读取文件；P1 是实现跨界或需要上下文时再读；P2 是 schema、测试、部署或高风险排查时谨慎读取。


## UI 体验设计（2026-08-26）

- 功能说明：三个角色应用共用响应式导航 Shell；桌面宽屏使用侧栏、平板使用图标轨道、手机使用底部导航。家长端分为今日、家庭、规则、报告、设置；管理员端分为总览、账号、图库、系统、日志；孩子端保留今日、奖励、仓库、日程四个直接入口。
- P0：`src/components/Shell.tsx`、`src/styles.css`、`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/AdminApp.tsx`
- 修改注意事项：导航仅重组已有 UI 入口，不能变更 API、账本、审核、补救、任务集或 AI 队列语义；孩子仓库仍按需加载；家长 AI 草稿仍只在设置页初始化，不能被轮询覆盖；移动端底部导航必须为内容预留安全区。
- 规则页默认展示现有配置；新增任务、奖励、成就和反馈条款使用原生 details 按需展开，保留全部原有表单和校验。
- 家长端首屏仅加载待办所需数据；规则与设置数据在进入对应工作区时加载，变更后刷新当前工作区。
- 最近更新时间：2026-09-07


- 2026-09-07：规则页网格使用 minmax(0, 1fr)，面板和表单字段允许收缩，任务集长名称换行；移动端不使用横向裁剪隐藏布局溢出。验证见 BUSINESS_AUDIT 的布局验收。

## 1. 登录、会话与角色入口

- 功能说明：用户登录、退出、获取当前身份，并按 admin/parent/parent_delegate/child 进入对应页面。
- 用户入口：登录页、右上角退出、应用首次加载。
- P0：`src/App.tsx`、`src/api/client.ts`、`server/api/routes/auth.js`、`server/api/router.mjs`
- P1：`server/api/utils.js`、`src/components/Shell.tsx`、`src/types/api.ts`
- P2：`migrations/0001_initial.sql`、`tests/api.test.ts`
- 主要调用链：`App Login.submit` -> `api("/auth/login")` -> `handleApiRequest` -> `handleAuthRoutes`; `App.loadMe` -> `/auth/me`; `Shell.logout` -> `/auth/logout`
- 相关状态：`sessions`、`users.status`、`users.role`、浏览器 unauthorized 事件
- 相关接口：`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`
- 修改注意事项：登录错误要保留后端凭据错误；生产默认管理员密码限制在 router/bootstrap 路径；角色分流改动会影响三个角色 App；会话默认 180 天；登录页支持“记住我”，选中后使用长期滚动会话（auth.js + utils.js cookie Max-Age 与 sessions.expires_at 同步更新）；“进入系统”按钮在“记住我”下一行独占显示。
- 最近更新时间：2026-06-22

## 2. 管理员后台

- 功能说明：管理员管理家长账号、图库、系统时区、系统错误日志、维护统计、AI 队列健康度和管理员自身资料。
- 用户入口：管理员登录后的后台页面。
- P0：`src/AdminApp.tsx`、`server/api/routes/admin.js`、`server/api/utils.js`
- P1：`src/types/api.ts`、`src/components/UI.tsx`、`server/api/router.mjs`
- P2：`migrations/0001_initial.sql`、`migrations/0018_system_error_logs_and_ai_queue_controls.sql`、`tests/api.test.ts`
- 主要调用链：`AdminApp.load` -> `/admin/users`、`/admin/gallery-images`、`/admin/system-settings`、`/admin/system-error-logs`、`/admin/maintenance-stats` -> `handleAdminRoutes`
- 相关状态：`users`、`gallery_images`、`system_settings.timezone_offset_minutes`、`system_settings.cleanup_last_*`、`system_error_logs`、AI job tables
- 相关接口：`GET/POST /api/admin/users`、`PATCH/DELETE /api/admin/users/:id`、`PATCH /api/admin/profile`、`GET/POST /api/admin/gallery-images`、`GET/PATCH /api/admin/system-settings`、`GET /api/admin/maintenance-stats`、`GET/POST /api/admin/system-error-logs`
- 修改注意事项：删除家长是归档/停用而非硬删；生产图片 URL 协议限制不同；时区影响报表和 scheduled AI；维护统计只读展示最近清理数量、AI 队列积压和 7 天失败率。
- 最近更新时间：2026-06-12

## 3. 家长待办审核

- 2026-12-22：`Shell.onReview` 按提交 ID 切到今日并聚焦对应孩子的档位选择，`ReviewPanel` 无默认档位。两处使用 `RejectButton` 编辑短句。GET `/task-submissions/:id/review` 只返回本家庭的处理状态，重复 PATCH 保留 404 并提示处理结果。

- 功能说明：家长审核孩子提交的任务、核销或取消奖励兑换，并从通知中心快捷处理。
- 用户入口：家长首页“待处理”标签、通知中心快捷操作。
- P0：`src/ParentApp.tsx`、`src/components/Shell.tsx`、`server/api/routes/parent.js`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0003_notifications.sql`、`migrations/0013_concurrency_idempotency.sql`、`tests/concurrency.test.ts`、`tests/notifications.test.ts`
- 主要调用链：`ParentApp.review`/`Shell.quickAction` -> `/task-submissions/:id/review`; `ParentApp.finishRedemption`/`Shell.quickAction` -> `/reward-redemptions/:id/redeem|cancel`; 操作后刷新基础数据和当前工作区，空闲轮询只刷新 `/dashboard/parent`。
- 相关状态：`task_submissions`、`reward_redemptions`、`point_ledger`、`notifications`
- 相关接口：`PATCH /api/task-submissions/:id/review`、`PATCH /api/reward-redemptions/:id/redeem`、`PATCH /api/reward-redemptions/:id/cancel`、`GET /api/dashboard/parent`
- 修改注意事项：审核和兑换需要幂等/并发保护；积分余额只从 `point_ledger` 汇总；通知快捷处理要同步标记已读和刷新；`grading_mode=completion` 的任务审核必须从家长待办选择 `completion_standards_json` 中的文字标准，不能走通知中心无档位快捷通过；必做任务跨周期审核通过时，只有历史周期累计通过次数达到 `task_required_penalties.required_count` 才退回实际 `penalty_points`，驳回或仍未达标保留扣分，同一任务/儿童/周期只退一次。
- 最近更新时间：2026-07-22

## 4. 孩子账号、协同管理与家长资料

- 2026-12-22：没有未归档孩子时，家长今日页 `Starter` 预览“放学后”。取消只丢弃组件草稿。POST `/parent/starter` 在单个事务内创建账号、分类、两项每日任务、奖励和分配，同一家庭和令牌重试不重复创建。覆盖见 `tests/benchmark-features.test.ts`。

- 功能说明：家长创建/编辑/归档孩子账号，设置孩子 AI/demographic 字段和昨日表现回顾开关/阅读时间，维护协同管理账号和操作称谓。
- 用户入口：家长“家庭/设置”相关区域。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`server/api/utils.js`
- P1：`src/types/api.ts`、`src/App.tsx`、`src/components/Shell.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0011_ai_service_and_child_fields.sql`、`migrations/0020_parent_delegates_operator_cartoon_jobs.sql`、`migrations/0034_child_daily_review_settings.sql`、`tests/api.test.ts`、`tests/cross-family.test.ts`
- 主要调用链：`ParentApp.load` -> `/children`、`/parent/delegates`; `saveChild/toggleChild/deleteChild` -> `/children/:id`; delegate create/update/delete -> `/parent/delegates`
- 相关状态：`children`、`users`、`parent_delegates`、`operator_label`、`ai_enabled`、`gender`、`birth_date`、`daily_review_enabled`、`daily_review_seconds`
- 相关接口：`GET/POST /api/children`、`PATCH/DELETE /api/children/:id`、`GET/POST /api/parent/delegates`、`PATCH/DELETE /api/parent/delegates/:id`、`PATCH /api/parent/profile`
- 修改注意事项：跨家庭查询必须 SQL 层过滤 `parent_id`；归档优先软删除；协同账号以所属家长 ID 访问家庭业务；账号管理 /parent/delegates 仅主家长可用；其他允许 parent_delegate 的路由复用家庭权限；昨日表现回顾按儿童独立配置，阅读时间为 0–300 的整数秒，关闭后立即解除儿童端遮罩和写操作拦截。
- 最近更新时间：2026-08-15

## 5. 任务与分类配置

- 功能说明：家长维护任务分类、任务规则、分配孩子、周期限制、星期限制、展示图标和按完成程度给分标准。每日、周、月、一次性任务可设置可选提交截止时间：每日按时分且次日零点解锁，周按星期和时分、月按日期和时分（短月按月末）、一次性按完整日期时间；过期后儿童端禁止新提交，周期任务显示至下一周期的解锁倒计时，一次性显示已截止；家长可在待处理页按孩子和任务解除当前周期提交截止时间或撤销解除，解除仅跳过截止校验、不跳过星期和次数限制，周期任务到下一周期自动失效，一次性任务持续到撤销。已设置截止时间的儿童任务卡按系统时区显示截止时刻和秒级剩余倒计时。Emoji vendor 数据仅在 `EmojiSelect` 打开选择器时动态加载。支持必做任务配置：设置必做次数和未达标扣分，周期结束后由后端幂等结算；可为必做扣分设置补救条件、可挽回积分和小时期限，扣分时先冻结可用积分，家长确认后结算未挽回部分，超时则正式扣除；新建/修改后的任务不补扣上一周期；家长可在待处理页为孩子的必做任务当前周期豁免一次扣分，已豁免的当前周期任务在家长豁免面板和孩子任务显示中标记“已豁免”。现有任务列表中显示必做和截止规则摘要。
- 用户入口：家长“规则”页任务配置、新建任务及任务分类设置弹窗。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`src/lib/domain.ts`、`src/lib/domain.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/components/EmojiSelect.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0002_limits_and_repeat_submissions.sql`、`migrations/0005_feedback_templates_and_timezone.sql`、`migrations/0009_weekdays_rewards_warehouse.sql`、`migrations/0022_required_tasks.sql`、`migrations/0030_required_task_penalty_remedies.sql`、`migrations/0031_task_submission_deadlines.sql`、`migrations/0032_task_submission_deadline_exemptions.sql`、`tests/domain.test.ts`、`tests/api.test.ts`、`tests/ledger.test.ts`
- 主要调用链：`ParentApp.load` -> `/task-categories`、`/tasks`; `create/update/remove` -> `/task-categories`、`/tasks`; 孩子端从 `/dashboard/child` 接收可提交任务；必做结算 `settleRequiredTaskPenalties` 由 `server/scheduler-tick.mjs` 的共享 `schedulerTick` 函数（被内置 scheduler 和独立 scheduler 共同调用）每次 tick 显式触发，同时受 `maybeRunMaintenance` 的 24 小时清理闸门间接触发。
- 相关状态：`task_categories`、`tasks`、`tasks.submission_deadline_json`、`task_assignees`、`task_submissions`、`task_submission_deadline_exemptions`、`task_required_penalties`、`tasks.grading_mode`、`tasks.completion_standards_json`
- 相关接口：`GET/POST /api/task-categories`、`PATCH/DELETE /api/task-categories/:id`、`GET/POST /api/tasks`、`PATCH/DELETE /api/tasks/:id`、`POST /api/task-submissions`、`GET /api/dashboard/child`、`POST/DELETE /api/tasks/:id/submission-deadline-exemptions`、`POST/DELETE /api/tasks/:id/required-penalty-exemptions`、`PATCH /api/task-required-penalties/:ledgerId/remedy`
- 修改注意事项：`domain.ts` 与 `domain.js` 必须同步；截止时间以系统时区解释，每日任务在当天对应时刻截止并于次日零点解锁，周任务用 ISO 周一至周日，月末日期自动收敛；必须在儿童仪表盘和提交写入前复用同一截止判定，不能只依赖前端倒计时；当前周期截止解除以 `task_id + child_id + period_key` 保存，提交和仪表盘均只在存在对应记录时跳过截止校验，撤销仅删除当前周期记录；缺失/旧截止配置均视为无限制；任务可见性会影响孩子端、报表、成就和奖励前置条件；必做任务只对每日/每周/每月任务生效；扣分最多扣到可用积分 0，不产生负分；补救配置只在扣分生成时快照到 `point_ledger`，后续修改任务不影响既有补救；家长确认仅接受所属家庭、仍冻结且未超时的账本记录；家长任务列表 small 标签中追加必做规则摘要；完成程度给分使用任务行 JSON 档位，不拆独立表；必做扣分会通过 `notify` 创建 `task_required_penalty` 事件通知，来源标签为"必做扣分 / 任务：{title}"，排序按 `created_at` 倒序，不做置顶；必做扣分按 `task_id + child_id + period_key` 每周期幂等结算，同周期不重复扣、不同周期各自生成独立扣分和账本记录；当前周期豁免复用 `task_required_penalties` 写入 0 分记录，撤销只删除当前周期 `penalty_points=0` 的豁免记录，前端只将 `penalty_points=0` 的当前周期记录显示为“已豁免”。
- 最近更新时间：2026-08-04

## 6. 奖励、兑换、仓库与退款

- 2026-12-22 核对：孩子端置顶奖励已有余额进度，普通奖励墙与置顶卡共用 `renderRewardCard` 显示进度、差额、库存和缺失的前置任务。`/dashboard/child` 的 `canRedeem` 仅表示未超周期次数，成就锁提前过滤，余额由前端另判。`missingRewardTasks` 按任务周期批量统计审核通过和已归档事实，未分配或停用任务不显示标题。库存按整个家庭占用，核销星期不限制申请。兑换写入前仍复核。

- 功能说明：家长维护奖励和兑换规则，孩子兑换奖励，家长核销/取消/退款，孩子查看或清理仓库；仓库含奖励与隐藏成就两个标签。
- 用户入口：家长奖励配置、家长待办、孩子奖励/仓库页面。
- P0：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`server/api/routes/parent.js`、`server/api/routes/child.js`
- P1：`server/api/routes/shared.js`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0001_initial.sql`、`migrations/0004_reward_once_period.sql`、`migrations/0009_weekdays_rewards_warehouse.sql`、`migrations/0010_retention_reports_feedback_recall.sql`、`tests/ledger.test.ts`、`tests/api.test.ts`
- 主要调用链：`ChildApp.redeemReward` -> `/reward-redemptions`; `ParentApp.finishRedemption` -> `/reward-redemptions/:id/redeem|cancel`; refund modal -> `/reward-redemptions/:id/refund`; warehouse -> `/warehouse`
- 相关状态：`rewards`、`reward_assignees`、`reward_prerequisites`、`reward_redemptions`、`point_ledger`
- 相关接口：`GET/POST /api/rewards`、`PATCH/DELETE /api/rewards/:id`、`POST /api/reward-redemptions`、`PATCH /api/reward-redemptions/:id/redeem|cancel|refund`、`GET /api/warehouse`、`PATCH /api/warehouse/clear-redeemed`、`GET /api/warehouse/achievements`
- 修改注意事项：取消/退款要正确返还积分；已核销仓库记录和孩子端隐藏逻辑要分清；奖励前置任务会依赖任务完成周期；奖励前置成就锁应批量查询，不能随奖励数量逐条查询；退还奖励弹窗的候选列表需要保持弹窗内滚动，避免记录较多时挤出操作按钮。
- 最近更新时间：2026-07-22

## 7. 成就规则

- 功能说明：家长维护成就、解锁规则、目标任务/分类/时间窗口和成就关联奖励；孩子可隐藏/展示已解锁称号。
- 用户入口：家长“规则”页中的成就表单，孩子端成就展示。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`src/lib/appHelpers.ts`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0001_initial.sql`、`migrations/0006_achievement_rules.sql`、`migrations/0007_achievement_category_rules.sql`、`migrations/0009_weekdays_rewards_warehouse.sql`、`tests/api.test.ts`
- 主要调用链：`ParentApp.load` -> `/achievements`; create/update/delete -> `/achievements`; 后端在任务审核等路径中计算或授予成就。
- 相关状态：`achievements`、`child_achievements.hidden_from_child_at`、`tasks`、`task_categories`、`rewards`
- 相关接口：`GET/POST /api/achievements`、`PATCH/DELETE /api/achievements/:id`
- 修改注意事项：成就规则和奖励联动容易影响积分/通知；规则展示由 `appHelpers.ts` 生成，后端判定在 helper 路径中；孩子隐藏称号只更新 `child_achievements.hidden_from_child_at`，不影响成就配置和解锁历史。
- 最近更新时间：2026-06-12

## 8. 表扬批评、补救与反馈召回

- 功能说明：家长维护反馈模板，对孩子记录表扬/批评，支持召回和可补救批评。
- 用户入口：家长“规则”页中的反馈模板、孩子管理中的反馈记录入口。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/ChildApp.tsx`
- P2：`migrations/0005_feedback_templates_and_timezone.sql`、`migrations/0010_retention_reports_feedback_recall.sql`、`migrations/0021_remediable_criticism_daily_greeting_checklist_images.sql`、`tests/api.test.ts`、`tests/ledger.test.ts`
- 主要调用链：`ParentApp.applyFeedback` -> `/children/:id/feedback-events`; event list -> `/children/:id/feedback-events`; recall/remedy -> `/feedback-events/:id/recall|remedy`
- 相关状态：`feedback_templates`、`point_ledger`、`activity_archives`、`notifications`
- 相关接口：`GET/POST /api/feedback-templates`、`PATCH/DELETE /api/feedback-templates/:id`、`GET/POST /api/children/:id/feedback-events`、`PATCH /api/feedback-events/:id/recall`、`PATCH /api/feedback-events/:id/remedy`
- 修改注意事项：批评可能冻结积分，补救后结算；召回要保留审计/归档语义；相关账本字段在 0021 之后扩展；反馈创建必须显式写入 `point_ledger.created_at=nowIso()` 并把同一 `createdAt` 传给通知，反馈记录查询用 `datetime(created_at)` 过滤并按 `datetime(created_at) DESC, created_at DESC, id DESC` 排序以兼容旧 SQLite 时间文本；反馈撤回弹窗的候选列表需要保持弹窗内滚动，避免记录较多时挤出操作按钮。
- 最近更新时间：2026-06-13

## 跨日期请假与对标补齐

- P0 为 src/components/Leave.tsx、server/api/leave.js、parent 和 child 路由、utils.js、ChildApp。POST /tasks/leave 按家庭和孩子管理系统业务日，查询、预览、确认与部分撤销共用此入口。每日排除请假日，周月保留有可做日期的要求。旧提交保留，跨周期审核按原所属窗口。必做补算与任务集结算按孩子过滤。P2 为 0048_child_leave、benchmark-features 和 long-term 测试。
- Starter 可编辑两项任务及奖励，已有孩子可追加。奖励卡仅跳转到任务墙可见任务。孩子仓库和家长退还面板展示 charged_points，金额未知禁选。ChildApp 提供任务名朗读和昨日回顾行动提示。
- 清单图发送说明含分类。报告缓存版本 v3，AI 评语按标签关联可展开的本期统计。部署固定 KIDTASK_IMAGE，恢复回归见 tests/restore.test.js。

## 中期试用 09–12（2026-12-22）

- P0：`src/ChildApp.tsx`、`src/ParentApp.tsx`、`src/components/Shell.tsx`、`server/api/routes/{child,parent,shared}.js`、`server/api/trial.js`。P1：`src/styles.css`、`src/lib/domain.ts` 与 JS。P2：`migrations/0044_family_trial.sql`、`tests/benchmark-features.test.ts`、`tests/child-app.test.tsx`、`tests/migration.test.ts`。
- 09：任务墙逐项打卡按分组或时段排列，暂跳仅本轮有效。上移下移限定同组同必做状态。POST `/task-submissions` 可带 token，按家庭和孩子在事务内去重，次数仍由服务端限制。
- 10：POST `/task-submissions/help` 只接受三种固定原因。每个孩子每项任务保留最近一次求助，未回应时不重复提醒。家长待办与通知共用 PATCH `/tasks/help/:id`，已读不等于确认。
- 11：POST `/tasks/daily-exemptions` 传 childId 取预览，回传 preview 在事务内重验日期与任务后确认。仅当日适用的每日必做项，已有记录跳过，沿用单项撤销并核对 periodKey。任务集、截止、账本不变。
- 12：GET `/child-progress?taskId=…` 按通过明细和归档事实的提交业务日去重，最佳只取已结束且可核实的周。POST `/tasks/family-goal` 设置一个家庭共同任务和每周天数，taskId 为 null 关闭。儿童面板仅返回参与者可见的家庭进度与个人贡献，达标不发分。`ensureTrial` 复用 0044 的幂等建表语句。

## 9. 孩子端任务、积分与固定卡片

- 2026-12-22：`childTaskSetsWithProgress` 复用列表成员、时区，按窗口批量统计，逐轮仍由原分支处理。P2 `tests/dashboard-benchmark.test.ts` 使用内存 SQLite 固定时间测 0/1/5/10 个任务集。PowerShell 设置 `$env:VITE_BENCH='1'` 后执行 `npm test -- tests/dashboard-benchmark.test.ts` 可记录每档 100 次读数。结果见 CHANGELOG_AI。

- 功能说明：孩子查看今日任务、提交任务、查看积分/冻结积分、固定任务或奖励卡片、查看 AI 问候；成就墙支持隐藏称号，隐藏后可在仓库成就标签中展示回来。必做任务在任务墙中靠前排序并以醒目标记标识，卡片上提示"须完成X次"，当前周期已豁免时显示“已豁免”；设置提交截止时间的任务卡按系统时区显示截止时刻和秒级剩余倒计时，到期立即显示“已截止”并禁用提交；家长解除当前周期截止后显示“截止已解除”且允许提交。发生可补救的必做扣分时，在“待补救”面板显示条件、冻结积分、可挽回积分和倒计时。任务墙右上角支持"日程表显示"开关，打开后按已设置的日程时段组织任务，显示每个时段的计划内容，并保留未安排任务分组。每日首次进入儿童端时，若家长为该儿童启用回顾，必须先签收按系统时区生成的昨日积分与表扬回顾；未签收时，重新登录、关闭后重开或刷新页面会重置完整阅读倒计时，但轮询和切回标签页不会重置；签收后同一业务日重进不会重新生成或展示清单。回顾弹窗优先高亮实际生效的批评和必做任务处罚扣分，不将奖励消费或待补救冻结归为扣分；倒计时由家长设置（0–300 秒）后可签收，签收同时确认昨日全部消息中心通知；必做任务跨零点自动结算时按上一业务日归入账本、通知和回顾。
- 用户入口：孩子登录后的首页、积分账本弹层、固定按钮。
- P0：`src/ChildApp.tsx`、`server/api/routes/child.js`、`server/api/router.mjs`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`src/types/api.ts`、`src/components/Shell.tsx`、`src/styles.css`
- P2：`migrations/0001_initial.sql`、`migrations/0008_child_pins.sql`、`migrations/0011_ai_service_and_child_fields.sql`、`migrations/0021_remediable_criticism_daily_greeting_checklist_images.sql`、`migrations/0033_child_daily_reviews.sql`、`migrations/0034_child_daily_review_settings.sql`、`tests/api.test.ts`、`tests/daily-review.test.ts`
- 主要调用链：`ChildApp.load` -> `/dashboard/child`（任务、积分、冻结积分和 AI 问候）；submit -> `/task-submissions`; pin -> `/child-pins/:kind`; ledger -> `/points/ledger`; 仅进入仓库或相关操作后请求 `/warehouse`。
- 相关状态：`task_submissions`、`point_ledger.freeze_status`、`child_pins`、`ai_child_greetings`
- 相关接口：`GET /api/dashboard/child?dailyReviewEntry=1`（仅首次面板加载时重置未签收倒计时）、`PATCH /api/child-daily-review/acknowledge`、`GET /api/dashboard/child-summary`（兼容保留）、`POST /api/task-submissions`、`PATCH /api/child-pins/:kind`、`PATCH /api/child-achievements/:achievementId/visibility`、`GET /api/points/ledger`
- 修改注意事项：孩子提交任务要防重复；冻结/有效积分展示要和账本一致；`/dashboard/child` 返回 AI 缓存问候与刷新等待标记，孩子端不再重复请求 summary；儿童面板首个 dashboard 响应前只显示通用加载状态，只有响应中的 `dailyReview` 为对象时才显示回顾弹窗，已签收返回 `null` 时不得先渲染回顾占位；任务卡的 `deadlineAt` 用于浏览器本地秒级倒计时，`localDeadlineAt` 必须由后端按系统时区格式化，不能使用设备时区重算截止时刻；`submissionDeadlineExempted` 只跳过当前周期截止校验，不能跳过任务星期或次数限制；AI 问候只展示缓存状态，不应在孩子端暴露生成触发逻辑；孩子面板每日寄语显示上限为 200 个字符；必做任务排序在前端完成，不改变后端查询顺序；任务墙日程表显示只改变前端组织方式，不改变任务提交/审核/积分流程；任务墙时段标题旁时间文本使用约两格字符间距紧邻展示，计划富文本仅在非空时显示在任务卡片上方；`.required-card::before` 覆盖默认渐变色为琥珀/红色；当前周期 0 分豁免记录在任务墙和日程任务卡显示绿色底色的“已豁免”；`requiredPenaltyRemedies` 与批评补救共用待补救展示，孩子不能自行确认。
- 最近更新时间：2026-08-16

- 2026-09-01：儿童普通任务墙支持按儿童账号保存的长按拖动排序。排序仅在任务集各自分组和未分组区域内生效，必做任务始终优先；置顶区与日程表显示保持原有顺序。/child-task-wall-order 只允许当前儿童提交已分配的有效任务 ID，/dashboard/child 任务新增 wallSortOrder。

- 2026-09-09：成就墙固定最多展示 3 个称号。孩子可在仓库中替换展示项；新解锁称号仅在有空位时自动展示，历史超额保留最新三个；后端在事务中强制上限。

## 10. 积分账本、报表、打印与归档

- 功能说明：家长/孩子查看积分账本，家长导出当前启用规则清单和已完成周/月成长报告，系统保留活动归档。周/月报统一展示已审核通过率、上期对比、行动项、任务实际积分、积分来源、奖励/反馈/成就和当前日程模板参考。
- 用户入口：家长孩子卡片中的账本/打印/报表按钮，孩子积分账本；周/月报表与打印输出包含日程计划并适配 A4。
- P0：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`server/api/routes/parent.js`、`server/api/routes/shared.js`、`src/lib/domain.ts`、`src/lib/domain.js`
- P1：`server/api/utils.js`、`server/api/ai/cache.js`、`src/types/api.ts`
- P2：`migrations/0010_retention_reports_feedback_recall.sql`、`migrations/0015_ai_report_commentaries.sql`、`migrations/0028_report_window_indexes.sql`、`tests/domain.test.ts`、`tests/api.test.ts`、`tests/ledger.test.ts`
- 主要调用链：ledger modal -> `/points/ledger`; print -> `/children/:id/export-print`; report -> `/children/:id/report?period=weekly|monthly`; report may read cached AI commentary.
- 相关状态：`point_ledger`、`activity_archives`、`ai_report_commentaries`、`system_settings.timezone_offset_minutes`
- 相关接口：`GET /api/points/ledger`、`GET /api/children/:id/export-print`、`GET /api/children/:id/report`
- 修改注意事项：报表应使用已完成周期语义；任务指标只按 `approved / (approved + rejected)` 计算已审核通过率，待审单列，不能称为目标完成率；必做任务仅展示可核实的未达标/未扣分记录，不推算历史达标率；周/月报复用 `collectReportComparison` 和批量账本来源补全，窗口查询使用 `datetime(...)` 兼容旧时间文本；周期结束日按半开区间的最后一天展示；日程在成长报告中必须标记为当前模板而非历史快照；打印规则清单只展示启用配置并包含必做、完成档位、奖励前置与补救规则；所有打印适配 A4，AI 评论缺失不能让基础 HTML 报表 500；积分清单 UI 使用共享 `LedgerModal`。
- 最近更新时间：2026-07-22

- Maintenance note (2026-06-30): long-running SQLite cleanup keeps detailed ledger/submission/redemption rows for `detail_retention_days` (default 365) and summarizes old ledger rows into `activity_archives`. `archiveOldActivity` must update existing monthly archives and the matching `activity_archive` ledger row when late old rows appear, because `point_ledger` remains the balance source of truth. `db:compact` is the low-frequency maintenance-window command for shrinking the SQLite file after cleanup; do not run VACUUM on the normal request/bootstrap path. Report/ledger window queries are supported by `idx_ledger_child_parent_created`, `idx_submissions_child_parent_submitted`, `idx_redemptions_child_parent_requested`, and `idx_child_achievements_child_unlocked`; keep runtime `ensureReportWindowIndexes` in sync with migration 0028.


- 2026-08-31：家长可通过 /parent/report-settings 分别配置打印清单、周报和月报的展示章节。设置按 parent_id 保存，缺省为全部启用；仅影响 HTML 输出，不影响统计口径、日程打印、AI 图片或缓存/定时生成。报告页加载并保存设置；任务、奖励、成就和条款列表默认仅显示启用项，任务分类改由弹窗入口管理。

## 11. 通知中心

- 功能说明：家长和孩子查看未读通知，标记已读，家长可对任务/奖励通知快捷审批。
- 用户入口：全局 Shell 通知按钮和通知抽屉。
- P0：`src/components/Shell.tsx`、`server/api/routes/shared.js`
- P1：`server/api/routes/parent.js`、`server/api/routes/child.js`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0003_notifications.sql`、`migrations/0009_weekdays_rewards_warehouse.sql`、`migrations/0020_parent_delegates_operator_cartoon_jobs.sql`、`tests/notifications.test.ts`
- 主要调用链：关闭抽屉时 `Shell.loadUnread` -> `/notifications?summary=1`；打开抽屉后 `Shell.loadNotifications` -> `/notifications`; mark read -> `/notifications/:id/read`; read all -> `/notifications/read-all`; quick action -> parent review/redemption endpoints.
- 相关状态：`notifications.read_at`、`recipient_type`、`recipient_id`、`actor_label_snapshot`
- 相关接口：`GET /api/notifications`、`GET /api/notifications?summary=1`、`PATCH /api/notifications/read-all`、`PATCH /api/notifications/:id/read`
- 修改注意事项：`summary=1` 只返回 `{ unread }`，完整未读列表仅在抽屉打开时加载；当前通知列表只展示未读；后端排序为待处理项（`task_submission` / `reward_redemption`）优先，再按 `created_at DESC, id DESC`；前端消息中心提供全部未读、待处理、需签收、普通消息筛选，并在全部未读中把待处理分组置顶；`notificationSource` 支持 `task_required_penalty` 事件类型和 `point_ledger` 关联来源；`eventTypeLabel` 新增 `task_required_penalty` 返回"必做扣分"；消息筛选条（`.notification-filter-bar`）已修复 CSS 布局：固定高度、隐藏滚动条、不遮挡下方消息列表、移动端保留横向滑动但不显示滚动条。
- 最近更新时间：2026-07-22

## 12. AI 服务、问候与报告评论

- 2026-12-22：六种用途共用 `nickname` 和 `hideFreeText`。P0 增加 `server/api/ai/cache.js`，P2 增加 `migrations/0043_ai_privacy.sql` 和 `tests/benchmark-features.test.ts`。隐私变更生成新版本，限制旧内容回显并撤销在途租约。每次发往模型前检查版本。草稿清单本地展示，用户提示词仍可包含个人信息。

- 2026-11-13：官方 `api.openai.com` 根地址自动补 `/v1`；`gpt-6.1-terra` 使用 Chat Completions 的 `max_completion_tokens` 和 low 推理，问候/报告预算为 4096/8192。预览严格区分上游失败、拒答、长度上限和空响应，失败不写缓存；上游错误经脱敏、限长后包含状态、错误码和请求 ID，API 返回 502/超时 504，不透传鉴权 401。模型拉取和连接测试共用列表请求，失败不报成功；手动模型输入与完整候选下拉独立，地址/密钥变化清空候选并忽略迟到响应，保留草稿保护。

- 功能说明：家长配置 OpenAI-compatible 文本 AI，拉取模型，测试连接，预览问候/周报/月报，系统定时生成孩子问候和报告评论。模型选择支持手动输入任意兼容模型名。预览结果可手动替换写入对应缓存，孩子端读取问候缓存时最多返回 200 个字符。
- 用户入口：家长设置中的 AI 服务区域、孩子端问候、家长报表。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`server/api/ai/orchestrator.js`、`server/api/ai/providers.js`、`server/api/ai/prompt.js`
- P1：`server/api/ai/cache.js`、`server/api/ai/queue.js`、`server/api/ai/scheduled.js`、`server/scheduler-tick.mjs`、`server/scheduler.mjs`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0011_ai_service_and_child_fields.sql`、`migrations/0014_parent_ai_service_settings.sql`、`migrations/0015_ai_report_commentaries.sql`、`migrations/0016_ai_generation_queue.sql`、`migrations/0017_ai_scheduled_refresh_runs.sql`、`migrations/0018_system_error_logs_and_ai_queue_controls.sql`、`tests/ai.test.ts`、`tests/api.test.ts`
- 主要调用链：settings load/save -> `/parent/ai-service`; model/test -> `/parent/ai-service/models|test`; preview -> `/parent/ai-service/preview`; preview/cache -> `/parent/ai-service/preview/cache`; scheduler -> `server/api/ai/scheduled.js` -> queue/orchestrator/cache。
- 相关状态：`parent_ai_service_settings`、`ai_child_greetings`、`ai_report_commentaries`、`ai_generation_queue`、`ai_scheduled_refresh_runs`、`system_error_logs`、`system_settings.cleanup_last_stats_json`
- 相关接口：`GET/PATCH /api/parent/ai-service`、`POST /api/parent/ai-service/models`、`POST /api/parent/ai-service/test`、`POST /api/parent/ai-service/preview`、`POST /api/parent/ai-service/preview/cache`
- 修改注意事项：AI 预览默认不写缓存（`{ cache: false }`）；设置页 draft state 不能被轮询覆盖；新增 schema 要同时考虑 runtime ensure，且同一 DB 实例只执行一次、失败后允许下次重试；scheduled 使用管理员时区和已完成周期；周/月评语与 HTML/卡通报告复用同一份当前及上期数据，使用已审核通过率，并包含驳回原因、积分来源、必做异常和下一周期行动；预览替换缓存不触发新 AI 调用。
- 2026-12-22：文本按用途、内容版本、地址、模型与对应提示词生成缓存标识，密钥不参与。旧寄语及同孩子同周期同类型旧评语标记“等待更新”。保存返回 refresh，家长确认后 POST `/api/parent/ai-service/refresh`，GET 同路径只读本家庭当前周期队列统计。服务端按新配置和周期复核、复用队列行并撤销旧租约。预览替换必须回传 target 校验孩子、类型、周期和配置版本。已完成图片不自动重绘。
- 最近更新时间：2026-07-22

## 13. AI 图片、漫画报告、打印清单图与日程表图

- 2026-12-22：沿用第 12 节家庭隐私版本。隐藏时标题改为单份文档内的编号，省略计划、描述和补救文字，漫画不取或转发评语。已完成图片保留。

- 2026-11-13：官方绘图请求使用 `output_format`，第三方保持 `format`；校验官方响应格式及已知图片文件头与请求格式一致。三类图片任务共用脱敏上游错误诊断，401 不重试；绘图密钥保持独立，页面提示留空保留旧值及生成使用已保存配置。

- 功能说明：家长配置图片 AI，生成周/月漫画报告图片，生成孩子打印清单图，生成日程表插画图，并轮询异步任务状态；日程图 prompt 会包含每个时段的计划文本和可完成任务。
- 用户入口：家长 AI 设置/孩子报表或打印相关按钮。
- P0：`src/ParentApp.tsx`、`server/api/routes/parent.js`、`server/api/ai/cartoon-queue.js`、`server/api/ai/orchestrator.js`、`server/api/ai/providers.js`
- P1：`server/api/ai/prompt.js`、`server/api/ai/cache.js`、`server/api/ai/index.js`、`server/api/utils.js`、`src/types/api.ts`
- P2：`migrations/0019_parent_ai_image_settings.sql`、`migrations/0020_parent_delegates_operator_cartoon_jobs.sql`、`migrations/0021_remediable_criticism_daily_greeting_checklist_images.sql`、`migrations/0023_child_schedule.sql`、`migrations/0025_child_schedule_plan_html.sql`、`tests/ai.test.ts`、`tests/api.test.ts`
- 主要调用链：`ParentApp.generateCartoonReport` -> `/parent/ai-service/cartoon-report` -> queue -> provider image generation -> polling `/parent/ai-service/cartoon-report/:jobId`; checklist image -> `/children/:id/print-checklist-image` -> polling job endpoint; schedule image -> `/children/:id/schedule-image` -> polling job endpoint。
- 相关状态：`parent_ai_service_settings.image_*`、`ai_cartoon_report_jobs`、`ai_print_checklist_image_jobs`、`ai_schedule_image_jobs`、`system_settings.cleanup_last_stats_json`
- 相关接口：`POST /api/parent/ai-service/cartoon-report`、`GET /api/parent/ai-service/cartoon-report/:jobId`、`POST /api/children/:id/print-checklist-image`、`GET /api/children/:id/print-checklist-image/:jobId`、`POST /api/children/:id/schedule-image`、`GET /api/children/:id/schedule-image/:jobId`
- 修改注意事项：图片 AI 配置和文本 AI 配置分开；前端轮询有 abort controller；不要把生成结果持久化到新存储，除非用户明确要求。卡通报告按亮点/问题/下一步组织并带上上期对比；清单图只使用启用配置并突出必做和奖励条件；所有图片 prompt 对超量内容明确写出省略数量，不静默截断；日程图将 `plan_html` 转为纯文本并标记当前模板；已有完成图片保留，重新生成后才使用新内容。
- 最近更新时间：2026-07-22

- Maintenance note (2026-06-30): AI queue/job history uses `ai_job_retention_days` (default 92). Daily maintenance deletes only completed/failed rows older than the cutoff from `ai_generation_queue`, `ai_scheduled_refresh_runs`, `ai_cartoon_report_jobs`, `ai_print_checklist_image_jobs`, and `ai_schedule_image_jobs`; pending/processing rows and user-visible AI content caches are retained. Admin `/admin/maintenance-stats` surfaces latest cleanup counts, backlog, and recent failure rate across these tables.

## 14. 孩子日程表

- 功能说明：孩子编辑每日日程表设置（时段增删、每个时段的“计划”富文本、任务拖入/移除），所有时段共用一个任务卡片池；任务达到本周期可完成次数上限后从任务池移除。家长打印日程表、绘制日程表插画。日程表为每日模板结构，独立于清单/报表。日程表绘图有独立提示词。
- 用户入口：孩子端"日程表设置"标签页、任务墙右上角"日程表显示"开关、家长报告弹窗中"打印日程表/绘制日程表"。
- P0：`src/ChildApp.tsx`、`src/ParentApp.tsx`、`server/api/routes/child.js`、`server/api/routes/parent.js`
- P1：`server/api/utils.js`、`server/api/ai/cartoon-queue.js`、`server/api/ai/orchestrator.js`、`server/api/ai/cache.js`、`server/api/ai/index.js`、`src/types/api.ts`、`src/styles.css`
- P2：`migrations/0023_child_schedule.sql`、`migrations/0024_child_schedule_drop_unique.sql`、`migrations/0025_child_schedule_plan_html.sql`、`tests/migration.test.ts`、`tests/api.test.ts`
- 主要调用链：`ChildApp.scheduleTab` -> GET/PUT `/child-schedule`; `ParentApp.exportChildSchedulePrint` -> window.open `/children/:id/schedule-print`; `ParentApp.generateScheduleImage` -> POST `/children/:id/schedule-image` -> queue -> polling -> GET `/children/:id/schedule-image/:jobId`
- 相关状态：`child_schedule_slots.plan_html`、`child_schedule_items`、`ai_schedule_image_jobs`、`parent_ai_service_settings.schedule_image_prompt`
- 相关接口：`GET/PUT /api/child-schedule`、`GET /api/children/:id/schedule-print`、`POST /api/children/:id/schedule-image`、`GET /api/children/:id/schedule-image/:jobId`
- 修改注意事项：日程表只有孩子可编辑、家长只读查看；每个时段包含“计划”和“可完成任务”两行；计划富文本保存为受限 HTML，前端编辑器避免在输入中重写 DOM 以保留光标位置，加载日程时必须映射后端 `plan_html`；打印和绘图都必须标记为当前每日模板，任务卡片显示周期最多次数及必做次数；任务拖入日程表不改变积分/任务提交流程；任务卡片池使用任务自身 `limitCount/limit_count` 作为可安排次数口径，不使用必做 `required_count`；日程表绘图排队使用独立 `ai_schedule_image_jobs` 表并由 scheduler 恢复过期任务；`PUT schedule` 原子替换事务；验证时段不重叠、任务属于该孩子。
- 最近更新时间：2026-07-22

## 15. 配置导入导出与开发测试入口

- 功能说明：家长导出/导入家庭配置，开发模式下重置当前家长进度。导出配置会保留任务/奖励的孩子分配显示名、必做任务规则、奖励前置任务标题和成就指定任务标题，导入时按当前家庭的孩子名、分类名和任务标题重新映射。
- 用户入口：家长设置中的导入导出按钮和开发隐藏重置入口。
- P0：`src/ParentApp.tsx`、`server/api/routes/shared.js`
- P1：`server/api/utils.js`、`server/api/routes/parent.js`、`src/types/api.ts`
- P2：`migrations/*.sql`、`tests/api.test.ts`、`tests/migration.test.ts`
- 主要调用链：export -> `/config/export`; import -> `/config/import`; dev reset -> `/testing/reset-parent-progress`
- 相关状态：家庭配置相关表、任务/奖励/成就/反馈模板/孩子分配关系
- 相关接口：`GET /api/config/export`、`POST /api/config/import`、`POST /api/testing/reset-parent-progress`
- 修改注意事项：导入必须保持跨家庭隔离和去重策略；已实现：任务配置导入导出应保留 `grading_mode` 和 `completion_standards_json`；开发重置只应在开发环境可用；`migrations/*.sql` 属 P2，只有 schema 兼容排查或导入格式变化时读取；跨库可移植配置不要依赖旧数据库内的任务/孩子 ID，优先使用 `assignee_names`、`task_title`、`target_task_title` 等名称映射。
- 最近更新时间：2026-06-15


## 16. 配置组

- 功能说明：家长在设置页保存、重命名、更新、删除和激活配置组，并可一键清空当前任务配置、奖励配置、成就称号、表扬与批评条款；配置组快照包含四类配置，最多保存 5 个。
- 用户入口：家长设置页顶部“配置组”面板。
- P0：`src/ParentApp.tsx`、`server/api/routes/shared.js`、`server/api/utils.js`
- P1：`src/types/api.ts`、`src/styles.css`
- P2：`migrations/0026_config_groups.sql`、`tests/api.test.ts`、`tests/migration.test.ts`
- 主要调用链：`ParentApp.load` -> `/config-groups`；保存/重命名/更新/激活/删除/清空当前配置 -> `handleSharedRoutes` -> config group helpers；激活使用事务覆盖四类设置并保留历史记录；清空当前配置复用同一软删除/停用语义但不删除配置组快照。
- 相关状态：`config_groups`、`task_categories`、`tasks`、`rewards`、`achievements`、`feedback_templates`。
- 相关接口：`GET/POST /api/config-groups`、`PATCH/DELETE /api/config-groups/:id`、`POST /api/config-groups/:id/refresh`、`POST /api/config-groups/:id/activate`、`POST /api/config/clear-current`。
- 修改注意事项：配置组激活是覆盖当前四块设置而非普通导入；任务快照要保留完成程度给分档位；当前业务配置采用软删除/停用以保留历史记录；配置组删除只删除保存的快照；一键清空只清当前可编辑四块配置，不清孩子账号、历史提交、兑换、积分账本或配置组快照；每个家长最多 5 个配置组。
- 最近更新时间：2026-06-25

## 17. 任务集与延迟积分结算

- 功能说明：家长可把赚取积分任务组成有标题、说明和 Emoji 的任务集。新建任务集使用每日、每周或每月自然周期；成员按自身周期、可做星期与必做次数累计。当前周期结束且无待审后由调度结算，未达成由家长决定补发或作废。旧版逐轮任务集仍有独立审核结算路径。
- 用户入口：家长“规则”页任务集、待处理审核、儿童任务墙、通知中心、打印清单与配置导入导出。
- P0：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`server/api/routes/{parent,child,shared}.js`、`server/api/utils.js`
- P1：`src/components/Shell.tsx`、`src/types/api.ts`、`server/api/ai/orchestrator.js`
- P2：`migrations/0035_task_sets.sql`、`migrations/0037_task_set_windows.sql`、`migrations/0038_recurring_task_set_windows.sql`、`tests/task-sets.test.ts`、`tests/concurrency.test.ts`、`tests/migration.test.ts`
- 主要调用链：任务集管理 -> `/task-sets`; 孩子提交时快照 `task_set_id` -> `/task-submissions`; 逐轮审核 -> `/task-submissions/:id/review`; 时间窗结算 -> `schedulerTick` -> `settleTaskSetWindows`; 未达成决定 -> `/task-set-settlements/:id/resolve`。
- 相关状态：`task_sets.settlement_mode/window_type/window_*`、`task_sets.recurrence_started_at/recurrence_stopped_at`、`task_set_members`、`task_set_settlements.status/cycle_key/cycle_*_at`、`task_set_settlement_items`、`task_submissions.task_set_id`、`task_submissions.approved_points`、`point_ledger`。
- 相关接口：`GET/POST /api/task-sets`、`PATCH/DELETE /api/task-sets/:id`、`PATCH /api/task-set-settlements/:id/resolve`、`PATCH /api/task-submissions/:id/review`、`GET /api/dashboard/{parent,child}`、`GET/POST /api/config/{export,import}`。
- 修改注意事项：一个任务只能归属一个任务集，成员必须为本家庭启用的赚取积分任务且共同适用至少一个孩子。新建和编辑经 `taskSetWindowInput`，缺省或不支持的周期按每日处理，旧自定义日期参数不会创建指定日期窗。每日仅允许日任务，每周允许日/周任务，每月允许日/周/月任务；停用会截断当前周期且同一自然周期不得重新启用。每个循环结算以任务集、儿童和 `cycle_key` 唯一，完成程度分数以审核时 `approved_points` 快照为准；成功统一记任务集账本，补发改记单任务账本，作废只消费结算明细；历史清理不得删除未消费提交。配置导出包含成员引用、模式和窗口字段，普通导入的循环任务集默认停用。任务集子任务复选列表最大高度为 240px并在内容超出时内部滚动，移动端保持相同行为。Docker 镜像构建会以原生 Node 语法检查 `server/api/utils.js`；Vite/Vitest 转换通过不等价于生产 ESM 可解析。
- 2026-12-22：周期进度用 `completed`，逐轮用 `approved`，家长待审和通知按提交所属周期。任务集 PATCH、DELETE、分类连带删除和配置覆盖在事务中检查未结算进度，包含待决定。保留改名、说明、图标、纯排序及显式停用路径。旧逐轮与指定日期窗测试直接构造历史记录。旧文件普通导入缺少周期时按成员最长周期推断，显式指定的周期仍校验兼容性。
- 最近更新时间：2026-12-22


## 全等级审计修复维护补充（2026-09-08）

- 登录与会话：主家长停用同时阻断孩子及协管登录/会话；恢复保留孩子原状态。
- 积分与成就：兑换快照记录实际扣分，取消/退款共用查询，未知历史金额拒绝猜测；晚审核仅冲回净处罚。赚取白名单为任务、任务集、未撤回表扬；旧归档缺失不能证明无批评，既有成就不撤销。
- 周期结算：无时区 SQLite 时间按 UTC；业务日期显式偏移；`domain.ts`/`.js` 同步。必做从当前规则生效周期分批补算，`task_required_settlement_progress` 保存进度；星期按所属周期判断，补救期限从实际补算时开始。
- 配置导入导出：v5 文件任务引用优先，旧文件按标题和周期匹配，歧义或非法关联返回条目并回滚。任务、奖励、反馈、窗口共用校验；普通合并/配置组覆盖，循环任务集普通导入后停用。档位、零分、启停、关联及去重分配均需往返回归。
- 并发 P0：`server/sqlite-db.mjs`、对应业务路由、`server/api/utils.js`；事务所属隔离与 BEGIN IMMEDIATE，读取检查和状态转换同事务，通知仅由成功转换者写入。P2：`tests/business-hardening.test.ts`、`tests/helpers/concurrent-request.mjs` 验证真实独立进程竞争。
- 归档：分家庭/孩子/业务月小批原子归档，事实保存可核实收入和日期；可变业务依赖保留。`historicalActivityIncomplete` 说明旧数据缺失，不能用月净额估计收入。P2：0039–0041 迁移和 `tests/migration.test.ts`，必须兼顾运行时 ensure。
- AI：scheduled 批次事务与补漏；queue/cartoon-queue 文本及三类图片令牌保护结果、缓存、失败和重试；家庭/孩子有效性在入队、执行及提交检查；提供商请求置于事务外。P2：`tests/ai-recovery.test.ts`，只用 mock。
- UI：当前工作区重试并保留旧数据；日程读取失败禁止保存；AI 草稿不被加载覆盖；多控件 fieldset/legend，更多规则编辑自动展开。打印继续展示完整任务集成员规则并共享截止摘要。
- 验收状态及限制以 `BUSINESS_AUDIT.md` 修复验收表为准，原审计复现不是当前缺陷清单。

## 长期功能（2026-12-23）

四项入口均在 `src/ParentApp.tsx`。定向测试 P2 为 `tests/long-term.test.ts` 和 `tests/migration.test.ts`。迁移 0045–0047 同时由对应模块运行时初始化。

### AI 任务草稿

- P0 为 `src/components/TaskDrafts.tsx`、`server/api/drafts.js`、`server/api/routes/parent.js`。P1 为 AI cache 与 providers，P2 为 0045_task_batches。
- 规则页使用本地模板或 POST /parent/task-drafts，隐藏自由文本时禁止生成。单项和多项确认后 POST /tasks/batch，共用 createOneTask、事务和家庭批次去重。模型只能提供标题与说明。

### 家长推送、只读事件

- P0 为 `src/components/Delivery.tsx`、`public/parent-push.js`、`server/api/delivery.js`、`server/api/push.js`、`server/api/router.mjs` 和 `server/index.mjs`。P1 为 auth、shared、Dockerfile 和 Compose。P2 为 0046_delivery。
- 设置页 /parent/delivery 按登录人和会话管理推送。求助即时，其他默认合并五分钟。HTTP 进程写后触发并每十秒检查，SQLite 租约防止并发重复领取。推送由当前会话读取 /parent/delivery/summary。未读数不能代替五类待办。
- 主家长独立授权 GET /events 与可选 Webhook，只开放勾选类别的状态和数量。令牌摘要、目标、签名密钥不参与家庭导出。授权收窄或撤销废弃原重试。配置与验签见 DOCKER_DEPLOY.md。

### 日、周、月轮值

- P0 为 `src/components/Rotation.tsx`、`src/ChildApp.tsx`、`server/api/rotation.js`、parent、child、shared 路由和 utils.js。P1 为 AI orchestrator、配置导入导出；P2 为 0047_rotations、账本与并发测试。
- POST /tasks/rotation 支持预览、开始、跳过、互换、代班和下期停止。按系统时区计算所属周期，提交后锁定，必做补算依历史当值人判定。跳过免扣，代班者承担本期责任。配置快照和导出停用轮值任务，不复制排班。
