#!/usr/bin/env bash
# ────────────────────────────────────────────────────────────────────────────
# HermesClaw 部署脚本（v2 — ghcr.io 镜像版本）
#
# 重构（2026-08-04）：
#   原方案在服务器上 docker build，存在 3 个根本缺陷：
#   1. 镜像无标签（<none>），无法追溯 commit
#   2. 构建耗时 8-10 分钟，改一行代码就要全量构建
#   3. 代码与镜像版本脱节（git pull 了但没 build）
#
# 新流程：
#   1. 本地 git rev-parse 获取 commit SHA
#   2. 服务器 docker pull ghcr.io/fenychin/hermesclaw-app:<sha>
#   3. 同步代码（用于 prisma migrations + 配置文件）
#   4. 跑 prisma migrate deploy
#   5. 用 IMAGE_TAG=<sha> 启动容器
#   6. 等待健康检查
#   7. Smoke test 验证版本 + 功能
#
# 用法：
#   ./scripts/deploy-quick.sh              # 部署当前 commit
#   ./scripts/deploy-quick.sh <commit-sha>  # 部署指定 commit
#   ./scripts/deploy-quick.sh --build      # 服务器本地构建（无 GitHub Actions 时用）
#
# 前置条件：
#   - GitHub Actions workflow (.github/workflows/build-push.yml) 已触发构建
#   - ghcr.io 镜像为 private，服务器需先 docker login ghcr.io
# ────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── 配置 ──
REMOTE_HOST="${DEPLOY_HOST:-root@139.224.245.136}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/hermesclaw/repo}"
ENV_FILE="${DEPLOY_ENV_FILE:-/opt/hermesclaw/env/production.env}"
COMPOSE_FILE="docker/docker-compose.prod.yml"
REGISTRY="ghcr.io"
OWNER="fenychin"
IMAGE="hermesclaw-app"
BASE_URL="${BASE_URL:-https://os.acadai.cn}"

# 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

log() { echo -e "${CYAN}[$(date +%H:%M:%S)]${NC} $*"; }
ok()  { echo -e "${GREEN}[$(date +%H:%M:%S)] ✓${NC} $*"; }
warn(){ echo -e "${YELLOW}[$(date +%H:%M:%S)] ⚠${NC} $*"; }
err() { echo -e "${RED}[$(date +%H:%M:%S)] ✗${NC} $*" >&2; }

# ── 参数解析 ──
MODE="pull"  # 默认拉镜像模式
TARGET_SHA=""
for arg in "$@"; do
  case $arg in
    --build)  MODE="build" ;;  # 服务器本地构建（无 GitHub Actions 时用）
    --no-migrate) SKIP_MIGRATE=true ;;
    --*) echo "未知参数: $arg"; exit 1 ;;
    *) TARGET_SHA="$arg" ;;  # 指定 commit SHA
  esac
done

# 如果未指定 SHA，用当前 HEAD
if [ -z "$TARGET_SHA" ]; then
  TARGET_SHA=$(git rev-parse HEAD)
fi
SHORT_SHA=$(echo "$TARGET_SHA" | cut -c1-7)
FULL_IMAGE="$REGISTRY/$OWNER/$IMAGE:$SHORT_SHA"

# ── 检查远程连接 ──
log "检查服务器连接..."
if ! ssh -o ConnectTimeout=5 "$REMOTE_HOST" "echo ok" >/dev/null 2>&1; then
  err "无法连接到 $REMOTE_HOST"
  exit 1
fi
ok "服务器连接正常"

log "目标版本: $SHORT_SHA"
log "镜像: $FULL_IMAGE"

# ── Step 1: 同步代码（用于 prisma migrations + 配置文件）──
log "同步代码到服务器（rsync 增量）..."
START_TS=$(date +%s)

RSYNC_EXCLUDES=(
  --exclude '.git/'
  --exclude 'node_modules/'
  --exclude '.next/'
  --exclude 'apps/web/.next/'
  --exclude 'packages/*/dist/'
  --exclude '.turbo/'
  --exclude 'docs/'
  --exclude 'tests/'
  --exclude '.env'
  --exclude '.env.*'
  --exclude '*.md'
  --exclude '.claude/'
  --exclude '.agents/'
  --exclude '.workbuddy/'
)

rsync -az "${RSYNC_EXCLUDES[@]}" ./ "$REMOTE_HOST:$REMOTE_DIR/"
SYNC_END_TS=$(date +%s)
ok "代码同步完成（$((SYNC_END_TS - START_TS))秒）"

