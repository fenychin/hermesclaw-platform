#!/usr/bin/env bash
# =============================================================================
# Build: a2ecb99 -> candidate blue（§13.12.4 配方，2026-11-12 WhatsApp 出站链路修复轮）
#
# 拓扑：green(a44bfd1, 3001, 持网关) = 活跃色；blue(13c3bf2, 3002) = 回滚/候选色。
# 本脚本：①构建主镜像 ghcr.io/fenychin/hermesclaw-app:a2ecb99；
#        ②预清理（旧 worktree / 退役镜像 / img 残留；禁止 prune BuildKit 缓存）。
# 不改切流点、不动活跃 green。本轮 research-service 无变更，不重建侧车镜像。
# =============================================================================
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=a2ecb99
FULL_SHA=a2ecb9921cc6fae9c796cab7b800f11fe3368951
BRANCH=v3.00.27.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA
BUILD_LOG=/opt/hermesclaw/build-$SHA.log

trap '' HUP
exec >> "$BUILD_LOG" 2>&1
echo "===== BUILD RUN START $(date -Is) pid=$$ ====="

echo '=== 0. topology + disk + baseline ==='
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "green"'*|*'"active":"green"'*) ;;
  *) echo "ABORT: 本脚本假设活跃色=green；读到 active-color=$active"; exit 1 ;;
esac
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "true" ] || { echo "ABORT: 活跃 green 网关门禁=$green_gw（应为 true）"; exit 1; }
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "false" ] || { echo "ABORT: 候选 blue 网关门禁=$blue_gw（应为 false）"; exit 1; }
green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$green_sha" = "a44bfd1" ] || { echo "ABORT: 活跃 green SHA=$green_sha（期望 a44bfd1）"; exit 1; }
echo "topology OK: active=green($green_sha) gateway=true; blue gateway=false"

avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G (before cleanup)"
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10）'; exit 1
fi

echo '=== 0.5 预清理（磁盘 <10G 时必须；≥10G 时只清无争议项）==='
# 旧 worktree（历史构建残留；7c244bda 内容已包含于 a2ecb99）
for wt in /opt/hermesclaw/repo-*; do
  [ -d "$wt" ] || continue
  case "$wt" in *"$SHA") continue ;; esac
  echo "removing stale worktree: $wt"
  (cd /opt/hermesclaw/repo && git worktree remove --force "$wt" 2>/dev/null) || rm -rf "$wt"
done
git -C /opt/hermesclaw/repo worktree prune 2>/dev/null || true
# GHCR 逐层下载残留（§13.12.3 磁盘闸门）
rm -rf /opt/hermesclaw/img-* 2>/dev/null || true
# 30 天前的构建/候选/提升日志
find /opt/hermesclaw -maxdepth 1 -name '*.log' -mtime +30 -delete 2>/dev/null || true
echo "disk after cleanup: $(df -h / | tail -1)"
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576))
if [ "$avail_gb" -lt 10 ]; then
  echo "WARN: 磁盘 <10G，按 §13.3 清理退役镜像（保留活跃/候选/回滚 SHA 与在用镜像）"
  docker images --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -E '^(hermesclaw-app|ghcr.io/fenychin/hermesclaw-app)' | while read -r ref id; do
    tag="${ref#*:}"
    case "$tag" in a44bfd1|a2ecb99|$SHA) continue ;; esac
    if ! docker ps -a --format '{{.Image}}' | grep -q "$id"; then
      echo "  rmi $ref"; docker rmi "$ref" >/dev/null 2>&1 || true
    fi
  done
  docker image prune -f >/dev/null 2>&1 || true
  echo "disk after rmi: $(df -h / | tail -1)"
  avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576))
  [ "$avail_gb" -ge 10 ] || { echo 'ABORT: 清理后仍 <10G，禁止构建（§13.3/§13.10）'; exit 1; }
fi
# 注意：不 prune BuildKit 缓存（§13.12.4：热缓存是增量构建的前提）

# 单构建互斥 + 磁盘预清理 + cgroup 隔离 + 服务保护看门狗
source /tmp/build-safeguards.sh "$SHA"

restore_all() {
  echo '=== restore: sidecars + blue(standby, gateway=false) ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  for c in $(docker ps -a --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker start "$c" >/dev/null 2>&1 || true; done
  if ! docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-blue; then
    bimg=$(docker inspect --format '{{.Config.Image}}' hermesclaw-app-blue 2>/dev/null || echo '')
    [ -n "$bimg" ] && docker start hermesclaw-app-blue 2>/dev/null || true
  fi
  echo "gateway procs(green): $(docker exec hermesclaw-app-green sh -c 'ps -eo comm | grep -c openclaw' 2>/dev/null || echo 0)"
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

echo '=== 2. stop sidecars + idle blue（活跃 green Web 与网关不动）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker stop -t 5 hermesclaw-app-blue 2>&1 || true
sync && echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true
sleep 3
avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
echo "MemAvailable=$((avail/1024))MB"
for i in $(seq 1 48); do
  avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
  if [ "$avail" -ge 4194304 ]; then break; fi
  echo "waiting memory settle... avail=$((avail/1024))MB"
  sleep 5
done
echo "MemAvailable=$((avail/1024))MB (gate)"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G（§13.12.4；禁止下调闸门）'; exit 1; }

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

echo '=== 5. build 主镜像（复用 BuildKit 缓存，禁止 prune）==='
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
  --build-arg NODE_HEAP=3072 \
  -t ghcr.io/fenychin/hermesclaw-app:$SHA \
  -t hermesclaw-app:$SHA \
  -f docker/Dockerfile .

echo '=== 6. 主镜像 smoke（§13.12.5）==='
node_ver=$(docker run --rm --entrypoint node ghcr.io/fenychin/hermesclaw-app:$SHA -v 2>/dev/null || true)
echo "node -v => $node_ver"
case "$node_ver" in v24.22.*) ;; *) echo "ABORT: image node 不是 v24.22.x（$node_ver）"; exit 1 ;; esac
V=$(docker run --rm --entrypoint openclaw ghcr.io/fenychin/hermesclaw-app:$SHA --version)
echo "openclaw --version => $V"
echo "$V" | grep -q '0\.0\.0' && { echo 'ABORT: openclaw 版本退化为 0.0.0'; exit 1; } || true
MS=$(docker run --rm --entrypoint openclaw ghcr.io/fenychin/hermesclaw-app:$SHA message send --help 2>/dev/null | grep -c -- '--message' || true)
echo "message send --message flag => $MS"
[ "${MS:-0}" -ge 1 ] || { echo 'ABORT: 镜像内 openclaw 缺少 message send（出站修复的依赖前提）'; exit 1; }

echo '=== image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
free -m | head -2 | tail -1
echo "=== BUILD $SHA DONE ==="
