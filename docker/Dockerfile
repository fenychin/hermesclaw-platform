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

# 环境变量（部署时覆盖）
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermesclaw
ENV OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789

EXPOSE 3000

# 启动：先迁移数据库，再启动 Next.js + OpenClaw Gateway
CMD ["sh", "-c", "\
  cd apps/web && npx prisma db push --schema=../../prisma/schema.prisma --accept-data-loss && \
  cd /app && \
  openclaw gateway run --port 18789 --force --allow-unconfigured --auth none & \
  sleep 5 && \
  cd apps/web && node node_modules/.bin/next start -p 3000 \
"]