# ── Step 2: 镜像获取（pull 或 build）──
if [ "$MODE" = "pull" ]; then
  log "拉取镜像: $FULL_IMAGE"
  if ! ssh "$REMOTE_HOST" "docker pull $FULL_IMAGE"; then
    err "镜像拉取失败: $FULL_IMAGE"
    err ""
    err "可能原因："
    err "  1. GitHub Actions 构建未完成（push 后约 3-5 分钟）"
    err "  2. 服务器未 docker login ghcr.io（运行: echo \$GITHUB_PAT | docker login ghcr.io -u fenychin --password-stdin）"
    err "  3. 镜像为 private，需 PAT 有 read:packages 权限"
    err ""
    err "临时方案：用 --build 模式在服务器本地构建"
    err "  ./scripts/deploy-quick.sh --build"
    exit 1
  fi
  ok "镜像拉取完成"
elif [ "$MODE" = "build" ]; then
  log "服务器本地构建镜像（fallback 模式，无 GitHub Actions 时用）..."
  BUILD_START=$(date +%s)
  if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    DOCKER_BUILDKIT=1 COMPOSE_DOCKER_CLI_BUILD=1 \
    GIT_SHA=$TARGET_SHA BUILD_TIME=$(date +%s) \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE build app"; then
    err "镜像构建失败"
    exit 1
  fi
  BUILD_END=$(date +%s)
  ok "镜像构建完成（$((BUILD_END - BUILD_START))秒）"
fi

# ── Step 3: 数据库迁移 ──
if [ "${SKIP_MIGRATE:-false}" != "true" ]; then
  log "运行数据库迁移（prisma migrate deploy）..."
  # 用旧镜像跑迁移（避免新镜像启动失败影响迁移）
  # 迁移幂等：已应用的 migration 不会重复执行
  if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE run --rm --no-deps app \
    sh -c 'cd apps/web && NODE_PATH=/app/node_modules/.pnpm/node_modules:/app/node_modules:/app/apps/web/node_modules node ./node_modules/prisma/build/index.js migrate deploy --schema=../../prisma/schema.prisma'"; then
    err "数据库迁移失败"
    err "可加 --no-migrate 跳过迁移（不推荐）"
    exit 1
  fi
  ok "数据库迁移完成"
fi

# ── Step 4: 重建容器（用指定版本镜像）──
log "重建容器（版本: $SHORT_SHA）..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d app --no-deps --force-recreate"
ok "容器重建完成"

# ── Step 5: 等待健康检查 ──
log "等待容器健康检查..."
HEALTH_START=$(date +%s)
MAX_WAIT=90
while true; do
  HEALTH=$(ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    IMAGE_TAG=$SHORT_SHA \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps app --format '{{.Health}}' 2>/dev/null || echo 'unknown'")
  if echo "$HEALTH" | grep -qi "healthy"; then
    ok "容器健康检查通过"
    break
  fi
  ELAPSED=$(( $(date +%s) - HEALTH_START ))
  if [ $ELAPSED -gt $MAX_WAIT ]; then
    warn "健康检查超时（${MAX_WAIT}秒）"
    warn "查看日志：ssh $REMOTE_HOST 'cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE logs app --tail 50'"
    break
  fi
  printf "."
  sleep 5
done
echo ""

# ── Step 6: Smoke test ──
log "运行 smoke test..."
sleep 5  # 等 Next.js 启动完成

# 版本校验
VERSION_RESPONSE=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s http://localhost:3000/api/version 2>/dev/null" || echo '{}')
ACTUAL_SHA=$(echo "$VERSION_RESPONSE" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 || echo "unknown")

if [ "$ACTUAL_SHA" = "unknown" ] || [ -z "$ACTUAL_SHA" ]; then
  warn "版本端点返回异常: $VERSION_RESPONSE"
elif [ "$(echo "$ACTUAL_SHA" | cut -c1-7)" != "$SHORT_SHA" ]; then
  err "版本不匹配！期望 $SHORT_SHA，实际 $(echo "$ACTUAL_SHA" | cut -c1-7)"
  err "镜像版本与代码不一致，部署失败"
  exit 1
else
  ok "版本一致: $SHORT_SHA"
fi

# 健康检查
HEALTH_STATUS=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null" || echo "000")
if [ "$HEALTH_STATUS" = "200" ]; then
  ok "/api/health 可达 (200)"
else
  warn "/api/health 返回 $HEALTH_STATUS"
fi

# ── 总结 ──
TOTAL_TIME=$(( $(date +%s) - START_TS ))
echo ""
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo -e "${GREEN}  部署完成！版本: $SHORT_SHA${NC}"
echo -e "${GREEN}  总耗时：${TOTAL_TIME}秒${NC}"
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo ""
log "镜像: $FULL_IMAGE"
log "同步耗时: $((SYNC_END_TS - START_TS))秒"
echo ""
ok "访问 $BASE_URL/api/version 验证版本"
ok "访问 $BASE_URL 验证功能"
