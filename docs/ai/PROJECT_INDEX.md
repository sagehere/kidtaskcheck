# PROJECT_INDEX

最近更新：2026-12-30

## 项目简介

这是一个 Docker-first 的家庭儿童任务打卡应用。管理员创建家长账号并管理系统配置；家长维护孩子、任务、任务集、奖励、成就、反馈模板、AI 服务和报表；孩子提交任务、兑换奖励、管理日程和查看积分与通知。

本仓库当前没有旧的托管平台部署路径，生产形态以 Node.js HTTP 服务、React 静态资源、SQLite 数据库和 Docker 镜像为中心。

## 技术栈

- 前端：React 19、TypeScript、Vite、lucide-react、精简 Emoji 目录（`src/lib/emojiData.ts`，由 `scripts/build-emoji-data.mjs` 从 `emoji-datasource` 生成）
- 后端：Node.js ESM HTTP server（含优雅停机、安全响应头与 CSP、2MB 请求体限制、定时任务防重叠锁）
- API：`server/api/router.mjs` 分发到 `server/api/routes/*`，业务与安全模块拆分至 `server/api/lib/*`
- 数据库：SQLite，适配层 `server/sqlite-db.mjs`（含 LRU 预编译语句缓存、事务化迁移）
- AI：OpenAI-compatible 文本 AI（每日问候、周/月报评语）与周/月报漫画绘图（`ai_cartoon_report_jobs`），队列、缓存和定时刷新在 `server/api/ai`
- 测试：Vitest，SQLite 内存测试辅助在 `tests/helpers/sqlite-test-db.ts`
- 部署：Docker Compose（非 root `node` 用户运行，默认端口 `3000:3000`），默认镜像 `ghcr.io/sagehere/kidtaskcheck:latest`，可用 `KIDTASK_IMAGE` 固定摘要
- 运行时：Node.js 24（与 Dockerfile 一致，使用内置 `node:sqlite`）

## 主要目录

- `src/App.tsx`：登录、全局 `AppErrorBoundary`、角色识别和角色应用懒加载
- `src/AdminApp.tsx`：管理员后台（总览、账号、系统、日志）
- `src/ParentApp.tsx` + `src/parent/*`：家长工作台协调层与五个功能子模块（`TodayPanels`、`FamilyPanels`、`RulesPanels`、`ReportsPanels`、`SettingsPanels`、`shared`）
- `src/ChildApp.tsx`：孩子端任务、奖励、积分、仓库与纯文本日程编辑器
- `src/components`：Shell、站内通知中心、请假面板、通用 UI 和 Emoji 选择器
- `src/api/client.ts`：浏览器 API 请求封装（含 30 秒超时与统一错误解析）
- `src/types/api.ts`：前后端共享类型
- `src/lib/domain.ts` / `src/lib/domain.js`：周期、时区、规则等共享领域逻辑，由 `scripts/sync-domain.mjs` 单源同步
- `server/index.mjs`：Node HTTP/static server，`/healthz`、安全响应头、优雅停机和 `/api` 入口
- `server/api/router.mjs`：API bootstrap、鉴权 actor、路由分发和错误日志
- `server/api/routes`：按角色/共享能力拆分的 API 路由（`auth`、`admin`、`parent`、`child`、`shared`）
- `server/api/lib`：安全防护与独立业务模块（`security.js`、`task-sets.js`、`config-port.js`、`reports.js`）
- `server/api/utils.js`：数据库 helper、鉴权、校验、通知、账本、schema ensure 等
- `server/api/ai`：AI provider、prompt、cache、文本队列、漫画报告图片队列和定时刷新
- `server/scheduler.mjs` / `server/scheduler-tick.mjs`：独立/内置定时刷新进程与共享 tick
- `migrations`：SQLite schema 迁移（最新至 `0049_business_simplification.sql`）
- `tests`：Vitest 测试（含安全加固、双时区、并发竞争、迁移与恢复演练）
- `docs/ai`：AI 维护索引和 AI 修改日志

## 常用命令

