# 11 运行与部署（Code Wiki）

> 信息核对时间 2026-09-07，分支 `V3.00.23.00-Beta`。
> 生产部署与蓝绿运维的**硬约束**以 AGENTS.md 第十三章为准（本章 §4 已按文件原文核读转写），
> 不要凭记忆改拓扑。

## 1. 环境变量体系

### 1.1 文件分布

| 文件 | 用途 |
| --- | --- |
| [apps/web/.env.example](../../apps/web/.env.example) | 开发环境变量模板（分节：数据库/AI 密钥/Auth/OAuth/加密密钥/Gateway/邮件/cron/邀约/CDN/默认值等） |
| apps/web/.env.local / .env | 本地实际值（不入库；根 README 的 `cp .env.example .env.local` 应在 apps/web 目录执行） |
| [apps/web/.env.test.example](../../apps/web/.env.test.example)、.env.test.local | 测试库连接（`DATABASE_URL_TEST` 覆盖逻辑见 [apps/web/vitest.config.ts](../../apps/web/vitest.config.ts)） |
| [docker/production.env.example](../../docker/production.env.example) | 生产模板，变量分级标注 [必填]/[推荐]/[可选]；复制到服务器 `/opt/hermesclaw/env/production.env`，chmod 600，严禁入库 |
| [apps/web/prisma.config.ts](../../apps/web/prisma.config.ts) | Prisma CLI 用：schema 路径 + `DATABASE_URL`（缺省本地 dev）+ `SHADOW_DATABASE_URL` + migrations.seed |

### 1.2 必填变量速查（生产，compose 用 `:?` 强制 + env.ts verifyRequiredEnv）

- 数据库：`DATABASE_URL`（托管 PG 或 compose 内置 postgres）、`POSTGRES_PASSWORD`
- 认证/安全：`AUTH_SECRET`(>=32)、`CRON_SECRET`、`AUDIT_HMAC_SECRET`、`SECRETS_ENCRYPTION_KEY`(>=32)、
  `ADMIN_PASSWORD`、`VNC_PASSWORD`、`TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY`、
  `INVITE_DEFAULT_PASSWORD`、`INVITE_RECIPIENT_KEY`(>=32)
- Gateway：`OPENCLAW_GATEWAY_TOKEN`
- 域名：`NEXT_PUBLIC_APP_URL`（构建期内联，改后需重build）、`AUTH_URL`、`NEXTAUTH_URL`、
  `AUTH_TRUST_HOST=true`（宝塔改写 Host 场景）
