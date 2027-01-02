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

Edit `.env` or the included `docker-compose.yml` before deploying:

- Set a strong `ADMIN_PASSWORD` (required by compose, at least 6 characters; default placeholders are rejected in production).
- Set `APP_URL` to your real HTTPS domain (for example `https://kid.example.com`).
- Keep the published host port aligned with your reverse proxy. The included compose maps `${APP_PORT:-3000}:3000` (default host port `3000` -> container port `3000`).
- Set `TRUST_PROXY=true` only when the app runs behind a trusted reverse proxy (Nginx / NPM / Cloudflare) so login rate limiting reads client IPs accurately.
- Optionally set `DATA_ENCRYPTION_KEY` to encrypt stored AI API keys at rest with AES-256-GCM.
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
- Forward Port: `3000` for the default `3000:3000` mapping (or your custom `APP_PORT`)
- SSL: request a certificate
- Force SSL: enabled

`APP_URL` in `docker-compose.yml` must match the public URL, and `TRUST_PROXY` should be set to `"true"`.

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

The output should include `http://127.0.0.1:3000/healthz`. If it points at a custom published host port, recreate the container:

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

## 固定版本升级和回退

使用仓库的 Compose 文件时，可在部署目录的 `.env` 设置 `KIDTASK_IMAGE`，值为已验证的完整镜像引用，例如 `ghcr.io/sagehere/kidtaskcheck@sha256:` 后接实际的 64 位摘要。未设置时保持 `latest`。使用旧版 Compose 的部署需先同步 `image` 行并保留原有环境设置。不要把摘要占位符当作可用版本。

1. 拉取前记录现有镜像 ID 和摘要，保留旧镜像、Compose 和环境配置。运行 `docker inspect --format '{{.Image}}' "$(docker compose ps -q app)"` 获取 ID，再用 `docker image inspect --format '{{json .RepoDigests}}' <镜像ID>` 核对摘要。若无可用摘要，先将旧镜像另存并测试可加载。
2. 进入维护窗口，阻止用户写入，暂停独立调度。按 [在线备份](README.md#数据备份) 留存快照并另存到受限目录。停止应用后再留存整个原数据目录，包含同一时点的 WAL 和 SHM。记录快照后发生的调度写入。配置导出不包含流水。
3. 在隔离副本上升级。隔离网络、禁止连接真实推送和模型，勿将副本指向生产卷。指定副本 DATABASE_PATH，运行 `node scripts/sqlite-migrate.mjs` 和 `node scripts/sqlite-verify.mjs`。核对完整性、外键、家庭数量、分孩子账本合计、冻结金额和待审 ID。用合成数据验证调度，记录耗时。命令 `npm test -- tests/restore.test.js` 可重复执行独立数据库演练。
4. 固定目标镜像摘要，用 `docker compose config --images` 核对后再拉取、重建。检查 /healthz、登录、业务数据和下一轮调度。确认无重复入账后才恢复流量及独立调度。使用内置调度时保持独立调度关闭。
5. 迁移失败、健康检查持续失败、余额或待审不符、调度异常时停止切流。停止新版本及所有调度，完整另存失败现场。将 KIDTASK_IMAGE 改回旧摘要并恢复对应配置，按 README 在全新目录恢复配套快照，核对权限，再重建并重复检查。若快照后已有新写入，先核对差异并制定补录方案，禁止直接覆盖。

### 升级至 0051

启动新版本前，按上方备份流程停写、保存完整 SQLite 快照并验证副本可恢复。家庭配置 JSON 无法恢复日程数据。迁移会永久删除日程时段、日程任务关联、旧日程绘图任务及提示词，并给已领养伙伴的孩子增加三个苹果。核对原任务、审核记录、积分和伙伴库存后再开放写入。回退时应同时恢复旧版本和升级前数据库。
