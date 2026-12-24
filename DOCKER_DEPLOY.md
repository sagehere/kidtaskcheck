# Docker Deployment

This project is deployed as a Docker image from GitHub Container Registry.

```text
ghcr.io/sagehere/kidtaskcheck:latest
```

Supported platforms:

- `linux/amd64`
- `linux/arm64`

The image is built by GitHub Actions on every push to `main`.

## docker-compose.yml

Edit the included `docker-compose.yml` before deploying:

- Replace `change-me-admin-password` with a strong admin password.
- Replace `https://your-domain.com` with your real HTTPS domain.
- Keep the published host port aligned with your reverse proxy. The included compose maps host port `100` to container port `3000`.
- Keep the healthcheck pointed at `http://127.0.0.1:3000/healthz`. Healthchecks run inside the container, so they must use the container port, not the published host port.

## First Start

```bash
mkdir -p data
docker compose pull
docker compose up -d --force-recreate app
```

## Nginx Proxy Manager

Create a Proxy Host:

- Domain Names: your app domain
- Scheme: `http`
- Forward Hostname / IP: the Docker host address reachable from the proxy (`127.0.0.1` only when the proxy runs directly on that host)
- Forward Port: `100` for the included `100:3000` mapping
- SSL: request a certificate
- Force SSL: enabled

`APP_URL` in `docker-compose.yml` must match the public URL.

If both containers share a Docker network, use the app service name and container port `3000` instead. Inside an Nginx Proxy Manager container, `127.0.0.1` points to that proxy container, not the app or Docker host.

## Update

```bash
docker compose pull
docker compose up -d --force-recreate app
```

Use `--force-recreate` after changing `healthcheck`, `ports`, or other container-level settings. Docker stores the healthcheck on the container, so a plain restart can leave the old probe running.

## Healthcheck

The app exposes `GET /healthz` and returns `{"ok":true}` when the Node server is reachable.

Verify the running container uses the expected probe:

```bash
docker inspect --format '{{json .Config.Healthcheck.Test}}' "$(docker compose ps -q app)"
```

The output should include `http://127.0.0.1:3000/healthz`. If it points at the published host port, such as `127.0.0.1:100`, recreate the container:

```bash
docker compose up -d --force-recreate app
```

## Logs

```bash
docker compose logs -f app
```

## Backups

Use the canonical [online backup and restore procedure](README.md#数据备份). It creates a separate SQLite snapshot with a new filename for each run.

Never store `data/`, `backups/`, or SQLite database files in Git.

## 可选的家长推送和家庭设备接入

升级前备份数据库，在副本上应用迁移 0045–0047。使用 HTTPS 并将 APP_URL 配置成浏览器实际访问的公开地址。镜像需包含 public/parent-push.js，反向代理应允许从根路径取到该脚本，禁止缓存私人 API 响应。VAPID_SUBJECT 可设为联系地址 mailto: 或部署者的 HTTPS URL，缺省使用 APP_URL。首次打开推送设置时生成的 VAPID 私钥与 Webhook 密钥随 SQLite 保存，限制数据库和备份的读取权限。

推送由 HTTP 服务在成功写请求后触发，并每 10 秒检查待办状态和到期时间，独立于 AI 调度。空推送唤醒 Service Worker 后使用当前登录会话获取摘要。真机验收时保留登录、关闭页面、连续打卡并发起求助，检查即时提醒、五分钟摘要、退订和静默。浏览器及系统可能延迟送达。

主家长可签发只读令牌。外部程序使用 GET /api/events，请求头为 `Authorization: Bearer <token>`。首次连接及断线恢复时读取当前状态。只授权任务审核时的响应示例如下。

```json
{"data":{"tasks":{"pending":true,"count":3}}}
```

类别键依次为 tasks、rewards、help、sets、remedies。未授权类别省略，零项返回 pending 为 false 和 count 为 0。不要把令牌写进 URL。

可选 WEBHOOK_ORIGINS 是部署者允许的、用英文逗号分隔的 HTTPS 来源列表，例如 `https://events.example.org,https://home.example.org:8443`。只填写信任的专用接收端来源，不含路径或末尾斜线。默认不开放外发。禁止跟随重定向。在设置中填写对应来源下的完整接收地址。

接收端使用授权时显示的密钥原文，对 POST 原始请求体计算 HMAC-SHA256，使用恒定时间比较十六进制值和 X-KidTask-Signature 头。正文包含 id、version 和 data。按授权去重 id、忽略旧版本，并返回 2xx。一次状态最多尝试五次，失败后可通过 REST 校准。事件提供观测到的最新数量，短时间内往返的变化可能合并。测试时模拟断网和重复投递，撤销后确认旧令牌返回 403。

## 固定版本升级和回退

使用仓库的 Compose 文件时，可在部署目录的 .env 设置 KIDTASK_IMAGE，值为已验证的完整镜像引用，例如 ghcr.io/sagehere/kidtaskcheck@sha256: 后接实际的 64 位摘要。未设置时保持 latest。使用旧版 Compose 的部署需先同步 image 行并保留原有环境设置。不要把摘要占位符当作可用版本。

1. 拉取前记录现有镜像 ID 和摘要，保留旧镜像、Compose 和环境配置。运行 `docker inspect --format '{{.Image}}' "$(docker compose ps -q app)"` 获取 ID，再用 `docker image inspect --format '{{json .RepoDigests}}' <镜像ID>` 核对摘要。若无可用摘要，先将旧镜像另存并测试可加载。
2. 进入维护窗口，阻止用户写入，暂停独立调度。按 [在线备份](README.md#数据备份) 留存快照并另存到受限目录。停止应用后再留存整个原数据目录，包含同一时点的 WAL 和 SHM。记录快照后发生的调度写入。配置导出不包含流水。
3. 在隔离副本上升级。隔离网络、禁止连接真实推送和模型，勿将副本指向生产卷。指定副本 DATABASE_PATH，运行 `node scripts/sqlite-migrate.mjs` 和 `node scripts/sqlite-verify.mjs`。核对完整性、外键、家庭数量、分孩子账本合计、冻结金额和待审 ID。用合成数据验证调度，记录耗时。命令 `npm test -- tests/restore.test.js` 可重复执行独立数据库演练。
4. 固定目标镜像摘要，用 `docker compose config --images` 核对后再拉取、重建。检查 /healthz、登录、业务数据和下一轮调度。确认无重复入账后才恢复流量及独立调度。使用内置调度时保持独立调度关闭。
5. 迁移失败、健康检查持续失败、余额或待审不符、调度异常时停止切流。停止新版本及所有调度，完整另存失败现场。将 KIDTASK_IMAGE 改回旧摘要并恢复对应配置，按 README 在全新目录恢复配套快照，核对权限，再重建并重复检查。若快照后已有新写入，先核对差异并制定补录方案，禁止直接覆盖。
