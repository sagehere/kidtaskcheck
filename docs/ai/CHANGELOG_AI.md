# 2027-01-01

- 类型：故障排查与稳定性修复
- 任务：排查部署更新后跨天访问出现儿童端异常、家长自动退出登录且重新登录回跳登录页的问题，并对认证会话、缓存、跨天维护与每日任务集边界进行全面修复与加固。
- 修改文件：`server/api/utils.js`、`server/api/routes/auth.js`、`server/api/router.mjs`、`server/sqlite-db.mjs`、`src/lib/domain.ts`、`src/lib/domain.js`、`src/api/client.ts`、`src/App.tsx`、`tests/security-hardening.test.ts`、`docs/ai/FEATURE_INDEX.md`。
- 行为摘要：
  - API 响应默认加 `Cache-Control: no-store`，前端 `api()` 强制 `credentials: "same-origin"`、`cache: "no-store"` 并校验 JSON 响应结构，防止反向代理/浏览器缓存 `/api/auth/me` 空结果或非 JSON 200 响应导致登录回跳死循环。
  - 新增 `cookies()` 与 `findActiveSession()`：兼容请求头中存在多个同名 `session` Cookie（防止旧/冲突 Cookie 遮蔽新登录会话）；统一用 `datetime(expires_at)` 做格式无关的过期比较与清理；`POST /api/auth/login` 跳过旧会话解析；`sessionCookie()` 在浏览器 `Origin`/`Referer` 为 `http:` 时不下发 `Secure` 属性。
  - 修复 `reportWindowRange("daily", ...)` 原先落入周窗的跨天缺陷，确保每日任务集跨天零点准确重置；补全 `hardDeleteSoftDeleted` 对 `task_set_members`、`task_help`、`submission_requests`、`task_submission_deadline_exemptions` 的外键引用检查，避免跨天维护任务外键报错；`SqliteDatabase` 在 `prepare()` 遇到 DDL 时同步清空语句缓存并对 `ROLLBACK` 做容错。
  - 前端 `App.tsx` 区分“未登录”与“服务端/网络异常”（后者展示重试页而非静默退回登录页），并在 `POST /auth/login` 后立即校验 `GET /auth/me`，若 Cookie 未生效则直接提示排查方向。

# 2026-12-30

- 类型：架构加固、性能工程优化与业务深度精简
- 任务：结合工程与业务双维度审查结果，一次性完成安全/稳定性加固、前后端模块化与性能瘦身、CI/Docker 工程门禁及业务流程精简，所有变更保留在本地供检阅。
- 修改文件：
  - 安全与稳定性：`server/api/lib/security.js`、`server/index.mjs`、`server/runtime-env.mjs`、`server/sqlite-db.mjs`、`server/scheduler.mjs`、`server/scheduler-tick.mjs`、`server/api/router.mjs`、`server/api/routes/{auth,admin,parent,child,shared}.js`、`server/api/ai/providers.js`、`scripts/sqlite-migrate.mjs`。
  - 业务精简与拆分：`migrations/0049_business_simplification.sql`、`server/api/lib/{task-sets,config-port,reports}.js`、`server/api/leave.js`、`server/api/trial.js`、`server/api/utils.js`、`server/api/ai/{cache,cartoon-queue,orchestrator,scheduled,prompt,index}.js`；删除 `server/api/{delivery,push,rotation,drafts}.js`、`src/components/{Delivery,Rotation,TaskDrafts}.tsx`、`public/parent-push.js`、`tests/long-term.test.ts`。
  - 前端瘦身与模块化：`scripts/build-emoji-data.mjs`、`src/lib/emojiData.ts`、`src/components/EmojiSelect.tsx`、`src/App.tsx`、`src/AdminApp.tsx`、`src/ChildApp.tsx`、`src/ParentApp.tsx`、`src/parent/{shared,TodayPanels,FamilyPanels,RulesPanels,ReportsPanels,SettingsPanels}.tsx`、`src/components/{Leave,LedgerModal,UI}.tsx`、`src/lib/ledgerView.ts`、`src/api/client.ts`、`src/types/api.ts`。
  - 工程化与部署：`scripts/sync-domain.mjs`、`src/lib/domain.js`、`vite.config.mjs`、`package.json`、`package-lock.json`、`Dockerfile`、`docker-compose.yml`、`.github/workflows/{ci,docker-image}.yml`。
  - 测试与文档：新增 `tests/security-hardening.test.ts`，同步全部既有测试及 `docs/ai/{PROJECT_INDEX,FEATURE_INDEX,CHANGELOG_AI}.md`、`README.md`、`DOCKER_DEPLOY.md`、`USER_MANUAL.md`。
- 行为摘要：
  - 安全/稳定：修复打印报表 XSS 并补全全局安全头与 CSP；全面封堵 SSRF（IPv6、CGNAT、十进制 IP、0.0.0.0、DNS 内网解析）；默认仅信任 `req.socket.remoteAddress`（`TRUST_PROXY=true` 才读代理头）；`sessions.token` 改为 SHA-256 哈希存储（兼容旧明文平滑升级）；密码最低 6 位且恒定时间校验，改密吊销旧会话；支持 `DATA_ENCRYPTION_KEY` AES-256-GCM 静态加密 AI API Key；增加优雅停机、多 `Set-Cookie`、畸形 URI 返回 400、2MB JSON 限制、事务化迁移、调度防重入锁与 SQLite LRU 语句缓存。
  - 性能/前端：`AppErrorBoundary` 全局兜底；`ChildApp` 隔离 `DeadlineCountdown` 消除每秒全局重渲染；`EmojiSelect` 产物从 1,313 kB 缩减至 34.01 kB；`ParentApp` 按 5 个工作区模块化拆分。
  - 业务精简：仅保留站内通知中心；AI 保留文本 AI + 周/月报漫画绘图；直接删除多孩轮值、管理员图库、配置组、AI 任务草稿、清单/日程绘图、家庭合作目标、今日批量免扣、冻结/补救状态机；任务集改为“基础分即发 + 集齐额外奖励”；昨日回顾改为非阻塞可选提醒；请假改为一步直达；日程改为纯文本；配置仅保留 JSON 备份导出/事务覆盖导入/清空。
- 验证：
  - `npm run check:domain && npm run check:server && npm run build`（0 报错、0 chunk 告警）
  - `TZ=UTC npm test`（24 个测试文件、242 项通过）
  - `TZ=Asia/Shanghai npm test`（24 个测试文件、242 项通过）
  - 临时 SQLite 迁移/校验（50 条迁移 `integrity: ok`、`foreignKeyViolations: 0`）与独立 Node HTTP 冒烟测试通过。

# 2026-09-09

- 类型：功能优化
- 任务：简化任务集为每日、每周、每月目标，并在儿童端展示任务集进度条。
- 修改文件：`server/api/{utils.js,routes/parent.js}`、`src/{ParentApp,ChildApp}.tsx`、`src/styles.css`、任务集迁移与功能索引。
- 行为：家长不再配置逐轮、指定日期或额外参与星期；任务集按子任务规则累计并在达标后统一结算，儿童端区分已完成与待审核进度。

- 类型：功能优化
- 任务：儿童成就墙最多展示 3 个称号，支持从仓库自主替换。
- 修改文件：`src/ChildApp.tsx`、`server/api/{utils.js,routes/child.js}`、`tests/api.test.ts`、功能索引。
- 行为：新成就在有空位时自动展示，满额时进入仓库；历史超额保留最新三个；展示请求在事务内校验名额并返回 `ACHIEVEMENT_DISPLAY_LIMIT`。
- 验证：`npm test -- --run tests/api.test.ts`、`node --check server/api/utils.js`、`node --check server/api/routes/child.js`、`npm run build`。

# 2026-08-31

- 类型：功能新增
- 任务：为时间窗任务集增加循环每周、每月模式，并保留逐轮与指定日期窗。
- 修改文件：`migrations/0038_recurring_task_set_windows.sql`、`server/api/utils.js`、`server/api/routes/{parent,shared}.js`、`src/{ParentApp,ChildApp}.tsx`、`tests/{task-sets,migration}.test.ts`、功能索引。
- 行为：循环任务集按系统时区自然周/月自动重置、按成员自身周期延迟结算；首个不完整周期不追溯已开始的成员周期。停用截断当前周期，同一自然周期不能重新启用；旧周期待审或待决定独立于后续周期。结算按任务集、儿童、周期唯一并支持按周期补发或作废；导入循环配置默认停用。
- 验证：`node --check server/api/utils.js`、`node --check server/api/routes/parent.js`、`node --check server/api/routes/shared.js`、`npm run build`、`npm test`（175 项通过）。

