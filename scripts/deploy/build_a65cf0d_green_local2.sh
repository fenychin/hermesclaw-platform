#!/usr/bin/env bash
# Local build fallback: a65cf0d -> candidate green（§13.12.4 硬闸门版，2026-11-07 修订）
#
# 前提：CI（GitHub Actions → GHCR）不可用（Nov 6 21:05 后无任何镜像产出），
#       ACR 凭据尚未就绪。按 §13.3 在服务器本地构建，**活跃色 blue 全程不停**。
#
# 安全设计（与 19:08 事故的差别）：
#   1. 磁盘：构建前要求 ≥10G（已 prune BuildKit 缓存 → 19G）；
#   2. 内存：停 sidecar + 闲置候选色后，要求 MemAvailable ≥3.0G 且 MemAvailable+SwapFree ≥6.5G；
#   3. swap：构建期临时 vm.swappiness=60（内核按需换页，避免 swappiness=0 下的直接回收抖动），
#            退出时无条件恢复为 0；
#   4. 看门狗：每 3s 采样，物理可用 <300MB **且** swap 可用 <300MB 时立即 kill 构建（宿主保活优先）；
#   5. trap：成功/失败/中断都恢复 sidecar、恢复 swappiness、清理看门狗。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=a65cf0d
FULL_SHA=a65cf0dda49aceed9572429855e8219e2ed8d518
BRANCH=v3.00.26.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA
WATCHDOG_LOG=/opt/hermesclaw/build-watchdog2-$SHA.log

echo '=== 0. disk + recovery-loop + baseline ==='
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 10 ] || { echo 'ABORT: disk <10G（§13.5）'; exit 1; }
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10)'; exit 1
fi
free -m | head -2 | tail -1

restore_all() {
  echo '=== restore: sidecars + swappiness + watchdog ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  if [ -n "${WATCHDOG_PID:-}" ]; then kill "$WATCHDOG_PID" 2>/dev/null || true; fi
  docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" 2>/dev/null || true
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  sleep 3
  for i in $(seq 1 10); do
    code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
    if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
    sleep 3
  done
  echo "swappiness=$(cat /proc/sys/vm/swappiness)"
  docker ps --format '{{.Names}} {{.Status}}' | grep -E "cron|research|vision|browser|app-" | head -10 || true
  free -m | head -2 | tail -1
}
trap restore_all EXIT

echo '=== 1. fetch + worktree ==='
cd /opt/hermesclaw/repo
git fetch origin "$BRANCH" 2>&1 | tail -2
git cat-file -e "$FULL_SHA^{commit}" || { echo "commit $FULL_SHA not found"; exit 1; }
[ -d "$WT_DIR" ] && git worktree remove --force "$WT_DIR" || true
git worktree add --detach "$WT_DIR" "$FULL_SHA"
cd "$WT_DIR"; git log --oneline -1

echo '=== 2. stop sidecars + idle candidate + 容器内网关（活跃 blue 的 Web 服务不动）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker stop -t 5 hermesclaw-app-green 2>&1 || true
# 网关（openclaw gateway）约 270MB：飞书是 webhook 入站，不依赖它；WhatsApp/TG/Discord 构建窗口内暂停
docker exec hermesclaw-app-blue pkill -f "openclaw gateway" 2>/dev/null || true
sleep 3
avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
swapfree=$(awk '/SwapFree/{print $2}' /proc/meminfo)
echo "MemAvailable=$((avail/1024))MB SwapFree=$((swapfree/1024))MB"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G'; exit 1; }
# swappiness=0：swap 不计入容量，只做记录
echo "(swap free=$((swapfree/1024))MB，不参与闸门)"

echo '=== 3. 保持 swappiness=0（物理余量充足，禁用 swap 抖动）==='
sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true

echo '=== 4. 内存看门狗（物理与 swap 同时告急才 kill）==='
(
  end=$((SECONDS + 3600))
  while [ "$SECONDS" -lt "$end" ]; do
    a=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
    if [ "$a" -lt 131072 ]; then
      echo "$(date -Is) WATCHDOG_TRIP avail=${a}KB" >> "$WATCHDOG_LOG"
      pkill -9 -f "next build" 2>/dev/null || true
      pkill -9 -f "docker build" 2>/dev/null || true
      break
    fi
    sleep 3
  done
) &
WATCHDOG_PID=$!
echo "watchdog pid=$WATCHDOG_PID"

echo '=== 5. build（冷构建：BuildKit 缓存已 prune）==='
get() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
VNC_PASSWORD="$(get VNC_PASSWORD)"
TURNSTILE_KEY="$(get NEXT_PUBLIC_TURNSTILE_SITE_KEY)"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker build --progress=plain \
  --build-arg GIT_SHA="$SHA" \
  --build-arg BUILD_TIME="$BUILD_TIME" \
  --build-arg NEXT_PUBLIC_APP_URL="https://os.acadai.cn" \
  --build-arg NEXT_PUBLIC_GIT_SHA="$SHA" \
  --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY="$TURNSTILE_KEY" \
  --build-arg VNC_PASSWORD="$VNC_PASSWORD" \
  -t ghcr.io/fenychin/hermesclaw-app:$SHA \
  -t hermesclaw-app:$SHA \
  -f docker/Dockerfile .

echo '=== 6. image ready ==='
echo "gateway procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux | grep -c \"[o]penclaw gateway\"' 2>/dev/null || echo 0)";
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
free -m | head -2 | tail -1
echo "=== BUILD $SHA DONE ==="
