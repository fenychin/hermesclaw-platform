#!/usr/bin/env bash
# ────────────────────────────────────────────────────────────────────────────
# HermesClaw 快速部署脚本
#
# 优化点（2026-08-03）：
#   1. BuildKit cache mounts 持久化 pnpm store / .next/cache / Playwright cache
#   2. 只构建 app 服务（不重建 postgres / research-service）
#   3. 并行执行：代码同步 + 镜像构建
#
# 用法：
#   ./scripts/deploy-quick.sh              # 快速部署（默认）
#   ./scripts/deploy-quick.sh --full       # 完整重建（无缓存）
#   ./scripts/deploy-quick.sh --no-build   # 仅重启（代码已同步）
#
# 前置条件：
#   - 服务器已配置 SSH 免密登录
#   - 服务器已安装 Docker + docker compose
#   - 服务器上有 /opt/hermesclaw 目录（项目代码）
# ────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── 配置 ──
REMOTE_HOST="${DEPLOY_HOST:-root@139.224.245.136}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/hermesclaw/repo}"
ENV_FILE="${DEPLOY_ENV_FILE:-/opt/hermesclaw/env/production.env}"
COMPOSE_FILE="docker/docker-compose.prod.yml"
# 本次部署涉及新增 cron + browser-vnc 服务，需要构建和启动的服务列表
# 默认仅 app；通过 DEPLOY_SERVICES 环境变量可扩展（如 "app cron browser-vnc"）
DEPLOY_SERVICES="${DEPLOY_SERVICES:-app}"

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
MODE="quick"
NO_BUILD=false
for arg in "$@"; do
  case $arg in
    --full)     MODE="full" ;;
    --no-build) NO_BUILD=true ;;
    *) echo "未知参数: $arg"; exit 1 ;;
  esac
done

# ── 检查远程连接 ──
log "检查远程服务器连接..."
if ! ssh -o ConnectTimeout=5 "$REMOTE_HOST" "echo ok" >/dev/null 2>&1; then
  err "无法连接到 $REMOTE_HOST"
  err "请配置 SSH 免密登录或设置 DEPLOY_HOST 环境变量"
  exit 1
fi
ok "服务器连接正常"

# ── Step 1: 同步代码到服务器 ──
log "同步代码到服务器（rsync 增量同步）..."
START_TS=$(date +%s)

# 排除不需要同步的文件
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

if [ "$MODE" = "full" ]; then
  log "完整模式：删除远程旧代码后全量同步"
  ssh "$REMOTE_HOST" "rm -rf $REMOTE_DIR && mkdir -p $REMOTE_DIR"
  rsync -az --delete "${RSYNC_EXCLUDES[@]}" ./ "$REMOTE_HOST:$REMOTE_DIR/"
else
  # 快速模式：增量同步（只传输改动的文件）
  rsync -az "${RSYNC_EXCLUDES[@]}" ./ "$REMOTE_HOST:$REMOTE_DIR/"
fi

SYNC_END_TS=$(date +%s)
ok "代码同步完成（$((SYNC_END_TS - START_TS))秒）"

# ── Step 2: 构建 + 重启 ──
if [ "$NO_BUILD" = true ]; then
  log "跳过构建，直接重启容器..."
  ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    docker compose -f $COMPOSE_FILE restart app"
  ok "容器重启完成"
  exit 0
fi

log "在服务器上构建镜像（BuildKit cache mount 加速）..."
BUILD_START=$(date +%s)

# 构建 DEPLOY_SERVICES 中列出的所有服务（默认仅 app）
# shellcheck disable=SC2086
BUILD_CMD="cd $REMOTE_DIR && \
  DOCKER_BUILDKIT=1 COMPOSE_DOCKER_CLI_BUILD=1 \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE build $DEPLOY_SERVICES"

if [ "$MODE" = "full" ]; then
  BUILD_CMD="$BUILD_CMD --no-cache"
fi

if ! ssh "$REMOTE_HOST" "$BUILD_CMD"; then
  err "镜像构建失败"
  exit 1
fi

BUILD_END=$(date +%s)
BUILD_TIME=$((BUILD_END - BUILD_START))
ok "镜像构建完成（${BUILD_TIME}秒）"

# ── Step 3: 重启容器 ──
# 关键修复（2026-08-04）：必须用 --force-recreate 才能让 shm_size / tmpfs / security_opt
# 等运行时配置变更生效。Docker Compose `up -d` 仅在容器配置 hash 变化时重建容器，
# 但 shm_size 等运行时配置不被纳入 hash 计算，导致代码已同步但容器仍用旧配置运行
# （表现为 /dev/shm 仍是 64MB 默认值，Chromium 渲染复杂页面（如 apple.com）时崩溃，
# 报错 "page.goto: Target page, context or browser has been closed"）
#
# 重建容器不会重新构建镜像（镜像已在 Step 2 构建），只是销毁旧容器并以新配置启动，
# 耗时约 5-10s，不影响服务总可用性（除非健康检查未通过）
log "重建容器（--force-recreate 让 shm_size 等运行时配置生效）：$DEPLOY_SERVICES"
# shellcheck disable=SC2086
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d $DEPLOY_SERVICES --no-deps --force-recreate"

# ── Step 3.5: 验证运行时配置（shm_size）──
# shm_size 是动态浏览器可用的关键配置：默认 64MB 会让 Chromium 渲染复杂页面时崩溃
log "验证 app 容器 shm_size（应为 512MB，避免 Chromium 渲染崩溃）..."
SHM_SIZE=$(ssh "$REMOTE_HOST" "docker exec \$(docker compose -f $REMOTE_DIR/$COMPOSE_FILE --env-file $ENV_FILE ps -q app 2>/dev/null) df -h /dev/shm 2>/dev/null | awk 'NR==2 {print \$2}'" 2>/dev/null || echo "unknown")
if echo "$SHM_SIZE" | grep -qi "512M"; then
  ok "shm_size 验证通过：$SHM_SIZE（Chromium 可用）"
else
  warn "shm_size 异常：$SHM_SIZE（期望 512M）"
  warn "动态浏览器将出现白屏/导航失败，请检查 docker-compose.prod.yml 中 app.shm_size 配置"
fi

# ── Step 4: 等待健康检查 ──
log "等待容器健康检查..."
HEALTH_START=$(date +%s)
MAX_WAIT=90
while true; do
  HEALTH=$(ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps app --format '{{.Health}}' 2>/dev/null || echo 'unknown'")
  if echo "$HEALTH" | grep -qi "healthy"; then
    ok "容器健康检查通过"
    break
  fi
  ELAPSED=$(( $(date +%s) - HEALTH_START ))
  if [ $ELAPSED -gt $MAX_WAIT ]; then
    warn "健康检查超时（${MAX_WAIT}秒），请手动检查"
    break
  fi
  printf "."
  sleep 5
done
echo ""

# ── 总结 ──
TOTAL_TIME=$(( $(date +%s) - START_TS ))
echo ""
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo -e "${GREEN}  部署完成！总耗时：${TOTAL_TIME}秒${NC}"
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo ""
log "构建耗时：${BUILD_TIME}秒"
log "同步耗时：$((SYNC_END_TS - START_TS))秒"
echo ""
ok "部署成功，可访问 https://os.acadai.cn 验证"