- 类型：部署热修复
- 任务：修复 Docker 运行镜像启动时 `server/api/utils.js` 的重复 ESM 导入错误。
- 修改文件：删除重复导入；Dockerfile 增加原生 Node 语法检查；同步任务集功能索引。
- 验证：`node --check server/api/utils.js`；`npm run build`；`npm test`（171 项通过）。本机 Docker Desktop Linux 引擎未启动，镜像构建待 GitHub Actions 执行。

- 类型：功能新增与缺陷修复
- 任务：合并周/月报内容设置，新增时间窗任务集，修复 Emoji 符号偶发加载空白。
- 修改文件：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/components/EmojiSelect.tsx`、`server/api/{utils.js,routes/{parent,child,shared}.js}`、`server/scheduler-tick.mjs`、`migrations/0037_task_set_windows.sql`、任务集测试与功能索引。
- 行为：报表和任务集区域默认收起；周/月报统一保存相同章节开关。时间窗任务集在系统时区下按日期、星期与任务周期累计审核积分，scheduler 自动结算成功目标；未达成项由家长选择补发或作废。Emoji 懒加载失败时保留常用符号并支持重试。
- 验证：`npm run build`；`npm test -- --run tests/task-sets.test.ts tests/scheduler.test.ts`；`npm test`（171 项通过）。

- 类型：功能优化
- 任务：家长自定义打印清单、周报和月报的展示内容；优化规则配置交互与启用状态筛选。
- 修改文件：迁移、家长报表路由与工具、家长端 UI 与类型、API/迁移测试、功能索引。
- 行为：设置默认全部启用，仅影响 HTML 打印清单与周/月报，不影响统计、日程打印、AI 图片、缓存或定时生成。
- 验证：npm run build；npm test -- --run tests/api.test.ts tests/migration.test.ts。

# 2026-08-26

- 类型：界面与交互重构
- 任务：将三个角色应用接入统一的温暖家庭风格设计系统与响应式导航，重组家长和管理员的功能入口。
- 修改文件：
  - `src/components/Shell.tsx`：新增可复用的桌面侧栏、平板图标轨道和移动端底部导航。
  - `src/ParentApp.tsx`：调整为今日、家庭、规则、报告、设置五个工作区，移除直接操作 DOM 的设置折叠实现。
  - 规则页默认以既有配置为主，新增表单改为按需展开，减少长页面初始密度。
  - 家长端按工作区拆分加载：首屏只加载待办所需数据，规则与设置延迟读取，变更后刷新当前工作区。
  - `src/ChildApp.tsx`、`src/AdminApp.tsx`：接入角色导航并保留既有功能页。
  - `src/styles.css`：追加设计令牌、响应式布局、可见焦点和减少动态效果支持，登录页不再使用外部背景图。
  - `tests/navigation.test.tsx`：新增共享导航静态渲染验证。
  - `docs/ai/FEATURE_INDEX.md`：记录新的 UI 维护入口。
- 验证：`npm run build`；`npm test`（165 项通过）。

# 2026-08-21

- 类型：维护规约
- 任务：记录沙箱环境下 GitHub 推送成功的重试与核验方式。
- 修改文件：`AGENTS.md`、`docs/ai/CHANGELOG_AI.md`。
- 行为：常规沙箱推送未实际更新远端时，使用 `rtk git push origin main` 的沙箱外执行权限重试，并以 `git ls-remote origin refs/heads/main` 与本地 `HEAD` 一致作为成功标准。

- 类型：界面优化
- 任务：任务集编辑时将子任务复选列表限制为固定高度并支持内部滚动。
- 修改文件：`src/ParentApp.tsx`、`src/styles.css`、`docs/ai/FEATURE_INDEX.md`。
- 行为：保留原有多选顺序与计算逻辑；子任务超过 240px 时仅列表区域显示纵向滚动条，桌面和移动端一致。
- 验证：`rtk npm run build`。

- 类型：功能新增
- 任务：支持多任务组成任务集，并在所有成员审核通过后一次性结算实际积分。
- 修改文件：`migrations/0035_task_sets.sql`、`server/api/{utils.js,routes/{parent,child,shared}.js,ai/orchestrator.js}`、`src/{ParentApp,ChildApp}.tsx`、`src/components/Shell.tsx`、`src/types/api.ts`、`tests/task-sets.test.ts`、功能索引。
- 行为：提交时快照所属任务集；审核通过的成员仅记录实际审核积分，按孩子和成员最早未消费记录配对，一轮凑齐后创建唯一任务集账本。任务集管理、儿童任务墙、待处理、消息来源、打印/AI 清单和配置快照均展示任务集；进行中进度会锁定成员及分配结构，历史提交和未结算记录不会被清理。
- 验证：`rtk npm run build`、`rtk npm test -- --run tests/task-sets.test.ts` 与 `rtk npm test`。

# 2026-08-16

- 类型：缺陷修复
- 任务：修复儿童已签收昨日回顾后再次登录仍短暂出现“正在准备昨日表现回顾”的闪屏。
- 修改文件：`src/ChildApp.tsx`、`tests/child-app.test.tsx`、`docs/ai/FEATURE_INDEX.md`。
- 原因与行为：原回顾加载状态首帧固定为 `true`，尚未取得服务端签收结果便渲染回顾占位；现改为首个面板响应前只显示通用加载状态，且仅在服务端返回真实回顾对象时展示回顾弹窗。
- 验证：`npm test -- --run tests/child-app.test.tsx tests/daily-review.test.ts`（8 项）和 `npm run build` 通过。

- 类型：功能优化
- 任务：优化儿童端昨日回顾的重进倒计时、扣分展示优先级和签收后重进行为。
- 修改文件：
  - `src/ChildApp.tsx`、`src/styles.css`：首次面板加载标记未签收回顾，优先突出实际处罚扣分。
  - `server/api/utils.js`、`server/api/routes/child.js`：仅首次面板加载时重置未签收回顾的展示时间；已签收回顾保持短路，不重新生成清单。
  - `tests/daily-review.test.ts`：覆盖轮询不重置、重进重置、签收后重进和扣分分类场景。
  - `docs/ai/FEATURE_INDEX.md`：更新儿童端昨日回顾入口与行为说明。
- 验证：`npm test -- --run tests/daily-review.test.ts`、`npm run build`。

# 2026-08-15

- 类型：功能修复与配置新增
- 任务：修复必做任务凌晨结算延迟一天进入昨日表现回顾，并允许家长逐个儿童控制回顾开关和阅读时间。
- 修改文件：`server/api/{utils.js,routes/{child,parent}.js}`、`src/{ParentApp.tsx,types/api.ts}`、`migrations/0034_child_daily_review_settings.sql`、`tests/{daily-review,migration}.test.ts`、功能索引。
- 行为：儿童待签收回顾加载前只结算该儿童的必做任务；扣分账本、通知和结算记录归属上一业务日，补救截止仍按实际结算时间计算；阅读时间支持 0–300 秒并即时生效，关闭时解除儿童端遮罩与写操作限制。
- 验证：`rtk npm run build`；`rtk npm test`（158 项）通过。

# 2026-08-04

- 类型：功能新增
- 任务：儿童每日首次进入时签收昨日积分与表扬回顾，并合并确认昨日消息中心通知。
- 修改文件：`src/ChildApp.tsx`、`src/{styles.css,types/api.ts}`、`server/api/{utils.js,router.mjs,routes/child.js}`、`migrations/0033_child_daily_reviews.sql`、`tests/daily-review.test.ts`、功能索引。
- 行为：回顾按系统时区固定昨日窗口和首次展示时刻，30 秒后才允许签收；未签收时服务端拦截儿童写操作；签收后同步标记昨日任务审核、奖励状态、反馈等所有未读消息为已读。
- 验证：`rtk npm run build`；`rtk npm test`（155 项）通过。

- 类型：功能新增
- 任务：家长可解除或撤销当前周期的任务提交截止时间。
- 修改文件：`src/{ParentApp,ChildApp}.tsx`、`server/api/{utils.js,routes/{parent,child,shared}.js}`、`migrations/0032_task_submission_deadline_exemptions.sql`、相关 API/迁移测试和功能索引。
- 行为：按任务自身周期保存解除记录；提交接口和孩子任务卡同步跳过截止锁定，但继续执行星期和次数限制；周期任务自动随下一周期失效，一次性任务持续到撤销。
- 验证：`rtk npm test -- tests/api.test.ts tests/migration.test.ts`（73 项）、`rtk npm run build` 通过。

- 类型：维护规约
- 任务：记录 GitHub HTTPS 推送故障的代理与认证排查顺序。
- 修改文件：`AGENTS.md`。
- 行为：本机 GitHub 流量固定使用 `socks5://127.0.0.1:10808`；先验证 `git ls-remote`，不再仅因 `gh auth status` 失败要求重复授权。
- 验证：`git ls-remote origin HEAD` 与 `git push origin main` 已确认成功。

