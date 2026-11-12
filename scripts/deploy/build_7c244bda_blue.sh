#!/usr/bin/env bash
# =============================================================================
# Build: 7c244bda -> candidate blue（§13.12.4 配方，2026-11-12 蜂群治理/深研防护轮）
#
# 当前拓扑：green(a44bfd1, 3001, 持网关) = 活跃色；blue(13c3bf2, 3002) = 回滚/候选色。
# 本脚本做两件事：①构建主镜像 ghcr.io/fenychin/hermesclaw-app:7c244bda；
# ②构建 research-service 侧车镜像（本轮 main.py 机密防护，ADR-041 L1）。
# 不改任何切流点、不动活跃 green。候选部署/健康验证由 deploy_7c244bda_blue.sh 完成；
# promote 必须另获管理员对 7c244bda 的逐次批准（AGENTS.md §13.7.2）。
# =============================================================================
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=7c244bda
FULL_SHA=7c244bdaff69449ec388c66119c0257fe3a3905b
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
echo "topology OK: active=green gateway=true; blue gateway=false"

avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 10 ] || { echo 'ABORT: disk <10G（§13.5）'; exit 1; }
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留（§13.10）'; exit 1
fi

# 单构建互斥 + 磁盘预清理 + cgroup 隔离 + 服务保护看门狗
source /tmp/build-safeguards.sh "$SHA"

restore_all() {
  echo '=== restore: sidecars + blue(standby, gateway=false) ==='
  sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true
  docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
    docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
  # blue 为候选/回滚色：恢复 Web，但网关必须保持关闭（单写者 = green）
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
# 2026-11-12 本轮实测：停侧车后 4030MB 距 4.0G 闸门差 66MB——stop 后补一次 drop_caches
# （内核 slab/dentry 回收，无服务影响），并把 settle 窗口从 90s 延长到 4 分钟（等待回收，不下调闸门）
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
[ "$avail" -ge 4194304 ] || { echo 'ABORT: MemAvailable <4.0G'; exit 1; }

echo '=== 3. swappiness=0 ==='
sysctl -w vm.swappiness=0 >/dev/null 2>&1 || true

echo '=== 4. 内存看门狗（128MB 阈值，60 分钟自停）==='
(
  exec 9>&-  # 不把构建锁继承给 60 分钟看门狗子 shell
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

echo '=== 7. build research-service 侧车镜像（本轮 main.py 机密防护，ADR-041 L1）==='
# 主构建已结束，pip/gcc 层有缓存，增量构建内存/耗时远低于主构建；看门狗仍在位
# 镜像名 docker-research-service（compose -p docker 默认命名，与运行中容器一致）
# IMAGE_TAG*：prod.yml 的 app 服务 image 引用必需变量，必须用 shell 前缀传（22:16 实测：
# 放 compose 子命令前会被解析为 unknown command；deploy/promote 四件套均为 shell 前缀写法）
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml \
  --env-file "$ENV_FILE" \
  build research-service 2>&1 | tail -5
RS_GUARD=$(docker run --rm --entrypoint sh docker-research-service -c 'grep -c CONFIDENTIAL_GUARD_SYSTEM_PROMPT /app/main.py' 2>/dev/null || echo 0)
echo "research-service image guard marker count => ${RS_GUARD:-0}"
[ "${RS_GUARD:-0}" -ge 1 ] || { echo 'ABORT: research-service 新镜像缺少机密防护标记（ADR-041 L1 未生效）'; exit 1; }

echo '=== image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -3
df -h / | tail -1
free -m | head -2 | tail -1
echo "=== BUILD $SHA DONE ==="