- 可选/推荐：`DEEPSEEK_API_KEY`/`ANTHROPIC_API_KEY`/`MINIMAX_API_KEY`/`ZHIPU_API_KEY`/
  `MOONSHOT_API_KEY`、Google OAuth、飞书/企微 OAuth（FEISHU_*/WECOM_*）、SMTP 系列、
  `UPSTASH_REDIS_REST_URL`(+TOKEN，未配置降级内存限流并告警)、`RESEARCH_SERVICE_URL`(默认
  http://research-service:8100)、`VISION_OCR_URL`(:8101)+`VISION_OCR_TOKEN`、`HERMES_API_URL`
  (默认 http://hermes:8000)、`OUTBOUND_PROXY`、`TRUSTED_PROXY_HOPS`(默认 1)、
  `LIVE_BROWSER_MODE`(img/vnc/screencast)、`BROWSER_*`、`VIDEO_ARCHIVE_STORAGE`+`OSS_*`、
  `YTDLP_COOKIES`、`SLOW_LANE_L2_AUTO_ENABLED`
- 生产安全门禁注入（不可漏）：`DEV_BYPASS_AUTH=false`、`HERMES_USE_MOCK=false`、
  `OPENCLAW_USE_MOCK=false`、`DISABLE_TURNSTILE=false`（prod.yml/bluegreen.yml 已显式注入）

## 2. 本地启动与常用命令

```bash
pnpm install                 # postinstall 自动 prisma generate
cd apps/web && cp .env.example .env.local   # 按需改 DATABASE_URL/AUTH_SECRET 等
pnpm dev                     # turbo dev -> Next.js (Turbopack) http://localhost:3000
```

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | Next.js dev server（3000）。需要本地 PostgreSQL；可用 embedded-postgres |
| `pnpm dev:all` | concurrently 起 web + sandbox + research 三进程（本地全家桶） |
| `pnpm dev:sandbox` | 沙盒服务 `apps/web/src/lib/server/sandbox/server.ts`（tsconfig.sandbox） |
| `pnpm dev:research` | PowerShell 执行 `apps/research-service/run.ps1` 起 Python 研究服务 |
| `pnpm start-db` / `pnpm stop-db` | embedded-postgres 启动/停止（数据目录 `~/.local/share/pgdata-v3`，端口 5432；依赖 `@embedded-postgres/darwin-*` 可选包，[apps/web/scripts/start-db.ts](../../apps/web/scripts/start-db.ts)） |
| `pnpm build` | turbo build：先构建 workspace 依赖，再 next build（生产类型检查严格） |
| `pnpm lint` / `pnpm typecheck` | turbo 全域 lint / tsc |
| `pnpm test` | turbo test -> 两个 vitest 项目（web + agent-os） |
| `pnpm test:kernel` / `test:e2e` / `test:smoke` / `test:boundary` | 定向测试（见 02 篇映射表） |
| `pnpm check:boundaries` / `check:industry-agnostic` / `check:base-standalone` / `check:brand` | 三域与品牌/独立性门禁 |
| `pnpm review:export` | 导出 code review bundle 到 output/review-bundle/ |

其他本地工具：`apps/web/scripts/`（check-invite-flow、diag-*、fix-admin、test-* 等诊断脚本）、
`prisma/` 下多个 seed/backfill（见下）。

## 3. Prisma 工作流

- Schema 唯一真相源在仓库根 [prisma/schema.prisma](../../prisma/schema.prisma)，客户端输出到
  `apps/web/src/generated/prisma-v3`（不入库）。
- 生成：`pnpm db:generate`（在 apps/web 内 = `prisma generate --schema=../../prisma/schema.prisma`；
  install 的 postinstall 已自动执行；改 schema 后必须重新 generate 并重启 dev server）。
- 迁移：全部命令在 `apps/web` 目录执行（schema 相对路径 + prisma.config.ts）：
  - `pnpm exec prisma migrate dev --name xxx`：开发期生成新迁移；
  - `pnpm exec prisma migrate deploy`：环境/生产应用迁移（CI G1 用同款，见 §6）；
  - `pnpm exec prisma migrate status`：查 drift。
  - 迁移链：`prisma/migrations/` 自 `20260613115916_init` 起 70+ 条增量，最新
    `20260905120000_model_usage_record_governance_refs`；`README-baseline.md` 说明历史
    （曾 db push 演进 -> 全量快照 baseline 冲突 -> 增量修复），改迁移前先读该文件。
- Seed：`prisma/seed.ts`（经 prisma.config migrations.seed 由 migrate 触发）、
  `seed-trade.ts`/`seed-skills.ts`/`seed-tools.ts`/`seed-logs.ts`/`seed-growth.ts`/
  `seed-ft-skills.ts`/`seed-ft-workflows.ts`/`seed-inquiry-workflow.ts` 等（`pnpm -F @hermesclaw/web seed:trade` 之类入口）。
- 生产红线：数据库迁移 **additive only（只加不删）**，禁止 migrate down / db push 演进生产
  （AGENTS.md §13.5、§13.1 相关）；详见 §7。

## 4. Docker 拓扑与蓝绿切换（按 AGENTS.md 第十三章原文核读）

### 4.1 拓扑与端口绑定（13.1 / 13.2）

```
129.204.7.198（宝塔反代，域名 os.acadai.cn） -> proxy_pass http://139.224.245.136:3000
139.224.245.136（生产机）：
  Nginx router-3000.conf 监听 0.0.0.0:3000（承接公网 3000 与全部本机流量）
    + upstream app_pool（primary = 活跃色 / backup = 回滚色）
    + /api/notification-channels -> 硬编码 127.0.0.1:3002 或 :3001（活跃色）
    + /api/schedules             -> 硬编码 127.0.0.1:3002 或 :3001（活跃色）
  Docker app-blue  = 127.0.0.1:3002:3000（候选色）
  Docker app-green = 127.0.0.1:3001:3000（活跃色）
  sidecar：cron / research-service / vision-ocr-service / hermes / browser-vnc
           （APP_URL / INTERNAL_SEARCH_URL 指向活跃色）
```

端口绑定铁律（红线 1）：容器**只绑 loopback**（blue=3002 / green=3001），**禁止绑 `0.0.0.0:3000`**
（与 router-3000.conf 监听冲突）。当前文件即此形态（[docker/docker-compose.bluegreen.yml](../../docker/docker-compose.bluegreen.yml)）。

### 4.2 切流三件套（红线 2）

蓝绿切流 = 修改 router-3000.conf 的三处并保持一致：
1) `upstream app_pool` 的 primary 端口；
2) `/api/notification-channels` 硬编码端口；
3) `/api/schedules` 硬编码端口。
三处**必须全部**切到新活跃色，漏切任一处会导致该 API 仍走旧色（2026-08-26 事故：promote 只切
app_pool，漏切两个硬编码 location）。另需同步 `hermesclaw-upstream.conf` 的
`HERMESCLAW_ACTIVE_PORT` 块、`--force-recreate` sidecar 注入 `ACTIVE_APP_HOST`、
写 `/opt/hermesclaw/active-color` 与 `deployed.json`。