- 类型：功能修复
- 任务：每日任务支持按时分设置提交截止时间，截止后于次日零点自动解锁。
- 修改文件：`src/ParentApp.tsx`、`src/lib/domain.{ts,js}`、`server/api/routes/parent.js`、相关 API/领域测试和功能索引。
- 行为：每日规则使用 `{ time: "HH:mm" }`；家长表单显示原生时间输入，儿童端复用既有截止倒计时和提交接口拦截。
- 验证：`rtk npm test -- --run tests/domain.test.ts tests/api.test.ts`（88 项）、`rtk npm test`（153 项）、`rtk npm run build` 均通过。

- 类型：功能新增
- 任务：家长可为周、月和一次性任务设置提交截止时间，儿童端在截止后禁止提交并显示解锁倒计时或已截止状态。
- 修改文件：`src/{ParentApp,ChildApp}.tsx`、`src/components/UI.tsx`、`src/lib/domain.{ts,js}`、`server/api/{utils.js,routes/{parent,child,shared}.js}`、`migrations/0031_task_submission_deadlines.sql`、相关测试与功能索引。
- 行为：截止规则存为任务 JSON 配置，按系统时区即时计算；周/月到下一周期解锁，短月份按月末处理，一次性截止后保持可见且锁定；提交接口以 `TASK_SUBMISSION_DEADLINE_EXCEEDED` 再次强制校验；导入导出和配置组会保留规则。
- 验证：`rtk npm run build`；`rtk npm test`（152 项）。

# 2026-07-22

- 类型：报表内容优化
- 任务：统一打印清单、周/月成长报告、日程表和三类 AI 图片的数据口径，让报表支持复盘、比较和下一步行动。
- 修改文件：`server/api/routes/parent.js`、`server/api/ai/{orchestrator,prompt,cache,index}.js`、`tests/{api,ai}.test.ts`、`docs/ai/FEATURE_INDEX.md`。
- 行为：已审核通过率排除待审；周/月报增加上期对比、任务实际积分、账本来源、必做异常和行动项；规则清单只打印启用配置；日程标记为当前模板；AI 报告复用相同数据并通过内容版本失效旧评语缓存。
- 兼容性：现有接口、数据库和前端入口不变；已有图片保留，重新生成后使用新提示词。
- 验证：`rtk npm test`（147 项）；`rtk npm run build`。

