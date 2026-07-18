# ─── HermesClaw 生产构建阶段 ───
FROM node:22.20-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
  python3 python3-pip python3-venv git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

# pnpm
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

# OpenClaw 2026.6.11（冻结版本）
RUN npm install -g openclaw@2026.6.11

WORKDIR /build

# ── 依赖层 ──
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/hermes-runtime-pool/package.json packages/hermes-runtime-pool/package.json
COPY packages/event-contracts/package.json packages/event-contracts/package.json
COPY packages/hermes-kernel/package.json packages/hermes-kernel/package.json
COPY packages/openclaw-adapter/package.json packages/openclaw-adapter/package.json
COPY packages/industry-pack-sdk/package.json packages/industry-pack-sdk/package.json

RUN pnpm install --frozen-lockfile --prod=false

# ── 源码层 ──
COPY . .

# Prisma 客户端生成
RUN cd apps/web && npx prisma generate --schema=../../prisma/schema.prisma

# 构建所有 monorepo 包
RUN pnpm build

# v5: 编译 scripts/src → scripts/dist（TS 唯一源码，Docker 只运行 dist JS）
# 复用现有 builder 的 node_modules（含 pg）；不创建独立 scripts-builder stage
RUN pnpm -w build:scripts

# ── 生产依赖裁剪 ──
RUN pnpm install --frozen-lockfile --prod --ignore-scripts \
  && cp -R node_modules/.pnpm node_modules_prod/.pnpm 2>/dev/null || true

# ──────────────────────────────────────────────────────────────
# 启动镜像
FROM node:22.20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
  python3 python3-venv ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

# 从 builder 复制 OpenClaw（全局 npm 包）
COPY --from=builder /usr/local/lib/node_modules/openclaw /usr/local/lib/node_modules/openclaw
COPY --from=builder /usr/local/bin/openclaw /usr/local/bin/openclaw

# pnpm
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

WORKDIR /app

# 复制构建产物
COPY --from=builder /build/node_modules/.pnpm ./node_modules/.pnpm
COPY --from=builder /build/node_modules/.modules.yaml ./node_modules/.modules.yaml 2>/dev/null || true
COPY --from=builder /build/package.json /build/pnpm-lock.yaml /build/pnpm-workspace.yaml ./
COPY --from=builder /build/apps/web/.next apps/web/.next
COPY --from=builder /build/apps/web/package.json apps/web/package.json
COPY --from=builder /build/apps/web/next.config.* apps/web/
COPY --from=builder /build/packages packages

# Prisma client + schema
COPY --from=builder /build/apps/web/src/generated apps/web/src/generated
COPY --from=builder /build/prisma prisma

# 公共资源
COPY --from=builder /build/apps/web/public apps/web/public

# COPY 验证脚本（容器内迁移后校验使用）
COPY scripts/m10-verify-tables.js scripts/m10-verify-tables.js

# COPY 自动化调度 Workflow seed 脚本（migrate deploy 后、app 启动前执行）
COPY scripts/seed-auto-workflow.js scripts/seed-auto-workflow.js

# v5: COPY deliverable workflows bootstrap 编译产物 + config（只 COPY dist，不 COPY src）
# scripts/dist 由 builder 阶段 pnpm -w build:scripts 生成
COPY --from=builder /build/scripts/dist scripts/dist
COPY --from=builder /build/scripts/config scripts/config

# v5: Gateway health check 环境变量
# OPENCLAW_GATEWAY_URL 与 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 由 docker-compose env_file 注入
# GATEWAY_PID 由 CMD 在启动 gateway 后动态捕获

# ── Hermes Agent Adapters 完成度（L2 级）──
# ProcessProvisioner / mcp-client / session-adapter / memory-adapter /
# skill-invoke 当前为 L2 级完成度（沙盒/单元测试验证），未接入生产 chat
# 路径。hermesClient 走 HTTP + Mock（dev 默认 mock，prod 可选真实 HTTP）。
# 详见 docs/m10-task1-architecture-status-report.md + docs/m5-closure-report.md
# 追溯性说明。
#
# ── OpenClaw Gateway 认证方式 ──
# --auth token 模式：仅使用 OPENCLAW_GATEWAY_TOKEN 环境变量注入，
# 不执行 openclaw config set 双写（避免 OpenClaw issue #9028 双来源
# 不一致导致的静默认证失败）。
# OPENCLAW_GATEWAY_TOKEN 由 docker-compose env_file 注入，Gateway 进程
# 从环境变量直接读取（process.env.OPENCLAW_GATEWAY_TOKEN）。
#
# ── prisma migrate deploy（非 db push）──
# 使用 Task 0 修复后的完整 16 migration chain。
# 容器首次启动自动建表，后续启动检验 migration 幂等性。

# ── 容器内迁移验证（m10-verify-tables.js）──
# 在 migrate deploy 之后、app 启动之前执行。
# 核对 pg_tables 业务表数量 = schema.prisma model 数量。
# 不得仅依赖 "migrate deploy 零报错"，必须额外核对实际建表数量。
# 校验失败时容器启动中止（set -e），避免在残废数据库上运行应用。

# 环境变量（部署时覆盖）
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermesclaw
ENV OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789
# v5: Gateway health check 三层 readiness 配置
# OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 必须由 docker-compose env_file 显式注入
# 不设默认值；缺失时 health-check 报 gateway_protocol_health_unconfigured 并非零退出
# 部署前必须确认 openclaw@2026.6.11 实际暴露的正式 health endpoint path
ENV GATEWAY_HEALTH_TIMEOUT_MS=15000
ENV GATEWAY_HEALTH_RETRY_MS=1000
ENV GATEWAY_TERM_GRACE_MS=5000

EXPOSE 3000

# 启动流程（v5）：
#   1. prisma migrate deploy（使用 Task 0 修复后的完整 16 migration chain）
#   2. m10-verify-tables.js — 核对表数量 = 80（set -eu，失败时终止）
#   3. seed-auto-workflow.js — 初始化自动化调度默认 Workflow（|| true，既有行为保留）
#   4. seed-deliverable-workflows.js — Hermes 系统级 Workflow bootstrap（v5 新增）
#      失败显式退出，禁止 || true 吞错
#   5. OpenClaw Gateway 后台启动，捕获 GATEWAY_PID
#   6. openclaw-gateway-health-check.js — 三层 readiness（process/tcp/protocol），替代 sleep 5
#      接收 GATEWAY_PID，只管理该 PID；失败时 TERM → wait → KILL → 非零退出
#   7. Next.js 生产启动（exec 替换 shell 进程，成为 PID 1）
CMD ["sh", "-c", "\
  set -eu && \
  cd apps/web && npx prisma migrate deploy --schema=../../prisma/schema.prisma && \
  cd /app && node scripts/m10-verify-tables.js && \
  (node scripts/seed-auto-workflow.js || true) && \
  node scripts/dist/seed-deliverable-workflows.js && \
  openclaw gateway run --port 18789 --force --allow-unconfigured --auth token & \
  GATEWAY_PID=$! && export GATEWAY_PID && \
  node scripts/dist/openclaw-gateway-health-check.js && \
  cd apps/web && \
  exec node node_modules/.bin/next start -p 3000 \
"]
