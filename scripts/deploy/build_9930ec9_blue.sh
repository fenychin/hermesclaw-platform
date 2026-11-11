#!/usr/bin/env bash
# Build: 9930ec9 -> candidate blue（§13.12.4 配方，2026-11-11 UI token 修复轮）
# 活跃色 green(4b48364, 3001, 持网关) 全程不动；仅停 sidecar + 闲置候选 blue 释放内存。
# 窗口公告（§13.9.5）：2026-11-11 11:3x 已向管理员公告 —— 动态浏览器三 sidecar 停机约 15 分钟。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=9930ec9
FULL_SHA=9930ec95cec6e13f5341e717c69f7605a7b0fbdc
BRANCH=v3.00.26.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA
WATCHDOG_LOG=/opt/hermesclaw/build-watchdog-$SHA.log
BUILD_LOG=/opt/hermesclaw/build-$SHA.log
BUILD_OK=0

# SSH 断连时 docker build 写 stdout 触发 EPIPE 会杀死构建（2026-11-10 根因）；
# 全部输出落盘 + 忽略 SIGHUP，进度用 tail 日志观测（§13.9 可观测性）。
trap '' HUP
exec >> "$BUILD_LOG" 2>&1
echo "===== BUILD RUN START $(date -Is) pid=$$ ====="

echo '=== 0. disk + recovery-loop + baseline ==='
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 10 ] || { echo 'ABORT: disk <10G（§13.5）'; exit 1; }
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10）'; exit 1
fi
free -m | head -2 | tail -1

restore_all() {
  echo '=== restore: sidecars + gateway(green) + watchdog ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  if [ -n "${WATCHDOG_PID:-}" ]; then kill "$WATCHDOG_PID" 2>/dev/null || true; fi
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  # 活跃色 green 持有网关；窗口前若未运行/被终止，此处恢复（反复执行幂等）
  if [ "$(docker exec hermesclaw-app-green sh -c "ps -eo comm | grep -c openclaw" 2>/dev/null || echo 0)" = "0" ]; then
    docker exec -d hermesclaw-app-green sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" 2>/dev/null || true
  fi
  sleep 3
  for i in $(seq 1 10); do
    code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
    if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
    sleep 3
  done
  echo "gateway procs(green): $(docker exec hermesclaw-app-green sh -c "ps -eo comm | grep -c openclaw" 2>/dev/null || echo 0)"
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

echo '=== 2. stop sidecars + idle candidate blue（活跃 green Web 与网关不动）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker stop -t 5 hermesclaw-app-blue 2>&1 || true
sleep 3
avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
swapfree=$(awk '/SwapFree/{print $2}' /proc/meminfo)
echo "MemAvailable=$((avail/1024))MB SwapFree=$((swapfree/1024))MB"
for i in $(seq 1 18); do
  avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
  [ "$avail" -ge 4194304 ] && break
  echo "waiting memory settle... avail=$((avail/1024))MB"
  sleep 5
done
echo "MemAvailable=$((avail/1024))MB (gate)"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G'; exit 1; }

echo '=== 3. swappiness=0 ==='
sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true

echo '=== 4. 内存看门狗（128MB 阈值，60 分钟自停）==='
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

echo '=== 5. build（复用 BuildKit 缓存，禁止 prune）==='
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

echo '=== 6. image smoke（§13.12.5：openclaw 不得为 0.0.0）==='
V=$(docker run --rm --entrypoint openclaw ghcr.io/fenychin/hermesclaw-app:$SHA --version)
echo "openclaw --version => $V"
echo "$V" | grep -q '0\.0\.0' && { echo 'ABORT: openclaw 版本退化为 0.0.0'; exit 1; } || true

BUILD_OK=1
echo '=== image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
free -m | head -2 | tail -1
echo "=== BUILD $SHA DONE ==="