- 类型：全项目保守优化
- 任务：降低家长/孩子空闲轮询、批量消除列表来源和配置关系的 N+1 查询、缓存 SQLite schema 自修复、让 scheduler 恢复日程图片队列，并缩减生产镜像运行层。
- 修改文件：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/components/Shell.tsx`、`server/api/utils.js`、`server/api/routes/shared.js`、`server/api/routes/child.js`、`server/api/ai/{cache,queue,scheduled,cartoon-queue}.js`、`server/scheduler-tick.mjs`、`Dockerfile`、`.dockerignore` 与相关测试/索引。
- 兼容性：新增 `GET /api/notifications?summary=1`；`GET /api/dashboard/child` 增加 AI 问候字段；保留 child summary 和原通知列表接口。
- 验证：`rtk npm run build`；`rtk npm test`（144 项）。Dockerfile 静态检查确认 runtime 未复制或安装 `node_modules`；实际镜像构建受本机 Docker Desktop Linux 引擎未运行阻断。

- 类型：维护规则
- 任务：后续推送默认直接推送 `main`，未经用户明确要求不得创建分支。
- 修改文件：`AGENTS.md`。
- 验证：规则文本检查。

- 类型：功能新增
- 任务：必做任务未达标扣分支持按条件补救。
- 修改文件：`server/api/utils.js`、`server/api/routes/parent.js`、`server/api/routes/shared.js`、`server/api/routes/child.js`、`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/types/api.ts`。
- 数据库：新增 `migrations/0030_required_task_penalty_remedies.sql`，为任务补齐补救规则字段。
- 行为：周期结算可将扣分冻结；家长可在截止前确认补救并挽回配置积分；超时后结算为正式扣分。
- 验证：`rtk npm run build`；`rtk npm test -- --run tests/ledger.test.ts tests/migration.test.ts tests/api.test.ts`。

# 2026-07-19

- 类型：缺陷修复
- 任务：必做任务跨周期审核达标后退回实际扣分，同时保留正常任务积分结算。
- 修改文件：
  - `server/api/routes/parent.js`：审核通过后按历史周期达标条件追加幂等的必做扣分冲销账本流水。
  - `server/api/utils.js`：正向必做账本显示为“必做扣分退回”。
  - `tests/ledger.test.ts`：覆盖延迟审核达标、余额限制扣分、重复审核与驳回场景。
  - `docs/ai/FEATURE_INDEX.md`：记录跨周期审核结算规则。
- 验证：`npm test -- tests/ledger.test.ts`

## 2026-06-30

- Type: bug fix / maintenance hardening
- Scope: SQLite retention, activity archives, AI job cleanup, admin maintenance visibility, report indexes, emoji lazy loading
- Summary:
  - Fixed old-ledger archive consistency so late old `point_ledger` rows update existing monthly `activity_archives` and the matching `activity_archive` ledger row instead of losing balance after detail cleanup.
  - Added `ai_job_retention_days=92` and daily cleanup for completed/failed AI queue, scheduled-run, cartoon-report, checklist-image, and schedule-image job records while keeping pending/processing jobs.
  - Hardened soft-deleted task/reward/achievement/template cleanup so rows with history or pending references are skipped instead of causing maintenance/bootstrap failures.
  - Added `db:compact` for low-frequency SQLite VACUUM/optimization during a maintenance window.
  - Added admin maintenance stats showing latest cleanup counts, AI queue backlog, and 7-day AI job failure rate.
  - Added report/ledger window indexes and runtime ensure coverage for long-running query performance.
  - Delayed loading the emoji vendor data until the emoji picker is opened.
- Business code: `server/api/utils.js`, `server/api/routes/admin.js`, `src/AdminApp.tsx`, `src/components/EmojiSelect.tsx`, `src/styles.css`, `src/types/api.ts`, `scripts/sqlite-compact.mjs`, `package.json`
- Database: `migrations/0027_ai_job_retention_setting.sql`, `migrations/0028_report_window_indexes.sql`
- Tests: `tests/maintenance.test.ts`, `tests/api.test.ts`, `tests/migration.test.ts`
- Docs: `docs/operations/SQLITE_MAINTENANCE.md`
- Verification: `rtk npm test`; `rtk npm run build`; temp-db `node scripts/sqlite-compact.mjs` smoke test

# 2026-06-23

- 类型：文档新增
- 范围：AI 项目理解说明
- 摘要：
  - 新增 `docs/ai/PROJECT_BRIEF_FOR_AI.md`，用叙事化方式说明产品心智模型、角色、技术栈、关键入口文件、主要业务域、数据不变量、维护工作流、验证命令和部署形态。
  - 明确该文件不替代 `PROJECT_INDEX.md` / `FEATURE_INDEX.md`，后续具体维护任务仍需按功能索引定位 P0/P1/P2 文件。
- 业务代码：未修改
- 验证：文档结构检查

## 2026-06-22

- 类型：缺陷修复 / UI 调整
- 范围：儿童任务墙日程表显示
- 摘要：
  - 任务墙开启“日程表显示”后，在每个日程时段任务卡片上方展示已设置的“计划”富文本内容。
  - 计划内容为空时不显示空计划块，保持原任务墙布局简洁。
  - 调整日程时段标题布局，使时间文本紧靠时段名称，并通过 `2ch` 间距保持约两格字符距离。
- 业务代码：`src/ChildApp.tsx`、`src/styles.css`
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`rtk npx tsc --noEmit`、`rtk npx vite build --config vite.config.mjs --configLoader runner`、`rtk npm test`、`rtk git diff --check`
## 2026-06-22

- 类型：缺陷修复 / UI 调整
- 范围：孩子日程表、登录页
- 摘要：
  - 修复孩子端“日程表设置”计划富文本框输入时因 React 重写 contentEditable DOM 导致光标回到开头的问题。
  - `loadSchedule()` 恢复映射后端 `plan_html` 字段，避免保存后重新拉取日程时丢失计划内容。
  - 登录页“进入系统”按钮改为在“记住我”下一行独占显示。
- 业务代码：`src/ChildApp.tsx`、`src/styles.css`
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`npm run build`

# CHANGELOG_AI

## 2026-11-13 — 官方 AI 兼容及模型选择修复

- 官方 Terra 使用 max_completion_tokens、low 推理及 4096/8192 预算，精确识别官方主机并规范根地址；第三方请求协议保持兼容。
- 预览严格处理鉴权、限流、拒答、输出上限和空响应，返回 502/504；错误摘要脱敏并限长，保留上游状态、错误码、请求 ID，失败不覆盖缓存。官方空响应不重复请求。
- 官方图片使用 output_format，校验声明格式、MIME 和已知文件头；三类图片任务展示具体错误，鉴权失败不重试。
- 模型框改为手动输入加完整下拉；地址/密钥变化清空候选及连接状态，忽略迟到结果。列表失败不再误报连接成功，增加独立绘图密钥及保存配置提示。
- 验证：AI provider、API、AI recovery 定向回归；构建及修改后端原生语法检查通过，保留现有 Emoji 大 chunk 提示。浏览器 mock 验收无需清空切换模型、地址修改后旧响应失效、手动模型草稿跨页保留。
- 未访问真实家庭数据、调用付费 AI、推送或部署；真实密钥和账号权限需上线核验，新的输出预算可能增加单次费用。

本文件记录 AI/Codex 对项目的维护历史。每次修改都应追加记录，最新记录放在顶部。

## 2026-06-22

- 类型：功能增强
- 范围：记住我、日程计划富文本与 A4 报表
- 摘要：
  - 登录页新增“记住我”，选中后使用长期滚动会话，默认登录仍保持 180 天。
  - 孩子日程表每个时段新增“计划”富文本行，并保留“可完成任务”任务卡片行；计划保存为受限 HTML。
  - 日程表打印、周/月报表和日程表绘图 prompt 同步计划文本与任务卡片信息，打印输出统一 A4 适配。
- 业务代码：`src/App.tsx`、`src/ChildApp.tsx`、`src/styles.css`、`src/types/api.ts`、`server/api/routes/auth.js`、`server/api/routes/child.js`、`server/api/routes/parent.js`、`server/api/ai/orchestrator.js`、`server/api/utils.js`
- 数据库：`migrations/0025_child_schedule_plan_html.sql`
- 测试：`tests/api.test.ts`、`tests/migration.test.ts`
- 验证：`rtk npm test`；`rtk npm run build`；`rtk git diff --check`

## 2026-06-21

- 类型：UI 布局调整
- 范围：孩子端任务墙、奖励墙、仓库、日程表设置
- 摘要：
  - 孩子端任务、奖励、仓库主列表改为随内容高度自然展开，不再使用内部滚动列表。
  - 任务墙的日程分组显示同步取消内部滚动，时段和未安排任务随页面整体展开。
  - 日程表设置补充列表高度自适应样式，避免时段列表、时段内任务和任务卡片池出现内部纵向滚动限制。
- 业务代码：src/ChildApp.tsx、src/styles.css
- 验证：rtk npm run build

## 2026-06-21

- 类型：功能调整
- 范围：孩子日程表设置 + 任务墙日程显示
- 摘要：
  - 孩子端“日程表”改为“日程表设置”，日程编辑区改为所有时段共用一个任务卡片池。
  - 任务卡片池按任务自身周期可完成次数 `limitCount/limit_count` 控制可安排数量；达到上限后从池中移除，移除已安排项后恢复。
  - 任务墙右上角新增“日程表显示”开关，打开后按日程时段组织任务，并保留“未安排任务”分组；关闭后保持原任务墙。
- 修改文件：`src/ChildApp.tsx`、`src/styles.css`
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`rtk npm run build`
## 2026-06-21

- 类型：缺陷修复
- 范围：孩子日程表（保存后不显示 + 任务加载中卡住）
- 摘要：
  - **BUG 1**：保存日程表后界面无已保存内容。根因：后端 GET `/child-schedule` 返回 snake_case 字段（`slot_id`、`task_id`、`start_minutes`、`end_minutes`），前端 `loadSchedule()` 直接透传未做字段转换，UI 用 camelCase 字段过滤匹配不上。修复：`loadSchedule()` 中将 snake_case 映射为 camelCase。
  - **BUG 2**：点击选择任务显示"加载中..."。根因：(a) `useEffect` mount 时未调用 `loadSchedule()`，首次进入日程表数据为空；(b) `toggleTaskInSlot` 创建新 item 时只有 `id/slotId/taskId` 没有 `title`。修复：mount 时调用 `loadSchedule()`；创建 item 时从 `dash.tasks` 填入 `title`。
- 修改文件：`src/ChildApp.tsx`
- 验证：build 通过，116 tests 全部通过

## 2026-06-21

- 类型：缺陷修复
- 范围：孩子日程表（BUG 修复 + 拖拽 + 多实例支持）
- 摘要：
  - **BUG 1**：`addScheduleSlot()` 未为新时段分配客户端 ID，导致后端验证"日程项引用了不存在的时段"。修复：`addScheduleSlot()` 使用 `crypto.randomUUID()` 生成 ID；后端 item 匹配增加 `(slot.id || slotId)` 兜底。
  - **BUG 2**：任务在日程表中仅显示文本按钮，无拖拽功能。修复：任务池改为卡片式 chip（显示 emoji、标题、积分）；改为可拖拽（`draggable` + `onDragStart`）；slot 区域可拖放（`onDragOver`/`onDrop`/`onDragLeave`）；添加 `drag-over` 视觉高亮。
  - **BUG 3**：每日任务无法在日程表中多次出现。修复：新建 `migrations/0024_child_schedule_drop_unique.sql`，删除 `child_schedule_items` 的 `UNIQUE(child_id, task_id)` 约束；`toggleTaskInSlot` 改为支持同一任务多次添加（受 `required_count` 限制）；`removeTaskFromSchedule` 改为按 `item.id` 移除；`ensureChildScheduleSchema` 不再包含 UNIQUE。
  - 其他：slot 渲染去掉了 `slot.id || `_${index}`` 兜底，直接使用 slot.id（已保证一定有值）。
- 业务代码：`src/ChildApp.tsx`、`src/styles.css`、`server/api/routes/child.js`、`server/api/utils.js`
- 测试：`tests/migration.test.ts` — 更新迁移文件计数 23→24
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`npm test`、`npx tsc --noEmit`

## 2026-06-21

- 类型：功能新增
- 范围：孩子日程表（数据库、API、前端、AI 绘图）
- 摘要：
  - 新增 `migrations/0023_child_schedule.sql`：`child_schedule_slots`（时段）和 `child_schedule_items`（任务分配）表，`parent_ai_service_settings` 加 `schedule_image_prompt` 列。
  - 后端 `ensureChildScheduleSchema(env)` 自愈 schema，bootstrap 调用。
  - 孩子端 GET/PUT `/children/:id/schedule`：原子替换时段+任务分配，校验不重叠、任务归属。
  - 家长端 GET `/children/:id/schedule-print`：纯 HTML 打印页。POST/GET `/children/:id/schedule-image`：排队/轮询生成日程表插画（独立 `ai_schedule_image_jobs` 表）。
  - 前端 `ChildApp.tsx` 新增"日程表"标签页：时段增删改、任务列表点击添加到时段、保存/重置。`ParentApp.tsx` 报表弹窗新增打印/绘制日程表按钮、AI 设置新增日程表绘图提示词。
  - AI 侧：`cartoon-queue.js` 新增 `ai_schedule_image_jobs` 表及队列函数、`orchestrator.js` 新增 `generateScheduleImage`、`cache.js` 新增 `scheduleImagePrompt`。
- 业务代码：`src/ChildApp.tsx`、`src/ParentApp.tsx`、`src/styles.css`、`server/api/routes/child.js`、`server/api/routes/parent.js`、`server/api/utils.js`、`server/api/ai/cartoon-queue.js`、`server/api/ai/orchestrator.js`、`server/api/ai/index.js`、`server/api/ai/cache.js`、`src/types/api.ts`
- 测试：`tests/migration.test.ts` — 更新迁移文件计数 22→23
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`npx tsc --noEmit`、`npm test`

## 2026-06-15

- 类型：缺陷修复
- 范围：配置导入导出
- 摘要：
  - 修复 `/config/export` 漏导任务/奖励孩子分配、必做任务规则的问题，避免配置备份后再导入丢失分配和必做扣分设置。
  - 导出奖励前置任务和成就指定任务时补充任务标题，导入 `/config/import` 时按当前家庭任务标题重新映射，避免跨库导入使用旧任务 ID 导致条件丢失或外键失败。
  - 保持导入默认禁用配置项的既有行为不变。
- 业务代码：`server/api/routes/shared.js`、`server/api/utils.js`
- 测试：`tests/api.test.ts` — 增加配置导出字段和标题映射导入回归
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`rtk npm test -- tests/api.test.ts`

## 2026-06-15

- 类型：功能新增
- 范围：AI 测试结果替换缓存按钮
- 摘要：
  - 后端新增 `POST /api/parent/ai-service/preview/cache` 接口，接受 `{ childId, type, text }`，校验权限、孩子归属、AI 启用和配置完整性，拒绝空文本。
  - `greeting` 写入 `ai_child_greetings`（key: `periodKey("daily", now, offset)` + `aiConfigHash`）；`weeklyReport/monthlyReport` 写入 `ai_report_commentaries`（key: `previousCompletedReportRange(...)` 已完成周期 + `aiReportConfigHash`）。
  - 前端 `AiPreviewDialog` 增加"替换当前缓存"按钮，调用新接口，成功后关闭弹窗并显示成功提示；失败时保留弹窗和预览文本。
  - 保持 AI 预览默认不写缓存（`{ cache: false }`）。
- 业务代码：`server/api/routes/parent.js`、`src/ParentApp.tsx`
- 测试：`tests/api.test.ts` — 新增 6 个用例（周报替换、日寄语替换、月报替换、空文本拒绝、错误孩子拒绝、未启用 AI 拒绝）
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`npm test`

## 2026-06-15

- 类型：缺陷修复
- 范围：必做任务自动扣分未触发
- 摘要：
  - 根因：内置 scheduler（`ENABLE_BUILTIN_SCHEDULER=true`）的内置 tick 只调用 `bootstrap` + `runScheduledAiRefresh`，未像独立 scheduler 那样显式调用 `settleRequiredTaskPenalties`；`bootstrap -> maybeRunMaintenance` 虽有间接调用但受 24 小时 `cleanup_last_run_at` 闸门控制。
  - 修复：新建 `server/scheduler-tick.mjs` 作为统一 scheduler tick 入口，每次 tick 都依次执行 `bootstrap`、`settleRequiredTaskPenalties`、`runScheduledAiRefresh`。
  - `server/index.mjs` 和 `server/scheduler.mjs` 改为复用同一共享 tick，保证行为一致。
  - 日志输出统一包含 `requiredPenalties` 字段，部署后可从容器日志确认是否结算。
  - 不做历史漏期补扣；保留 `settleRequiredTaskPenalties` 的幂等、余额封顶、按 `task_id + child_id + period_key` 去重规则。
- 业务代码：`server/scheduler-tick.mjs`（新增）、`server/index.mjs`、`server/scheduler.mjs`
- 测试：`tests/scheduler.test.ts`（新增 5 个用例覆盖 tick 返回 requiredPenalties、非午夜窗口仍做必做结算、cleanup 24h 内仍触发、无必做任务不报错、幂等不重复扣）
- 文档：`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 验证：`npm test` — 109 passed、`npm run build`

