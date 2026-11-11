#!/usr/bin/env bash
# Local build: c4c4586 -> candidate green（§13.12.4 配方 v3，2026-11-10 插件市场并入轮）
#
# v1 内存闸门中止（4024MB < 4096MB）；v2 因 pkill -f 自匹配未真正杀掉网关（3882MB）。
# v3 修正：
#   1. 网关用 `pkill -x openclaw`（进程 comm 为 openclaw，cmdline 不含 "gateway"，
#      -f 模式会匹配 docker exec 自身 shell 而自杀）；
#   2. 停止后轮询等待 MemAvailable ≥4.0G（最多 90s，容器停止后页缓存回收有延迟）。
#
# 当前拓扑：活跃色 blue(3401513, 3002)，无 green 容器（唯一候选色 green）。
# 本轮新版本只能部署在唯一候选色 green；活跃 blue 全程不停（§13.7.1）。
#
# 安全设计（复用 ee0e2c3 成功配方）：
#   1. 磁盘 ≥10G；2. 停 sidecar + 闲置候选 green + 容器内网关，MemAvailable ≥4.0G；
#   3. swappiness=0；4. 看门狗 128MB；5. trap 恢复 sidecar/网关；失败时恢复 green。
# 窗口公告（§13.9.5）：构建期间动态浏览器三 sidecar 停机，已向管理员公告约 15-20 分钟。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=c4c4586
FULL_SHA=c4c4586c07ba1e4ee0ab85364084a9caa9f15142
BRANCH=v3.00.26.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA
WATCHDOG_LOG=/opt/hermesclaw/build-watchdog2-$SHA.log
BUILD_OK=0

echo '=== 0. disk + recovery-loop + baseline ==='
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 10 ] || { echo 'ABORT: disk <10G（§13.5）'; exit 1; }
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10)'; exit 1
fi
free -m | head -2 | tail -1

restore_all() {
  echo '=== restore: sidecars + gateway + swappiness + watchdog ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  if [ -n "${WATCHDOG_PID:-}" ]; then kill "$WATCHDOG_PID" 2>/dev/null || true; fi
  # 恢复活跃色容器内网关（窗口内被 kill；失败/中断也必须恢复）
  docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" 2>/dev/null || true
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  if [ "$BUILD_OK" != "1" ]; then
    docker start hermesclaw-app-green 2>&1 || true
  fi
  sleep 3
  for i in $(seq 1 10); do
    code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
    if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
    sleep 3
  done
  echo "gateway procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux | grep -c \"[o]penclaw gateway\"' 2>/dev/null || echo 0)"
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

echo '=== 2. stop sidecars + idle candidate green + 容器内网关（活跃 blue 的 Web 服务不动）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker stop -t 5 hermesclaw-app-green 2>&1 || true
# 网关（openclaw gateway）约 300MB：飞书是 webhook 入站，不依赖它；WhatsApp/TG/Discord 构建窗口内暂停
# 注意：进程 comm=openclaw、cmdline 不含 "gateway"，必须用 -x 精确匹配（-f 会匹配 exec 自身 shell）
docker exec hermesclaw-app-blue pkill -x openclaw 2>/dev/null || true
docker exec hermesclaw-app-blue sh -c 'pgrep -x openclaw | xargs -r kill -9' 2>/dev/null || true
sleep 3
avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
swapfree=$(awk '/SwapFree/{print $2}' /proc/meminfo)
echo "MemAvailable=$((avail/1024))MB SwapFree=$((swapfree/1024))MB"
# 容器停止后页缓存回收有延迟：轮询最多 90s 等待 MemAvailable ≥4.0G
for i in $(seq 1 18); do
  avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
  [ "$avail" -ge 4194304 ] && break
  echo "waiting memory settle... ${i}0s avail=$((avail/1024))MB"
  sleep 5
done
echo "MemAvailable=$((avail/1024))MB (gate)"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G'; exit 1; }

echo '=== 3. 保持 swappiness=0 ==='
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

BUILD_OK=1
echo '=== 6. image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
free -m | head -2 | tail -1
echo "=== BUILD $SHA DONE ==="
