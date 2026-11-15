#!/usr/bin/env bash
# Candidate deploy: blue = a2ecb99（active green = a44bfd1 全程不动）
# 2026-11-12 WhatsApp 出站链路修复轮。promote 需管理员对该 SHA 逐次批准（§13.7.2）。
set -euo pipefail

SHA=a2ecb99
OLD_SHA=a44bfd1
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检（active=green / blue gateway=false / 双色 SHA / 镜像 / 磁盘）'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "green"'*|*'"active":"green"'*) ;;
  *) abort "本脚本假设 active=green；读到 active-color=$active" ;;
esac
green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$green_sha" = "$OLD_SHA" ] || abort "活跃 green SHA=$green_sha（期望 $OLD_SHA）"
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "false" ] || abort "blue START_OPENCLAW_GATEWAY=$blue_gw（应为 false）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=green($OLD_SHA) candidate=blue($SHA) gateway(blue)=false"

say '1. 重建候选 blue（stop-then-up）'
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2

say '2. blue health 轮询（3002，最多 300s）'
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo BLUE_HEALTH_FAIL; docker logs hermesclaw-app-blue --tail 120 2>&1 || true; exit 1; }

say '3. 版本校验 + 公网可用性（活跃 green 不受影响）'
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "blue : $blue_ver"
echo "green: $green_ver"
echo "public health: $pub"
echo "$blue_ver" | grep -q "\"sha\":\"$SHA" || abort "blue /api/version 不是 $SHA"
echo "$green_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "green /api/version 不是 $OLD_SHA（活跃色被改动）"
[ "$pub" = "200" ] || abort "公网 /api/health=$pub（活跃 green 受影响）"

say '4. 新代码证据（本轮出站修复标记）'
# 4a. WS-send-first + CLI 兜底修复标记（.next server 产物内唯一字符串）
for marker in '回退 CLI 桥接' 'message send'; do
  hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '回退 CLI 桥接' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
[ -n "$hit" ] || abort "候选镜像未包含本轮出站修复（'回退 CLI 桥接' 标记缺失）"
# 4b. WhatsApp test 路由存在（未登录 401/403，404=路由未进构建）
tr=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 8 http://127.0.0.1:3002/api/im/channels/whatsapp/test || true)
echo "POST /api/im/channels/whatsapp/test -> $tr (期望 401/403)"
case "$tr" in 200|307|308|401|403) ;; *) abort "WhatsApp test 路由异常（$tr）" ;; esac
# 4c. 容器内 openclaw 版本（须为 2026.11.2）
ocv=$(docker exec hermesclaw-app-blue sh -c 'openclaw --version 2>/dev/null | head -1' || true)
echo "container openclaw: $ocv"
case "$ocv" in *2026.11.2*) ;; *) abort "候选容器 openclaw 非 2026.11.2（$ocv）" ;; esac

say '5. 网关归属（候选 blue 必须 0 进程；活跃 green ≥1）'
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: blue=$blue_procs green=$green_procs"
[ "$blue_procs" = "0" ] || abort "候选 blue 启动了网关（双写风险）"
[ "$green_procs" -ge 1 ] || abort "活跃 green 网关未运行（拓扑异常）"

say '6. 退役镜像清理（13c3bf2 两代前回滚；保留 a44bfd1 回滚网 + a2ecb99 候选）'
for tag in 13c3bf2; do
  for ref in "ghcr.io/fenychin/hermesclaw-app:$tag" "hermesclaw-app:$tag"; do
    if ! docker ps -a --format '{{.Image}}' | grep -q "$ref"; then
      docker rmi "$ref" >/dev/null 2>&1 && echo "  rmi $ref OK" || true
    else
      echo "  skip $ref（仍被容器引用）"
    fi
  done
done
docker image prune -f >/dev/null 2>&1 || true
df -h / | tail -1

echo "=== CANDIDATE $SHA READY（未切流；promote 需管理员逐 SHA 批准）==="