## 2026-06-14

- 类型：测试覆盖增强
- 范围：必做任务周期扣分回归测试
- 摘要：
  - 新增 3 个回归用例覆盖跨周期扣分：连续两天未达标各扣一次（不同 `period_key`）、同周期幂等不受跨周期影响、已达标周期跳过但下一未达标周期仍可扣。
  - `settleRequiredTaskPenalties` 代码无需修改：`period_key` 基于调用时间 `at` 动态计算，不同周期自然生成不同键。
- 业务代码：`tests/ledger.test.ts`
- 文档：`docs/ai/FEATURE_INDEX.md`
- 验证：`npm test` — 104 passed

## 2026-06-14

- 类型：CSS 展示修复
- 范围：消息中心筛选标签布局
- 摘要：
  - 修复消息中心（`.notification-filter-bar`）分类标签被下方消息列表遮挡、滚动条可见的问题。
  - 为筛选条设置 `flex: 0 0 auto` 固定高度、`overflow-y: hidden` 和 `align-items: center` 垂直居中。
  - 隐藏筛选条横向滚动条（`scrollbar-width: none`、`-ms-overflow-style: none`、`::-webkit-scrollbar`），同时保留小屏横向滑动能力。
  - 将 `.notification-filter-bar` 与 `.ledger-filter-bar` 的 CSS 选择器拆分，避免误伤积分筛选滚动条行为。
  - `.notification-list.scroll-list` 保持 `min-height: 0; flex: 1 1 auto`，列表只占剩余空间，不向上覆盖筛选标签。
- 业务代码：`src/styles.css`
- 文档：`docs/ai/FEATURE_INDEX.md`
- 验证：`npm run build`

## 2026-06-13

- 类型：UI/交互修正
- 范围：积分清单、反馈撤回、奖励退款
- 摘要：
  - 积分清单共享 `LedgerModal` 移除顶部收入、支出、净变化、冻结汇总卡片，仅保留时间分组列表和筛选器。
  - 退还奖励、撤回反馈弹窗改为受限高度的列表弹窗，候选记录列表在弹窗内滚动，避免记录较多时挤出底部操作按钮。
  - 移除不再使用的 `ledger-summary` 样式，并补充移动端列表滚动覆盖规则。
- 业务代码：`src/components/LedgerModal.tsx`、`src/ParentApp.tsx`、`src/styles.css`
- 文档：`docs/ai/FEATURE_INDEX.md`
- 验证：`rtk npm test -- tests/ledger.test.ts`（14 passed）、`rtk npm run build`

## 2026-06-13

- 类型：UI/交互优化
- 范围：消息中心、积分清单
- 摘要：
  - 消息中心仍只展示未读消息，但后端排序改为待处理项优先，其后按时间倒序；前端新增全部未读、待处理、需签收、普通消息筛选和待处理分组。
  - 消息记录重排为来源标签、时间、标题、正文、操作者和固定操作区，保留签收、全部已读和家长快捷审核/核销操作。
  - 抽出共享 `LedgerModal` 和账本展示 helper，家长端与孩子端积分清单共用同一套时间分组、筛选和汇总逻辑。
  - 积分清单默认按今天/昨天/日期分组，支持收入、支出、冻结/补救、任务、奖励、反馈、必做扣分筛选，并汇总当前加载记录。
- 业务代码：`src/components/Shell.tsx`、`src/components/LedgerModal.tsx`、`src/lib/ledgerView.ts`、`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/styles.css`、`server/api/routes/shared.js`
- 测试：`tests/notifications.test.ts`、`tests/ledger.test.ts`
- 验证：`rtk npm test -- tests/notifications.test.ts tests/ledger.test.ts`（17 passed）、`rtk npm run build`

## 2026-06-13

- 类型：缺陷修复
- 范围：积分账本排序、表扬批评记录时间、旧 SQLite 时间兼容
- 摘要：
  - `/points/ledger`、反馈记录和报表中的账本查询改为按 `datetime(created_at) DESC, created_at DESC, id DESC` 排序，报表/反馈时间窗口用 `datetime(created_at)` 过滤，避免 ISO 时间文本让必做扣分长期靠前。
  - 表扬/批评创建时显式写入 `point_ledger.created_at=nowIso()`，并把同一时间传给通知，避免依赖 SQLite `CURRENT_TIMESTAMP`。
  - `localTimeText` 兼容旧 `YYYY-MM-DD HH:mm:ss` 时间文本，将其按 UTC 解析后再应用系统时区，避免日期提前一天。
  - 新增账本回归测试覆盖混合时间格式排序和反馈记录本地时间展示。
- 业务代码：`server/api/routes/shared.js`、`server/api/routes/parent.js`、`server/api/utils.js`
- 测试：`tests/ledger.test.ts`
- 验证：`rtk npm test -- tests/ledger.test.ts`（13 passed）、`rtk npm run build`

## 2026-06-14