- 安装依赖：`npm install`
- 同步领域模块：`npm run sync:domain`
- 检查领域模块同步：`npm run check:domain`
- 生成精简 Emoji 目录：`npm run build:emoji`
- 原生后端语法验证：`npm run check:server`
- 构建：`npm run build`
- 测试：`npm test`
- 双时区完整门禁：`npm run check:domain && npm run check:server && npm run build && TZ=UTC npm test && TZ=Asia/Shanghai npm test`
- 定向测试：`npm test -- tests/navigation.test.tsx`
- Vite 开发：`npm run dev`（已配置 `/api` 代理至 `http://127.0.0.1:3000`）
- 本地 Node 服务：`npm run server`
- 带内置 scheduler 的本地服务：`ENABLE_BUILTIN_SCHEDULER=true npm run server`
- 独立 scheduler：`npm run scheduler`
- SQLite 迁移：`npm run db:migrate:sqlite`
- SQLite 验证：`npm run db:verify:sqlite`
- Docker 更新：`docker compose pull && docker compose up -d`

PowerShell 启用内置调度时，先设置 `$env:ENABLE_BUILTIN_SCHEDULER="true"`，再运行 `npm run server`。上面的等号前缀写法适用于 Bash。

部署与备份：[README](../../README.md)、[Docker 网络配置](../../DOCKER_DEPLOY.md)。用户操作：[USER_MANUAL](../../USER_MANUAL.md)。

## 核心业务流与不变量

- 登录与安全：`/auth/login` 创建会话，`sessions.token` 仅存储 SHA-256 哈希（兼容平滑升级旧明文 token）；密码最低 6 位且恒定时间比对；修改/重置密码吊销该用户所有旧会话；登录限流默认仅信任 `req.socket.remoteAddress`，仅在 `TRUST_PROXY=true` 时信任代理头；支持 `DATA_ENCRYPTION_KEY` 对 AI API Key 进行 AES-256-GCM 静态加密；AI 外部请求强制 SSRF 校验（拦截私网/环回/CGNAT/IPv6/DNS 解析内网地址）。
- 任务审核与任务集：孩子提交任务，家长审核后**立即**写入基础任务积分并通知；任务集不再延迟扣留基础分，而是在每日/每周/每月周期内集齐全部成员后一次性发放额外奖励积分（`bonus_points`，账本 `source_type = 'task_set'`）；审核必须幂等，完成程度任务必须选择已配置档位。
- 奖励兑换与隔离：孩子兑换时立即扣分；家长核销、取消或退款按账本实际扣分语义结算；奖励、任务和成就的跨家庭查询必须在 SQL 层以 `parent_id` 隔离。
- 反馈与必做扣分：表扬/批评与必做未达标扣分均**直接生效**（已移除冻结积分与补救状态机），撤回或晚审达标时退回实际扣分并保留审计语义；余额永远由 `point_ledger` 聚合，不维护可漂移的余额字段。
- 站内通知与回顾：系统仅保留站内通知中心（无 Web Push、无 Webhook、无外部事件接口）；孩子端昨日回顾为非阻塞提醒，不再设置 HTTP 423 写拦截或强制阅读倒计时；日程计划为纯文本。
- AI 与报表：仅保留文本 AI（每日寄语、周/月报评语）和周/月报漫画绘图（`ai_cartoon_report_jobs`），由持久队列与 scheduler 恢复驱动；前端只读缓存/任务状态。
- 配置备份：家长设置页仅保留 JSON 备份导出、事务覆盖导入和一键清空当前配置。
- 维护：启动与每个 scheduler tick 都检查 24 小时维护闸门；归档只清理已终态历史，不能破坏账本、软删除和用户可见缓存。

## AI 维护入口说明

从本文件进入 [FEATURE_INDEX](FEATURE_INDEX.md)，按功能定位 P0/P1/P2。维护、工具降级和发布流程统一以 [AGENTS.md](../../AGENTS.md) 为准。

上述不变量包含目标要求，不是无缺陷保证。历史审计背景和验证边界见 [BUSINESS_AUDIT](BUSINESS_AUDIT.md)。