### 4.3 标准升级流程（13.3，五步摘要）

1. 构建候选镜像：**必须在服务器本地构建**（CI/GitHub Actions 构建已实测不可用，等待会拖垮内存）；
   用 `git worktree add --detach /opt/hermesclaw/repo-<tag> <SHA>` 独立目录；构建前停非核心
   sidecar 释放内存（机器 8G 硬约束；Dockerfile 内置 `NODE_OPTIONS=--max-old-space-size=2048`，
   禁止活跃实例+sidecar 全跑时并发构建）。
2. 准备候选色（旧服务全程不动）：`docker compose -p docker -f prod.yml -f bluegreen.yml up -d app-<目标色>`，
   stop-then-up（`docker stop -t 5` + rm + up）替代 `--force-recreate`。
3. 健康检查：目标色 `/api/health` healthy；`docker exec` 冒烟 `/api/version` = 目标 SHA，
   且经 loopback（3001=green/3002=blue）访问返回目标 SHA。
4. promote：router-3000 三切流点全改（sed 后 `nginx -t` 校验）；同步 upstream 配置与 sidecar；
   公网全链路验证（`/api/version`、`/api/schedules/templates`、`/api/notification-channels`）。
5. 保留回滚安全网：旧色不立即 stop（双实例并存约 5G <= 8G 可承受），确认稳定后再停。

### 4.4 事故档案（13.4，一句话）

2026-08-25 502：promote 切到仅绑 loopback 的 green 后 stop 了唯一绑 `0.0.0.0:3000` 的 blue，
公网 3000 无人监听 -> 502；此后演进为 router-3000 路径路由拓扑（见 4.1），勿再双绑 `0.0.0.0:3000`。

### 4.5 递进发布审批门禁（13.7，要点）

- 单一候选色：一次发布新版本只能部署在**唯一**候选色；候选色=新版本、活跃色=上一稳定版本，
  两色必须不同 SHA，禁止双色同版本。
- 管理员批准门禁：候选色健康上线后必须先由管理员在候选色上完整验收并**显式批准**
  （X-Hermes-Preview 头 / loopback / SSH 隧道验证，或 `deploy-bluegreen.sh --promote` 人工确认），
  才允许 promote 到面向普通用户的活跃色；严禁未批准即全量切流。
- 违规按 P0 治理事故处理并复盘。