- 类型：功能增强与测试
- 范围：登录会话时长、必做扣分通知、来源标签、排序语义
- 摘要：
  - 将登录会话从 7 天延长为 180 天，同步更新 `sessions.expires_at` 和 HttpOnly cookie `Max-Age`。
  - 必做任务未达标扣分时同步创建孩子端通知（`eventType='task_required_penalty'`，`relatedType='point_ledger'`）。
  - `notify` 扩展可选 `createdAt` 参数，必做扣分通知使用结算时间 `at` 保证排序与账本一致。
  - `eventTypeLabel`、`notificationSource`、`ledgerSource` 新增 `task_required_penalty` 支持，展示"必做扣分 / 任务：{title}"。
  - 通知 `/notifications` 和账本 `/points/ledger` 保持按 `created_at DESC` 排序，不对必做扣分做置顶。
  - 新增测试断言：login cookie 180 天 Max-Age、session 有效期、必做扣分通知来源标签、混排顺序。
- 业务代码：`server/api/routes/auth.js`、`server/api/utils.js`
- 测试：`tests/api.test.ts`、`tests/ledger.test.ts`
- 验证：`npx vitest run` 92 passed

## 2026-06-12

- 类型：UI 增强
- 范围：家长任务列表必做信息展示、儿童任务墙必做排序与标记
- 摘要：
  - 家长端 `Overview` 组件任务行 small 标签追加"必做 X 次 · 未达标扣 Y 分"摘要，样式与现有文本一致。
  - 儿童端任务墙对 `dash.tasks` 前端排序，必做任务靠前显示。
  - 必做任务卡片添加 `required-card` 类，`::before` 渐变色改为琥珀/红色以醒目区分。
  - 必做任务卡片 `card-meta` 区域添加"须完成X次"标签，使用 `.required-tag` 样式（琥珀色药丸标签）。
  - 置顶任务卡片 `renderTaskCard` 同步更新必做标记。
  - 更新 `FEATURE_INDEX.md` 第 5、9 节。
- 业务代码：`src/ParentApp.tsx`、`src/ChildApp.tsx`、`src/styles.css`
- 验证：`npm run build`、`npm test`（95 tests passed）

## 2026-06-12

- 类型：功能新增与 UI 修正
- 范围：任务必做配置、必做结算、前端表单、AI 模型选择、反馈/退款列表滚动、冻结积分标签居中
- 摘要：
  - 新增迁移 `0022_required_tasks.sql`：给 `tasks` 增加 `is_required`、`required_count`、`required_penalty_points`，新增 `task_required_penalties` 幂等结算表。
  - 后端新增 `settleRequiredTaskPenalties` 函数，每日/每周/每月周期结束后结算未达标必做任务扣分，挂到 scheduler tick 和 `maybeRunMaintenance`。
  - 家长端 `CreateTask` 和 `EditItemForm` 增加必做开关、必做次数、扣分输入。
  - AI 模型字段从 `<select>` 改为 `<input list>` 支持手动输入任意兼容模型名。
  - `RefundRewardDialog`、`FeedbackRecallDialog` 列表容器加 `overflow-y: auto`。
  - `.hero-band .metric .frozen-tag` 增加 `justify-self: center` 居中规则。
  - 更新 `FEATURE_INDEX.md` 第 5、12 节；新增 `tests/ledger.test.ts` 必做任务测试用例；更新 `tests/migration.test.ts` 检查新增列和结算表。
- 业务代码：`server/api/utils.js`、`server/api/routes/parent.js`、`server/scheduler.mjs`、`src/ParentApp.tsx`、`src/styles.css`
- 验证：`rtk npm test -- --run tests/ledger.test.ts tests/migration.test.ts`、`rtk npm run build`

## 2026-06-12

- 类型：文档初始化
- 范围：`AGENTS.md`、`docs/ai/PROJECT_INDEX.md`、`docs/ai/FEATURE_INDEX.md`、`docs/ai/CHANGELOG_AI.md`
- 摘要：初始化 AI 功能索引驱动维护模式，建立项目总览、按用户可感知功能拆分的读取索引、后续 Codex 任务规则和 AI 修改日志。
- 业务代码：未修改
- 验证：文档结构检查


## 2026-06-25

- 类型：功能新增
- 范围：家长设置配置组
- 摘要：
  - 新增配置组持久化表和 API，支持保存当前任务配置、奖励配置、成就称号、表扬与批评条款为命名配置组。
  - 设置页顶部新增配置组面板，支持新建、重命名、用当前设置更新、激活覆盖和删除，限制每个家长最多 5 个配置组。
  - 激活配置组时事务化软删除/停用当前四块设置并按快照重建，保留历史任务提交、兑换、积分和已解锁记录。
- 业务代码：`server/api/utils.js`、`server/api/routes/shared.js`、`src/ParentApp.tsx`、`src/types/api.ts`、`src/styles.css`
- 迁移：`migrations/0026_config_groups.sql`
- 测试：`tests/api.test.ts`、`tests/migration.test.ts`
- 验证：`rtk npm test -- --run tests/api.test.ts tests/migration.test.ts`

## 2026-06-25

- 类型：功能增强
- 范围：家长设置配置清空
- 摘要：
  - 配置组面板新增“清空当前配置”按钮，可一键清空任务配置、奖励配置、成就称号、批评与奖励条款。
  - 新增 `POST /api/config/clear-current`，按当前家长作用域软删除/停用四类当前配置，保留历史记录和配置组快照。
  - 扩展配置组 API 测试，覆盖清空统计、跨家长隔离、快照保留和历史关联记录保留。
- 业务代码：`server/api/utils.js`、`server/api/routes/shared.js`、`src/ParentApp.tsx`、`src/styles.css`
- 测试：`tests/api.test.ts`
- 验证：`rtk npm test -- --run tests/api.test.ts`

## 2026-07-06

- 类型：功能增强
- 范围：儿童成就墙/仓库、家长任务配置与审核
- 摘要：
  - 儿童成就墙新增称号隐藏/展示，隐藏称号进入仓库的成就标签。
  - 任务新增按完成程度给分模式，家长可配置文字标准档位并在审核时选择档位入账。
  - 配置导入导出和配置组快照保留完成程度给分设置。
- 业务代码：`server/api/routes/child.js`、`server/api/routes/parent.js`、`server/api/routes/shared.js`、`server/api/utils.js`、`src/ChildApp.tsx`、`src/ParentApp.tsx`
- 迁移：`migrations/0029_achievement_visibility_and_completion_grading.sql`
- 测试：`tests/api.test.ts`、`tests/ledger.test.ts`、`tests/migration.test.ts`
- 验证：`npm.cmd test -- --run tests/api.test.ts tests/ledger.test.ts tests/migration.test.ts`；`npm.cmd run build`
## 2026-07-07

- 类型：功能增强
- 范围：必做任务扣分、家长待处理、孩子每日寄语
- 摘要：
  - 必做任务结算跳过任务创建/修改后才开始生效的上一周期，避免新建或编辑后补扣前一天未完成分数。
  - 家长待处理页新增当前周期必做扣分豁免入口，复用 `task_required_penalties` 写入 0 分幂等记录。
  - 孩子端 AI 每日寄语读取时截断到 200 个字符。
- 业务代码：`server/api/utils.js`、`server/api/routes/parent.js`、`server/api/ai/cache.js`、`src/ParentApp.tsx`
- 测试：`tests/ledger.test.ts`、`tests/api.test.ts`
- 验证：`npm.cmd test -- --run tests/ledger.test.ts tests/api.test.ts`、`npm.cmd run build`

## 2026-07-07

- 类型：功能增强
- 范围：必做任务豁免显示、孩子任务墙、家长待处理
- 摘要：
  - `/dashboard/child` 和 `/dashboard/parent` 返回当前周期 0 分必做豁免状态。
  - 孩子任务卡/日程任务卡与家长必做豁免面板显示“已豁免”，并禁用已豁免任务的重复提交按钮。
  - 补充必做豁免接口测试，覆盖 0 分豁免与非 0 扣分记录的显示差异。
- 业务代码：`server/api/routes/child.js`、`server/api/routes/shared.js`、`src/ChildApp.tsx`、`src/ParentApp.tsx`、`src/styles.css`、`src/types/api.ts`
- 测试：`tests/ledger.test.ts`
- 验证：待运行 `npm.cmd test -- --run tests/ledger.test.ts`

## 2026-08-04

- 类型：功能增强
- 范围：儿童任务墙截止时间与倒计时
- 摘要：
  - `/dashboard/child` 为任务返回 UTC `deadlineAt` 与系统时区 `localDeadlineAt`。
  - 普通、日程分组和置顶任务卡复用同一渲染逻辑显示截止时刻和秒级倒计时，到期即时显示“已截止”。
  - 扩展截止 API 测试，覆盖无截止、截止前展示字段与截止后锁定。
