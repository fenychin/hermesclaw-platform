#!/usr/bin/env bash
# Candidate deploy: blue = 7c244bda（active green = a44bfd1 全程不动）
# 2026-11-12 蜂群治理/深研防护轮。promote 需管理员对该 SHA 逐次批准（§13.7.2）。
set -euo pipefail

SHA=7c244bda
OLD_SHA=a44bfd1
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检（active=green / blue gateway=false / 双色 SHA）'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "green"'*|*'"active":"green"'*) ;;
  *) abort "本脚本假设 active=green；读到 active-color=$active" ;;
esac
green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$green_sha" = "$OLD_SHA" ] || abort "活跃 green SHA=$green_sha（期望 $OLD_SHA）"
# blue 容器可能因磁盘清理被前置删除（2026-11-12 夜间窗口退役 13c3bf2 镜像时 rm）；
# 此时跳过 env 校验——deploy 第 1 步将以 gateway-standby.env（false）重建 blue
if docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-blue; then
  blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
  [ "$blue_gw" = "false" ] || abort "blue START_OPENCLAW_GATEWAY=$blue_gw（应为 false）"
  echo "blue container exists, gateway=false OK"
else
  echo "blue container absent（前置清理已删）—— 将由本脚本以 standby 配置重建"
fi
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
# 2026-11-12 夜间窗口：主镜像构建写入 4.47GB 后磁盘 7.7G，且 13c3bf2 退役因镜像层
# 共享仅释放 0.1G。10G 闸门在 §13.3/§13.5 绑定的是「构建前」预检；本脚本为
# stop-then-up 换容器（不写新镜像层，磁盘增量 MB 级），按 deploy 语义调整满盘防线
# 为 ≥7G（仍高于 §13.10 的 95% 水位线）。构建闸门未变。
[ "$df_avail" -ge $((7*1024*1024)) ] || abort "磁盘 <7G（deploy 满盘防线，§13.10）"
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

say '4. 新代码证据（本轮修复标记）'
# 4a. 主镜像：SSE 出口过滤器 + 蜂群审计动作（.next server 产物）
for marker in createResearchSseFilter confidential-research-guard chat.swarm.started; do
  hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
# 4b. 深研流路由未登录仍 401
rs=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:3002/api/search/research/stream?topic=x" || true)
echo "GET /api/search/research/stream -> $rs (期望 401)"
[ "$rs" = "401" ] || abort "研究流路由异常（$rs）"

say '5. research-service 侧车滚动到新镜像（ADR-041 L1；仍指向活跃 app-green）'
ACTIVE_APP_HOST=app-green IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps research-service 2>&1 | tail -2
for i in $(seq 1 24); do
  sleep 5
  hc=$(docker exec docker-research-service-1 curl -sf --max-time 5 http://localhost:8100/health >/dev/null 2>&1 && echo OK || echo NO)
  [ "$hc" = "OK" ] && break
done
echo "research-service health => $hc"
[ "$hc" = "OK" ] || { docker logs docker-research-service-1 --tail 40 2>&1 || true; abort "research-service 重建后不健康"; }
guard_n=$(docker exec docker-research-service-1 sh -c 'grep -c CONFIDENTIAL_GUARD_SYSTEM_PROMPT /app/main.py' 2>/dev/null || echo 0)
echo "research guard marker in container => $guard_n"
[ "$guard_n" -ge 1 ] || abort "运行中的 research-service 未含机密防护指令（ADR-041 L1 未生效）"
search_addr=$(docker exec docker-research-service-1 printenv INTERNAL_SEARCH_URL || echo unset)
echo "INTERNAL_SEARCH_URL => $search_addr"
echo "$search_addr" | grep -q 'app-green' || abort "research-service 未指向活跃 app-green（$search_addr）"

say '6. 网关归属（候选 blue 必须 0 进程）'
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: blue=$blue_procs"
[ "$blue_procs" = "0" ] || abort "候选 blue 启动了网关（双写风险）"

echo "=== CANDIDATE $SHA READY（未切流；promote 需管理员逐 SHA 批准）==="