### 4.6 compose 文件家族（docker/）

| 文件 | 内容 |
| --- | --- |
| [docker-compose.yml](../../docker/docker-compose.yml) | 本地沙盒/canary 天花板：postgres + app（Next.js+OpenClaw Gateway 双进程同容器），OpenClaw 认证仅 env token |
| [docker-compose.prod.yml](../../docker/docker-compose.prod.yml) | 生产：postgres(可禁用，托管 PG 优先) + app(只读根 FS/shm 512m/tmpfs/资源限制/健康检查) + cron(alpine crond) + browser-vnc + research-service(8100) + vision-ocr-service(8101) + hermes(8000 记忆桥)；IMAGE_TAG 必填 |
| [docker-compose.bluegreen.yml](../../docker/docker-compose.bluegreen.yml) | 双实例 override：app-blue(3002)/app-green(3001)，stop_grace_period 10m 与 server.js SHUTDOWN_GRACE_MS 配套 |
| [docker-compose.canary.yml](../../docker/docker-compose.canary.yml) | Canary 叠加（prod 文件头注释的使用方式） |
| [docker-compose.test.yml](../../docker/docker-compose.test.yml) | CI/测试用 |
| [browser-vnc/](../../docker/browser-vnc/) | Chromium+noVNC 容器（Dockerfile/supervisord/nginx-cdp.conf 等） |
| [Dockerfile](../../docker/Dockerfile) | 应用镜像（monorepo 根 context；构建期内联 NEXT_PUBLIC_*；GIT_SHA/BUILD_TIME 注入；yt-dlp/ffmpeg；openclaw 符号链接防 COPY 解引用） |
| [crontab](../../docker/crontab) | cron sidecar 调度的 19 个 `/api/...` 端点（Bearer CRON_SECRET），与 vercel.json 一致 |

## 5. CI 职责（.github/workflows/）

[ci.yml](../../.github/workflows/ci.yml)（push/PR 全量）jobs：

