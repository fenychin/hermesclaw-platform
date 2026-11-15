#!/usr/bin/env bash
# =============================================================================
# Build: 8f04efb（拓扑 2026-11-15：active=blue(bdcf5ba,3002,持网关)；
#        候选/回滚色=green(baa48a7,3001)）
# §13.12.4 配方；构建窗口：停 sidecar + 候选 green + 临时停活跃 blue 网关
# （管理员 2026-11-15 会话授权：IM 约 10-15 分钟不可用，构建后自动恢复）。
# 本轮改动：能力唯一键按 workspace 隔离（迁移）+ Slack Signing Secret 可选。
# =============================================================================
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=8f04efb
FULL_SHA=8f04efb0058c049432464d85588bb86955bdae33
BRANCH=v3.00.27.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA
BUILD_LOG=/opt/hermesclaw/build-$SHA.log

trap '' HUP
exec >> "$BUILD_LOG" 2>&1
echo "===== BUILD RUN START $(date -Is) pid=$$ ====="

echo '=== 0. topology + disk + baseline ==='
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "blue"'*|*'"active":"blue"'*) ;;
  *) echo "ABORT: 本脚本假设活跃色=blue；读到 active-color=$active"; exit 1 ;;
esac
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
case "$blue_gw" in
  true) ;;
  false) echo "NOTE: 活跃 blue 网关已按构建窗口临时停止" ;;
  *) echo "ABORT: 活跃 blue 网关门禁=$blue_gw（应为 true/false）"; exit 1 ;;
esac
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
case "$green_gw" in
  false|unset) ;;
  *) echo "ABORT: 候选 green 网关门禁=$green_gw（应为 false 或不存在）"; exit 1 ;;
esac
blue_sha=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$blue_sha" = "bdcf5ba" ] || { echo "ABORT: 活跃 blue SHA=$blue_sha（期望 bdcf5ba）"; exit 1; }
if docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-green; then
  green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
  [ "$green_sha" = "baa48a7" ] || { echo "ABORT: 候选 green SHA=$green_sha（期望 baa48a7）"; exit 1; }
  echo "topology OK: active=blue(bdcf5ba) gateway=$blue_gw; green=baa48a7 gateway=false"
else
  echo "topology OK: active=blue(bdcf5ba) gateway=$blue_gw; green=absent（待部署候选）"
fi

avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 10 ] || { echo 'ABORT: disk <10G（§13.5）'; exit 1; }
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10）'; exit 1
fi

echo '=== 0.5 预清理（旧 worktree / img 残留 / 旧日志；禁 prune BuildKit 缓存）==='
for wt in /opt/hermesclaw/repo-*; do
  [ -d "$wt" ] || continue
  case "$wt" in *"$SHA") continue ;; esac
  echo "removing stale worktree: $wt"
  (cd /opt/hermesclaw/repo && git worktree remove --force "$wt" 2>/dev/null) || rm -rf "$wt"
done
git -C /opt/hermesclaw/repo worktree prune 2>/dev/null || true
rm -rf /opt/hermesclaw/img-* 2>/dev/null || true
find /opt/hermesclaw -maxdepth 1 -name '*.log' -mtime +30 -delete 2>/dev/null || true
echo "disk after cleanup: $(df -h / | tail -1)"

source /tmp/build-safeguards.sh "$SHA"

gw_cnt_blue() { docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0; }
restore_all() {
  echo '=== restore: sidecars + 活跃 blue 网关（候选 green 待部署）==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  for c in $(docker ps -a --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker start "$c" >/dev/null 2>&1 || true; done
  if ! docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-blue; then
    docker start hermesclaw-app-blue 2>/dev/null || true
  fi
  if [ "$(gw_cnt_blue)" = "0" ]; then
    echo 'restart blue gateway (post-build)'
    docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
    sleep 5
  fi
  echo "gateway procs(blue): $(gw_cnt_blue)"
  docker ps --format '{{.Names}} {{.Status}}' | grep -E "cron|research|vision|browser|app-" | head -10 || true
  free -m | head -2 | tail -1
}
trap restore_all EXIT

echo '=== 1. fetch + worktree ==='
cd /opt/hermesclaw/repo
git fetch origin "refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" 2>&1 | tail -2
git cat-file -e "$FULL_SHA^{commit}" || { echo "commit $FULL_SHA not found"; exit 1; }
[ -d "$WT_DIR" ] && git worktree remove --force "$WT_DIR" || true
git worktree add --detach "$WT_DIR" "$FULL_SHA"
cd "$WT_DIR"; git log --oneline -1

