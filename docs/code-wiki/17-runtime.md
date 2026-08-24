# 17 - 本地开发、调试、部署和故障排除

该文件是操作章节：如何安装、运行、调试和部署 HermesClaw-v3。

## 先决条件

Node.js 20.x（apps/web/package.json 中的引擎）。
pnpm 11.5.2（packageManager 需要）。
PostgreSQL 13+（生产）或 SQLite 通过 @prisma/adapter-better-sqlite3（开发）。
可选：用于 apps/research-service 中的研究微服务的 Python 3.11+。

## 安装

[安装bash]
即插即用安装
cp .env.example .env.local
然后填写所需的键：
ANTHROPIC_API_KEY、DEEPSEEK_API_KEY（可选）、DATABASE_URL、NEXTAUTH_SECRET、NEXTAUTH_URL、TAVILY_API_KEY（可选）。

注意事项：
1. .env.local 被 git 忽略。
2. .env.test.example / .env.test.local 由 vitest （单独的数据库）使用。
3. .env.development.local 用于生产版本。

## 数据库

运行这个序列：
1. pnpm db:generate （在 schema.prisma 更改之后）。
2. pnpm exec prisma migrate dev（运行迁移）。
3. pnpm exec prisma migrate 重置（仅限开发重置）。
4. 种子：pnpm 种子：日志、种子：贸易、种子：技能、种子：工具、种子：Workspace、种子：ft-skills、种子：ft-workflows、种子：自动工作流。

## 开发服务器

网络（Turbopack）：pnpm dev - http://localhost:3000.
沙箱服务器（单独的进程）：pnpm dev:sandbox。
两者并行：pnpm dev:all。

Turbopack 开发模式通过 Instrumentation.ts（/api/auth/session、/api/auth/providers、/api/auth/csrf）触发开发模式身份验证预热。这消除了 Auth.js v5 在冷编译时引发的 ClientFetchError。

## 常见任务

从存储库根目录运行其中任何一个：
1. pnpm 构建 - Turbo 构建。
2. pnpm lint - 涡轮 lint。
3. pnpm 测试 - Turbo 运行测试。
4. pnpm test:kernel - Hermes-kernel 单元测试。
5. pnpm 测试：e2e - vitest e2e 测试（apps/web）。
6. pnpm test:boundary - 按名称过滤的边界测试。
7. pnpm test:smoke——外贸冒烟测试。
8. pnpm exec tsc --noEmit - 类型检查。
9. pnpm review:export - 将当前 diff 捆绑到 markdown 中。

## 生产构建

构建顺序：
1. pnpm --filter @orrix/agent-os 构建。
2. pnpm --filter @hermesclaw/web 构建。

> 归档说明：本文档的构建依赖引用符合 @orrix/agent-os 伞包新架构——原 `@hermesclaw/event-contracts`、`@hermesclaw/hermes-kernel`、`@hermesclaw/hermes-runtime-pool`、`@hermesclaw/openclaw-adapter`、`@hermesclaw/industry-pack-sdk` 五个独立包已合并为单一伞包 `@orrix/agent-os`。`@hermesclaw/shared-types` 与 `@hermesclaw/web` 仍为独立消费包。

## Cron 作业（Vercel Cron 或任何 HTTP cron）

每个 cron 路由均可通过 HTTP 访问。推荐节奏：
1. /api/cron/canary-eval，每 5 分钟一次。
2. /api/cron/capability-health，每 1 小时一次。
3. /api/cron/evaluation，每 24 小时一次。
4. /api/cron/expire-approvals，每 1 小时一次。
5. /api/cron/expire-leases，每 1 小时一次。
6. /api/cron/workflow-timeout，每 5 分钟一次。
7. /api/cron/invite-email-outbox，每 1 分钟一次。
8. /api/cron/invite-onboarding-outbox，每 1 分钟一次。
9. /api/cron/invite-sweep-expiry，每 1 小时一次。
10. /api/cron/session-dualwrite-check，每 5 分钟一次。
11. /api/cron/tavily-quota-check，每 1 小时一次。
12. /api/cron/intel-heartbeat，每 30 秒一次（开发模拟）。
13. /api/cron/user-cron-tick，每 1 分钟一次。## 沙盒服务器

pnpm dev:sandbox 启动一个独立的节点服务器，用于通过代码执行器Connector执行代码片段。从环境 SANDBOX_PORT 监听端口。

## 研究微服务

apps/research-service/ 是一个 Python FastAPI 应用程序。提出来：
1. cd apps/research-service。
2. python -m venv .venv。
3. pip install -rrequirements.txt。
4. Windows 上的 ./run.sh 或 run.ps1。

Docker：请参阅 docker/Dockerfile。

## 码头工人

docker/ 包含 docker-compose。研究服务有自己的 Dockerfile。

## 调试

1. /api/diag-env - 转储环境诊断信息（仅限开发）。
2. /api/health - 活性检查。
3. /api/internal - 门控内部端点。

## 常见故障模式

1. Prisma 过时客户端：运行 pnpm db:generate 并重新启动 dev。
2. 开发中的 Auth.js CSRF 错误：instrumentation.ts prewarm 应该修复；否则清除 .next 缓存。
3. 电子邮件速率限制：提高每个Workspace的 EMAIL_DEFAULT_RATE_LIMIT_PER_HOUR。
4. 能力健康状况下降：检查 /api/cron/capability-health 和绑定的 RuntimeLease 状态。
5. L4 审批陷入待定状态：/api/cron/expire-approvals 扫描，但管理员可以手动决定。

## 评论包

对于外部 AI 代码审查，该项目提供了一个审查包导出器。运行以下任意一个：
1. pnpm review：导出 - 当前差异。
2. pnpm review:export:staged - 仅分阶段更改。
3. pnpm review:export:since - 自 main 以来。

输出写入output/review-bundle/hermesclaw-review-diff-latest.md。