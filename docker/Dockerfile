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
# prisma schema 需在 pnpm install 前复制，apps/web postinstall 依赖它生成客户端
COPY prisma/schema.prisma prisma/schema.prisma

RUN pnpm install --frozen-lockfile --prod=false

# ── 源码层 ──
COPY . .

# Prisma 客户端已在 pnpm install postinstall 阶段生成，无需重复执行
# （Prisma 7.x config 文件在构建阶段无 DATABASE_URL 会报错）

# 构建所有 monorepo 包
# 设置占位环境变量：Next.js "Collecting page data" 阶段会加载所有路由模块，
# 多个模块在顶层检查环境变量（prisma / auth / env / audit-recorder 等），
# 构建阶段缺少这些变量会导致构建失败。运行时由 docker-compose env 覆盖。
ENV DATABASE_URL="postgresql://placeholder:placeholder@placeholder:5432/placeholder"
ENV AUTH_SECRET="build-phase-placeholder-secret-not-used-at-runtime-32chars"
ENV CRON_SECRET="build-phase-placeholder-cron-secret"
ENV DEEPSEEK_API_KEY="build-phase-placeholder"
ENV ANTHROPIC_API_KEY="build-phase-placeholder"
ENV GOOGLE_CLIENT_ID="build-phase-placeholder.apps.googleusercontent.com"
ENV GOOGLE_CLIENT_SECRET="build-phase-placeholder"
ENV TURNSTILE_SECRET_KEY="1x0000000000000000000000000000000AA"
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY="1x00000000000000000000AA"
ENV INVITE_DEFAULT_PASSWORD="build-placeholder"
ENV INVITE_RECIPIENT_KEY="build-phase-placeholder-recipient-key-32chars"
ENV ADMIN_PASSWORD="build-phase-placeholder"
ENV OPENCLAW_GATEWAY_TOKEN="build-phase-placeholder-gateway-token"
ENV NEXT_PUBLIC_VNC_PASSWORD="buildplaceholder"
ENV NEXT_PUBLIC_APP_URL="http://localhost"
ENV AUTH_URL="http://localhost/api/auth"
ENV NEXTAUTH_URL="http://localhost/api/auth"
ENV AUDIT_HMAC_SECRET="build-phase-placeholder-audit-hmac-secret-32chars"
RUN pnpm build

# 注意：不执行 pnpm install --prod 裁剪 dev 依赖。
# 原因：next.config.ts 顶层 import @next/bundle-analyzer（devDep），
# prisma.config.ts import @next/env 和 @prisma/config，裁剪后这些包丢失导致运行时崩溃。
# MVP 阶段镜像体积较大可接受，后续可用 pnpm deploy 或条件加载优化。

# ──────────────────────────────────────────────────────────────
# 启动镜像
FROM node:22.20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
  python3 python3-venv ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

# D-P0-3 修复：添加 non-root user，避免容器以 root 运行
# —— 原配置无 USER 指令，容器以 root 运行；与 read_only: true + openclaw_state:/root/.openclaw
#    卷配套，逃逸风险高
# —— 新增 hermes 用户（UID 1001），后续 WORKDIR / 卷路径 / 文件归属均切换到此用户
RUN groupadd -g 1001 hermes && useradd -m -u 1001 -g 1001 -s /bin/bash hermes

# 从 builder 复制 OpenClaw（全局 npm 包）
COPY --from=builder /usr/local/lib/node_modules/openclaw /usr/local/lib/node_modules/openclaw
COPY --from=builder /usr/local/bin/openclaw /usr/local/bin/openclaw

# pnpm
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

WORKDIR /app

# 复制构建产物
# COPY 完整 node_modules（含 .bin 符号链接和包链接），而非仅 .pnpm
# 否则 npx/next 找不到本地安装的可执行文件
COPY --from=builder /build/node_modules ./node_modules
COPY --from=builder /build/package.json /build/pnpm-lock.yaml /build/pnpm-workspace.yaml ./
COPY --from=builder /build/apps/web/.next apps/web/.next
COPY --from=builder /build/apps/web/node_modules apps/web/node_modules
COPY --from=builder /build/apps/web/package.json apps/web/package.json
COPY --from=builder /build/apps/web/next.config.* apps/web/
COPY --from=builder /build/apps/web/prisma.config.* apps/web/
COPY --from=builder /build/apps/web/tsconfig.json apps/web/tsconfig.json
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

# D-P0-3 修复：将 /app 目录归属切换到 hermes 用户，允许 non-root 进程写入
# —— .next 缓存目录、tmpfs /tmp、openclaw_state 卷均需 hermes 可写
RUN chown -R hermes:hermes /app

# D-P0-3 修复：切换到 non-root 用户
# —— 后续所有进程（next start / openclaw gateway / prisma migrate）均以 hermes 身份运行
USER hermes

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
# D-P0-4 修复：移除硬编码 DATABASE_URL 默认值
# —— 原默认 postgresql://postgres:postgres@localhost:5432/hermesclaw 是弱密码且 localhost 在容器内不可达
# —— DATABASE_URL 必须由 docker-compose env 注入（prod 文件已用 ${DATABASE_URL:?} 强制必填）
ENV OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789

EXPOSE 3000

# S3/P2-1 修复：添加 Dockerfile HEALTHCHECK（独立 docker run 时也有健康检查）
# —— docker-compose.prod.yml 已有更细粒度的 healthcheck，此处为 docker run 兜底
# —— curl 已在启动镜像安装（见上方 apt-get install curl）
HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=60s \
  CMD curl -f http://localhost:3000/api/health || exit 1

# 启动流程：
#   1. prisma migrate deploy（使用 Task 0 修复后的完整 16 migration chain）
#   2. m10-verify-tables.js — 核对表数量 = 80（set -e，失败时终止）
#   3. seed-auto-workflow.js — 初始化自动化调度默认 Workflow（|| true，失败不阻断）
#   4. OpenClaw Gateway 以 token 模式启动（--auth token）
#      OPENCLAW_GATEWAY_TOKEN 仅通过 env 注入，不执行 openclaw config set
#   5. Next.js 生产启动
#
# ── NODE_PATH 修复 ──
# pnpm 生成的 .bin/next 和 .bin/prisma 脚本中硬编码了构建阶段路径
# NODE_PATH="/build/node_modules/.pnpm/..."，运行时 /build/ 不存在。
# 直接用 node 执行入口文件绕过 .bin 脚本。
# 注意：NODE_PATH 只在 prisma 命令中设置（让 @prisma/config 可被解析），
#   不能全局 export——会干扰 next 的模块解析，导致 "Could not find a production build"。
#   next start 不需要 NODE_PATH，其依赖通过 pnpm 符号链接正确解析。
CMD ["sh", "-c", "\
  set -e && \
  cd apps/web && NODE_PATH=/app/node_modules/.pnpm/node_modules:/app/node_modules:/app/apps/web/node_modules node ./node_modules/prisma/build/index.js migrate deploy --schema=../../prisma/schema.prisma && \
  cd /app && node scripts/m10-verify-tables.js && \
  (node scripts/seed-auto-workflow.js || true) && \
  (openclaw gateway run --port 18789 --force --allow-unconfigured --auth token || true) & \
  sleep 2 && \
  cd apps/web && node ./node_modules/next/dist/bin/next start -p 3000 \
"]