- 业务代码：`server/api/routes/child.js`、`src/ChildApp.tsx`
- 测试：`tests/api.test.ts`
- 验证：`npm test -- tests/api.test.ts`（69 passed）；`npm run build`（通过）


## 2026-07-07

- 类型：功能增强
- 范围：必做任务豁免、家长待处理、孩子任务墙
- 摘要：
  - 新增 `DELETE /api/tasks/:id/required-penalty-exemptions`，家长可撤销当前周期尚未实际扣分结算的 0 分豁免记录。
  - 家长必做扣分豁免面板对已豁免任务显示“撤销豁免”操作，撤销后现有刷新会同步清除孩子端和家长端“已豁免”状态。
  - 修正任务卡片中“已豁免”标签被通用元信息样式覆盖的问题，孩子任务墙和日程任务卡显示绿色底色。
- 业务代码：`server/api/routes/parent.js`、`src/ParentApp.tsx`、`src/styles.css`
- 测试：`tests/ledger.test.ts`
- 验证：待运行 `npm.cmd test -- --run tests/ledger.test.ts`

## 2026-09-01

- 类型：功能优化与移动端修复
- 任务：儿童任务墙长按排序跨设备保存；必做任务优先；家长新建任务区域全宽；移动端导航不再遮挡弹窗操作。
- 修改文件：
  - src/ChildApp.tsx、server/api/routes/child.js、server/api/utils.js、migrations/0039_child_task_wall_order.sql
  - src/ParentApp.tsx、src/styles.css
  - 	ests/api.test.ts、	ests/migration.test.ts、docs/ai/FEATURE_INDEX.md
- 验证：
ode --check server/api/utils.js、
ode --check server/api/routes/child.js、
pm run build；
pm test 通过 174/176，任务集时间窗既有两项测试因当前日期导致创建窗口返回 400。

## 2026-09-07

- 类型：项目规约整理、移动端布局修复与业务审计
- 范围：AGENTS、项目索引与概述、README、部署文档、用户手册、家长规则页。
- 摘要：统一架构和命令入口，补充 CodeGraph 不可用时的定向检索降级规则，纠正文档中的导航、运行环境、备份和业务展示描述；保留账本、家庭隔离、软删除与发布约束。
- 布局：settings-surface 使用可收缩网格列，字段与长文本允许收缩／换行；移动端标题操作区换行，320px 底部导航保持单行。未修改 API、数据库或其他业务逻辑。
- 浏览器验证：隔离 SQLite 数据、关闭调度器；320、375、390、414、767、820、1280px 下四块规则区域等宽，页面无横向溢出；覆盖空列表、长名称、新建表单、任务集展开、编辑弹窗及规则／设置切换。任务集列表保持 240px 最大高度与纵向滚动。320px 滚动到底时内容底部 806.28px、导航顶部 824px，无遮挡。未验证真实 iOS／Android 浏览器。
- 审计：新增 docs/ai/BUSINESS_AUDIT.md，覆盖功能索引全部业务域，记录 14 项已确认问题、4 项体验建议及 3 类待验证风险；其他业务问题本次不修复。
- 测试：新增 tests/business-audit.test.ts 的 9 项 expected-failure 最小复现；曾移除 fails 验证断言确实因目标业务行为失败。日期函数另用 UTC／Asia/Shanghai 进程时区验证。
- 验证：npm run build、node --check server/api/utils.js 通过；最终 npm test 共 185 项，183 通过（含上述 9 项已知缺陷复现）、2 失败。失败为既有 task-sets 时间窗用例，其固定 2026-09-01 日期不满足当前日期校验。修改前还出现过两项时间敏感失败，后续未改对应逻辑即通过，详见审计报告。
- 文档验证：索引路径存在；SQLite VACUUM INTO 参数化备份在临时内存数据库验证可重新读取，未执行生产 Docker 备份／恢复。
- 发布：未升级依赖，未推送或部署，未操作真实家庭数据，未调用付费 AI。


## 2026-09-08 — 全等级业务审计修复交付

- 范围：BUSINESS_AUDIT A01–A14、B01–B04、R01–R03；保留原有工作区文档和布局改动，不升级依赖、不推送部署。
- 业务：兑换实际金额快照/可核实回填、取消退款统一、晚审核按净处罚冲回；主家长停用阻断家庭；UTC 日期及统一 scheduler 时刻；当前规则生效以来遗漏必做周期分批补算；赚取白名单和历史完整性说明。
- 配置：任务/奖励/反馈/任务集窗口共用校验和事务，分配去重；v5 可移植引用保留档位、启停和关联，兼容旧格式并报告歧义，普通合并与配置组覆盖保持。
- 可靠性：生产 SQLite AsyncLocalStorage 事务归属、BEGIN IMMEDIATE、关键状态条件更新；归档精确批次事务、历史事实及可变依赖保留；AI 批次原子入队、补漏和恢复、文本/三类图片租约令牌、有效性检查及缓存提交保护。
- 界面：按工作区重试并保留成功数据；日程失败阻断保存；AI 草稿保护；标题、任务集列表、fieldset/legend、更多规则和打印规则完善；登录和回顾计时说明。
- 历史保护：旧归档缺失不能证明无批评，但完整日期窗口仍可解锁；不追改余额、不撤销既有成就。未知兑换原始金额返回业务错误。
- 验证：`TZ=UTC`、`TZ=Asia/Shanghai` 各 **19 文件 / 214 项全通过**；原 9 个 expected-failure 改为正常回归；`npm run build` 通过（保留已有 Emoji 大 chunk 提示）；14 个修改后端/辅助 JS 文件 `node --check` 通过；`git diff --check` 通过。
- 验证：临时文件库及两个独立进程屏障竞争覆盖提交、余额、库存、审核通知、核销/取消；触发器故障覆盖归档及 AI 预留回滚，mock 覆盖过期租约和停用；全新迁移、旧库迁移、运行时 ensure 测试通过。
- 浏览器：工作区 503 重试及旧数据保留、日程 503 保存阻断和恢复、草稿跨页保留、控件可访问名称；320/375/768/1440px 无横向溢出；A4 CSS 和 794px 清单版式检查。未实测实体打印、所有浏览器分页或长期压力。
- 文档：更新 FEATURE_INDEX、USER_MANUAL，BUSINESS_AUDIT 保留原始审计并新增逐项修复验收表。未读取真实家庭库或调用付费 AI。

## 2026-12-22 — 更新本地命令与 Git 规约

- `AGENTS.md` 和 `PROJECT_INDEX.md` 移除 RTK 要求。GitHub 改为 HTTPS 直连，清理本仓库已弃用的 SOCKS5 代理配置。
- 验证：`git ls-remote origin refs/heads/main` 成功读取远端提交。

## 2026-12-22 — 开源项目对标与改进报告

- 新增[中文报告](../OPEN_SOURCE_BENCHMARK.md)，对照 OpenChore、Pointsy、TaskMate、Family Chore Calendar 和 Donetick，列出 14 项改进、优先级、验收建议与验证边界。
- 按实际实现校正 FEATURE_INDEX 的奖励条件、任务集周期结算和 AI 缓存说明。仅修改文档，保留原有工作区改动。
- 验证：八组定向测试共 83 项，78 项通过，5 项任务集测试失败，单独重跑仍为 5/10 失败。用 SQLite 内存库核对跨周期入账、通知、成员编辑、兑换前置、寄语缓存与面板查询数量。外部项目查阅官方资料，未部署实测。

## 2026-12-22 — 实施对标报告 01–03

- 01 按提交周期展示任务集进度，区分待审核和待结算，修正通知与打印说明，保留周期结束结算。
- 02 有未结算进度时保护成员、周期与删除操作，覆盖分类联动，允许纯排序。补齐旧模式样本、跨期审批和重复结算测试。
- 03 按用途区分 AI 缓存版本。配置保存后由家长决定是否立即刷新，旧寄语和同周期报告标记等待更新。增加队列去重、过期预览校验和刷新状态展示。
- 同步用户手册和功能索引。生产构建通过，20 个测试文件共 250 项全部通过。保留既有 emoji 分包体积警告，未调用真实 AI 服务或进行浏览器端验收。

## 2026-12-22 — 实施对标报告 04–08