echo '=== 2. stop sidecars + 候选 green + 活跃 blue 网关（Web 不受影响）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker rm -f hermesclaw-app-green 2>&1 || true
docker exec hermesclaw-app-blue sh -c 'pkill -9 -f openclaw-gateway 2>/dev/null' || true
for i in $(seq 1 20); do
  n=$(gw_cnt_blue)
  [ "$n" = "0" ] && break
  sleep 1
done
echo "blue gateway procs after stop: $(gw_cnt_blue)"
sync && echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true
sleep 3
for i in $(seq 1 48); do
  avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
  if [ "$avail" -ge 4194304 ]; then break; fi
  echo "waiting memory settle... avail=$((avail/1024))MB"
  sleep 5
done
echo "MemAvailable=$((avail/1024))MB (gate)"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G（§13.12.4）'; exit 1; }

echo '=== 3. swappiness=0 ==='
sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true

echo '=== 4. 内存看门狗（128MB 阈值，60 分钟自停）==='
(
  exec 9>&-
  end=$((SECONDS + 3600))
  while [ "$SECONDS" -lt "$end" ]; do
    a=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
    if [ "$a" -lt 131072 ]; then
      echo "$(date -Is) WATCHDOG_TRIP avail=${a}KB" >> "/opt/hermesclaw/build-watchdog-$SHA.log"
      pkill -9 -f "next build" 2>/dev/null || true
      pkill -9 -f "docker build" 2>/dev/null || true
      break
    fi
    sleep 3
  done
) &

echo '=== 5. build 主镜像（保留 BuildKit cache）==='
get() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
VNC_PASSWORD="$(get VNC_PASSWORD)"
TURNSTILE_KEY="$(get NEXT_PUBLIC_TURNSTILE_SITE_KEY)"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker build --progress=plain ${BUILD_SAFEGUARD_CGROUP_ARGS:-} \
  --build-arg GIT_SHA="$SHA" \
  --build-arg BUILD_TIME="$BUILD_TIME" \
  --build-arg NEXT_PUBLIC_APP_URL="https://os.acadai.cn" \
  --build-arg NEXT_PUBLIC_GIT_SHA="$SHA" \
  --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY="$TURNSTILE_KEY" \
  --build-arg VNC_PASSWORD="$VNC_PASSWORD" \
  --build-arg BUILD_EDITION=enterprise \
  --build-arg NODE_HEAP=2048 \
  -t ghcr.io/fenychin/hermesclaw-app:$SHA \
  -t hermesclaw-app:$SHA \
  -f docker/Dockerfile .

echo '=== 6. 主镜像 smoke（§13.12.5 + 本轮修复证据）==='
node_ver=$(docker run --rm --entrypoint node ghcr.io/fenychin/hermesclaw-app:$SHA -v 2>/dev/null || true)
echo "node -v => $node_ver"
case "$node_ver" in v24.22.*) ;; *) echo "ABORT: image node 不是 v24.22.x（$node_ver）"; exit 1 ;; esac
V=$(docker run --rm --entrypoint openclaw ghcr.io/fenychin/hermesclaw-app:$SHA --version)
echo "openclaw --version => $V"
echo "$V" | grep -q '0\.0\.0' && { echo 'ABORT: openclaw 版本退化为 0.0.0'; exit 1; } || true
docker run --rm --entrypoint sh ghcr.io/fenychin/hermesclaw-app:$SHA -c \
  "test -d /app/prisma/migrations/20261115120000_capability_version_workspace_unique" \
  || { echo 'ABORT: 镜像缺少能力唯一键迁移目录'; exit 1; }
if docker run --rm --entrypoint sh ghcr.io/fenychin/hermesclaw-app:$SHA -c \
  "grep -rl 'workspaceId_capabilityId_version' /app/apps/web/.next/server 2>/dev/null | head -1 | grep -q ."; then
  echo '  OK 本轮能力工作空间隔离标记在镜像内'
else
  echo 'ABORT: 镜像缺少 workspaceId_capabilityId_version（能力隔离代码未进镜像）'; exit 1
fi

echo '=== image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
echo "=== BUILD $SHA DONE ==="