| Job | 职责 |
| --- | --- |
| domain-boundary | pnpm check:boundaries + check:industry-agnostic + check:base-standalone + agent-os 自包含脚本（防依赖 @hermesclaw/*） |
| typecheck | pnpm typecheck |
| lint | eslint（apps/web 历史债走基线 scripts/lint-baseline-check.mjs） |
| build | prisma generate 后 pnpm build（next build 生产构建；失败上传诊断产物） |
| test | pnpm test（vitest 两个 project） |
| release-gate-g1-g2 | 起 Postgres 15（端口 55432）：G1 fresh PG 上 prisma migrate deploy/status + smoke；G2 web 全量 vitest（OPENCLAW_USE_MOCK=true）；G1.5 回滚策略说明（forward-fix 迁移优先） |
| secret-scan | gitleaks 凭据扫描（历史泄密事故后接入） |

Node 版本统一 22.20（与 Dockerfile 对齐）。[build-push.yml](../../.github/workflows/build-push.yml)：
push 到发布分支时构建 `ghcr.io/fenychin/hermesclaw-app:<short_sha>`（+latest），BuildKit gha 缓存，
构建后冒烟 yt-dlp/ffmpeg/openclaw。**部署红线：生产不得依赖此 CI 出镜像（额度不可用），镜像在
服务器本地构建**（§4.3），脚本 [deploy-bluegreen.sh](../../scripts/deploy-bluegreen.sh) 走
`IMAGE_TAG_BLUE/GREEN` 双 tag。

## 6. 脚本索引（scripts/ 顶层，文件名 + 用途 + 适用范围）

部署/运维类：

| 脚本 | 用途 | 范围 |
| --- | --- | --- |
| deploy-bluegreen.sh | 蓝绿部署：候选色起容器、健康检查、promote/回滚编排（--promote 人工确认） | 生产服务器 |
| deploy-quick.sh | 快速部署：读取当前 commit SHA 拉 ghcr 镜像部署，--promote 注入 ACTIVE_APP_HOST 并 recreate sidecar | 生产服务器 |
| switch-upstream.sh | Nginx upstream 切换（白名单 3000/3001；3002 场景直接 sed router-3000.conf，见 AGENTS 13.2 注） | 生产服务器 |
| _deploy_wecom5_green.sh / _promote_wecom5_green.sh / _verify_wecom5_brand.sh | 企微 5 期绿色发布的一键部署/提升/品牌验证（下划线前缀=一次性） | 生产服务器 |
| gen-prod-secrets.sh | 生成生产随机密钥 | 生产服务器 |
| ecs-setup.sh / ecs-ssh-recover.sh | ECS 初始化 / SSH 恢复 | 生产服务器 |
| rollback-drill.ts / canary-release.ts | 回滚演练 / Canary 发布辅助 | 运维演练 |
| db-backup.sh | 数据库备份 | 生产服务器 |
| smoke-test.sh | 冒烟 | 服务器/本地 |

校验/检查类：pre-commit-check.mjs、lint-baseline-check.mjs、brand-leak-check.mjs、
industry-agnostic-check.mjs、base-standalone-check.mjs、scan-ui-debt.mjs、
check-contract-usage.ts（web 内）、verify-*.ps1/mjs/py（页面/运行时/聊天一致性核验）、
e2e-nav-check.ps1 / e2e-smoke.ps1、smoke-test-connectors.mjs(.ps1)、list-connectors.mjs、
v05-remote-success-proof.sh、verify-chat-*.py。

数据/迁移类：init-neon.mjs、mark-migrations-applied.mjs、fix-migration-datetime.mjs、
m4-backfill-sessions.ts、m4-verify-consistency.ts、cleanup-duplicate-agents.ts、
fix-connectors.ts、diag-connectors.ts、inject-test-logs.ts、m10-verify-tables.js、
create-file-record-table.(js/sql)、seed-auto-workflow.(ts/js)、seed-workflow.mjs、
register-ft-capabilities.ts、agent-os-migrate.cjs（历史拆分迁移）、p3-umbrella-rewrite.cjs /
p5-6-rewrite-imports.cjs / p5-6-scan-*.cjs（伞包收敛期脚本）、update-* 等。

性能/门禁类：perf/baseline.ts、perf/report.ts、verification/（check-db/eval-gate/kb-import/
s3-soak-test/seed-mock-kb）。

> 说明：上表为顶层脚本按用途归纳；部分一次性脚本以下划线/日期命名。执行任何生产部署前
> 先读 AGENTS.md 第十三章与对应脚本头注释。

## 7. 部署红线提醒（浓缩）

1. 拓扑红线：容器只绑 loopback（blue=3002/green=3001），router-3000.conf 监听 0.0.0.0:3000；
   改拓扑前先读 AGENTS.md 13.1/13.2（禁止凭感觉）。
2. 切流三件套必须同步（app_pool + 两个硬编码 location），promote 前先核 `/opt/hermesclaw/active-color`
   与 Nginx upstream 一致。
3. 镜像在服务器本地构建（worktree + 停 sidecar），禁止依赖 CI 镜像与并发构建（8G 内存）。
4. 数据库 additive only、禁 migrate down；`docker/*.yml` 以服务器 `/opt/hermesclaw/repo/docker/`
   为准，本地改动必须 scp 同步，先 `docker compose config` 验证。
5. 递进发布：单一候选色、双色不同 SHA、管理员批准后才能面向普通用户全量切流（AGENTS 13.7）。
6. 公网验证必须含 129 反代全链路（外部 curl），且注意 129 会丢弃自定义头 `x-workspace-id`
   （多 workspace 切换在公网失效的已知约束，排查用源站本机直连带 header）。
7. 环境变量：生产必填项齐全（:? 语法 + env.ts verifyRequiredEnv 双重强制）；`NEXT_PUBLIC_*`
   构建期内联，改动必须重 build。

## 8. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖
- [03-database](./03-database.md) - 数据模型总览
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 运行时池与边车
- [11-run-deploy](./11-run-deploy.md) - 运行与部署（本篇）
