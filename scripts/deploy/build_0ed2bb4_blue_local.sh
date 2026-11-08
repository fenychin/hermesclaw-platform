#!/usr/bin/env bash
# Local build fallback: 0ed2bb4 -> candidate blue（§13.12.4 配方，2026-11-08）
#
# 前提：GitHub Actions 不可用（run 4 秒失败且无步骤）、GHCR 无镜像、本机无 Docker/无可复用构建机。
# 按 §13.12.1 第 3 顺位在服务器本地构建；活跃色 green(0d91df4) 全程不停。
#
# 安全设计（复用 0d91df4 成功配方）：
#   1. 磁盘 ≥10G（已清退 d548408/3ad4b65/a65cf0d 旧镜像 + 旧 worktree，当前约 20G）；
#   2. 停 sidecar + 闲置候选色 blue，要求 MemAvailable ≥4.0G；
#   3. swappiness 保持 0；
#   4. 看门狗 128MB，物理可用跌破才 kill；
#   5. trap：成功/失败/中断都恢复 sidecar；失败时恢复 blue 回滚安全网。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=0ed2bb4
FULL_SHA=0ed2bb4c4c43b434c667ba360cccf9b7b10cd7c3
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
  echo '=== restore: sidecars + swappiness + watchdog ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  if [ -n "${WATCHDOG_PID:-}" ]; then kill "$WATCHDOG_PID" 2>/dev/null || true; fi
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  # 构建失败时恢复 blue（回滚安全网）；成功时留给 deploy 脚本重建为新候选
  if [ "$BUILD_OK" != "1" ]; then
    docker start hermesclaw-app-blue 2>&1 || true
  fi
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

echo '=== 2. stop sidecars + idle candidate blue（活跃 green 不动）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do docker stop -t 5 "$c" 2>&1 || true; done
docker stop -t 5 hermesclaw-app-blue 2>&1 || true
sleep 3
avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
swapfree=$(awk '/SwapFree/{print $2}' /proc/meminfo)
echo "MemAvailable=$((avail/1024))MB SwapFree=$((swapfree/1024))MB"
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G'; exit 1; }
echo "(swap free=$((swapfree/1024))MB，不参与闸门)"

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

echo '=== 5. build（冷构建：BuildKit 缓存 0B，沿用 0d91df4 实证参数）==='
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