- 04 统一两处奖励卡，批量检查前置任务和库存。05 添加全家昵称、隐藏文字、六种用途发送说明和隐私版本，迁移 0043 与运行时初始化同步。
- 06 新家庭“放学后”向导最终确认才写入，账号、规则及分配共同回滚。07 通知定位分档审核，手选档位，共用驳回短句，并发重复操作显示已处理结果。
- 08 孩子面板复用成员和时区，批量查询任务集窗口内的提交与结算。更新手册、功能索引，新增两份测试。22 个测试文件共 254 项通过。Node 24 原生语法检查、TypeScript、Vite 生产构建通过。环境无 npm，直接通过 Node 执行本地项目工具。保留既有 Emoji 大分包警告。未调用真实 AI 或开展浏览器、生产环境验收。

### 08 面板基准

同机 Node 24.22.3，内存 SQLite，固定日期与一名孩子，20 个每日任务两两分组。每档预热后执行 100 次孩子面板路由并读取响应体，不含网络、鉴权中间件及浏览器渲染。复测可设置 `$env:VITE_BENCH='1'` 并运行 `node node_modules/vitest/vitest.mjs run tests/dashboard-benchmark.test.ts`。每格依次为 prepare 次数 / 中位毫秒 / P95 毫秒 / UTF-8 字节。计时会受机器负载影响。

| 任务集 | 带前置的奖励 | 改动前 | 仅 04 | 04 加 08 |
|---:|---:|---|---|---|
| 0 | 0 | 29 / 1.40 / 1.80 / 22636 | 29 / 1.41 / 1.69 / 22636 | 29 / 1.46 / 1.79 / 22636 |
| 1 | 0 | 38 / 1.65 / 1.81 / 24349 | 38 / 1.66 / 2.00 / 24349 | 33 / 1.66 / 1.90 / 24349 |
| 5 | 0 | 70 / 2.50 / 2.93 / 31205 | 70 / 2.51 / 2.95 / 31205 | 37 / 2.05 / 2.34 / 31205 |
| 10 | 0 | 110 / 3.49 / 7.93 / 39808 | 110 / 3.46 / 7.70 / 39808 | 42 / 2.51 / 2.93 / 39808 |
| 0 | 10 | 31 / 1.46 / 1.56 / 27205 | 32 / 1.72 / 1.92 / 27975 | 32 / 1.74 / 2.09 / 27975 |
| 1 | 10 | 40 / 1.80 / 1.91 / 28918 | 41 / 2.03 / 2.27 / 29688 | 36 / 2.02 / 2.15 / 29688 |
| 5 | 10 | 72 / 2.61 / 2.98 / 35774 | 73 / 2.83 / 3.21 / 36544 | 40 / 2.39 / 2.84 / 36544 |
| 10 | 10 | 112 / 3.57 / 7.35 / 44377 | 113 / 3.81 / 7.37 / 45147 | 45 / 2.86 / 4.53 / 45147 |

10 组达到 55 次以内的目标。原样本 0 组查询数保持 29 次。10 奖励样本新增一次查询和 770 字节，无任务集时中位耗时增加 0.28 毫秒。测试按字段比较批量和单组进度，并用现有任务集测试覆盖历史模式。

## 2026-12-22 — Ponytail 使用规约

- `AGENTS.md` 要求在执行仓库命令或操作之前启用 Ponytail，并在整个任务中遵循其指引。

## 2026-12-22 — 中期试用 09–12

- 孩子端增加逐项打卡、稍后回看、键盘排序、固定原因求助、个人周对比和历史最佳。任务提交支持同一操作重试去重。
- 家长待办与通知支持确认求助。增加当日每日必做任务批量免扣预览、原子确认及单项撤销周期复核。增加按业务日去重的家庭合作目标，达标不写账。
- 新增 0044_family_trial.sql 与运行时初始化，同步功能索引和使用手册。使用 Node 直接执行项目 TypeScript、Vite 和 Vitest 命令，生产构建通过，22 个测试文件共 258 项通过。未进行真实家庭试用或浏览器端手动验收。

## 2026-12-23 · 长期选做四阶段

- 规则页新增本地模板和文本模型草稿，支持单任务、多任务、逐条选择和编辑。确认后复用任务校验，按家庭和批次防重复，任一项失败整批回滚。
- 设置页新增五类待办订阅、Web Push、静默时段和分类汇总。HTTP 进程在写后及每十秒检查投递，保留站内通知。独立授权 REST 与签名 Webhook，支持调整范围、撤销、重试及查看最近投递结果。按当前状态汇总，短时间内反复变化可能合并。
- 日、周、月轮值支持预览、跳过免扣、互换和代班。儿童任务、求助、提交、必做补算和打印读取当期责任人。排班中限制修改任务及加入任务集，停止从下期生效。备份配置与配置组中的轮值任务默认停用。
- 新增迁移 0045–0047 和运行时初始化、测试、使用说明及部署说明。无依赖升级。通过 Node 语法检查、项目 TypeScript 检查、Vite 生产构建及 23 个文件共 267 项 Vitest 测试。外部调用使用模拟服务，未部署 Docker、进行真机推送、真实模型及外部 Webhook 验收。

## 2026-12-23 · 对标遗漏补齐与本地验收

- 仓库和退款面板按兑换实扣展示。新增奖励前置定位、可编辑四场景起步模板和已有家庭追加。AI 清单补分类，周月建议可展开核对系统统计，更新评语缓存版本。
- 新增 0048_child_leave 和运行时初始化。家长按孩子、业务日预览、确认、撤销。每日按适用日期减免，周月保留仍可做的目标，轮值不自动换人。保留已有提交和实得分，免扣不发虚拟积分。儿童增加任务名朗读和昨日回顾提示。
- Compose 可固定镜像，新增 SQLite 隔离恢复回归。更新用户手册、部署、维护索引、贡献指南、版本摘要和问题模板，暂不开放授权。
- TypeScript、Vite 生产构建、Node 语法检查及 24 个文件 273 项测试通过。Chrome 本地走通亲子流程和键盘焦点。10 任务集面板 46 次 prepare，含 10 项奖励为 49 次。详见 [对标验收记录](../BENCHMARK_ACCEPTANCE.md)。
- 保留 Emoji 大分包警告。未运行 Docker 镜像回退、真实模型、真机推送、外部 Webhook、实际语音与家庭试用。未接触生产数据。

## 2027-01-02　成长伙伴试用版

新增 0050 成长表、两轮引导、紧凑清单、补报核实、成长计划、宠物领养和独立星星币商店。家长今日支持按孩子调整安排、确认自主表现和查询近 7/30 日记录。昨日回顾改为可展开查看。新增 20 项样例、重复购买、补报、家庭隔离、奖励上限与审核测试。升级前先备份，执行数据库迁移后再启动新服务。现阶段未引入后台推送，未部署。

## 成长伙伴 · 49 项验收修复

修复跨会话刷新、退回重开、进度编号、心愿下架、核实与复盘、补报入口停用、装扮隔离、进化纪念、连续检查、食物重复消耗与提醒权限回退。补充家长分期报告和可复核日明细。验证范围及设备限制见 docs/GROWTH_ACCEPTANCE.md。

## 成长伙伴 · 版本资料归档

将[改版计划](../GROWTH_PLAN.md)、[评审版 PDF](../GROWTH_PLAN.pdf) 与 [49 项验收记录](../GROWTH_ACCEPTANCE.md) 一并纳入版本管理。

## 成长伙伴 · 六阶段透明插画

新增 6 种伙伴共 36 张独立透明 PNG，替换今日、领养、伙伴小屋、商店试戴与成长相册的旧图形。按原有等级切换，保留静态模式和各伙伴头饰，切换伙伴时重置回放。增加阶段边界、图片解码、试戴及加载失败回退测试。

## 日程退役与打卡、成长伙伴调整（0051）

- 移除日程编辑、打印、报告、接口和归档依赖。新增事务迁移，保留旧迁移链。上线前须备份。
- 家长设置归家庭，分析归报告，待办留今日。孩子任务墙优先，检查独立展示，移动心愿、成就和成长日记。
- 增加食物奖励、喂食次数、独立亲密度事件和购买限制。扩充迁移、审核、库存、页面及浏览器回归。

## 儿童悬浮伙伴

在今日、奖励与仓库支持拖动定位、键盘微调、轻点抚摸与喂食、进入家园。复用现有互动和库存接口，未调整数据库。扩充触摸、鼠标、位置持久化和横竖屏浏览器测试。

## 伙伴互动气泡

六种伙伴与四种食物新增差异化台词，家园和悬浮伙伴动作成功后用短时气泡回应。新增语库、去重、边界位置和喂食反馈回归。未变更服务端或数据库。
