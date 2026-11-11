#!/usr/bin/env bash
# Candidate deploy: green = a44bfd1（active blue = 13c3bf2 全程不动）
# 2026-11-11 深度研究/PPT 修复轮。promote 需管理员对该 SHA 逐次批准（§13.7.2）。
set -euo pipefail

SHA=a44bfd1
OLD_SHA=13c3bf2
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检（active=blue / green gateway=false / 双色 SHA）'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "blue"'*|*'"active":"blue"'*) ;;
  *) abort "本脚本假设 active=blue；读到 active-color=$active" ;;
esac
blue_sha=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$blue_sha" = "$OLD_SHA" ] || abort "活跃 blue SHA=$blue_sha（期望 $OLD_SHA）"
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "false" ] || abort "green START_OPENCLAW_GATEWAY=$green_gw（应为 false）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=blue($OLD_SHA) candidate=green($SHA) gateway(green)=false"

say '1. 重建候选 green（stop-then-up）'
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$OLD_SHA" IMAGE_TAG_GREEN="$SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2

say '2. green health 轮询（3001，最多 300s）'
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo GREEN_HEALTH_FAIL; docker logs hermesclaw-app-green --tail 120 2>&1 || true; exit 1; }

say '3. 版本校验 + 公网可用性'
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "green: $green_ver"
echo "blue : $blue_ver"
echo "public health: $pub"
echo "$green_ver" | grep -q "\"sha\":\"$SHA" || abort "green /api/version 不是 $SHA"
echo "$blue_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "blue /api/version 不是 $OLD_SHA（活跃色被改动）"
[ "$pub" = "200" ] || abort "公网 /api/health=$pub（活跃 blue 受影响）"

say '4. 新代码证据（本轮修复标记）'
for marker in ppt-deck-template-bundle config_doctor configDoctorReport; do
  hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
rs=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:3001/api/search/research/stream?topic=x" || true)
echo "GET /api/search/research/stream -> $rs (期望 401)"
[ "$rs" = "401" ] || abort "研究流路由异常（$rs）"

say '5. 迁移核对'
for t in config_doctor_runs config_doctor_repairs; do
  n=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "select to_regclass('public.$t')" 2>/dev/null || echo "")
  echo "  $t -> ${n:-MISSING}"
done

say '6. 网关归属（候选 green 必须 0 进程）'
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: green=$green_procs"
[ "$green_procs" = "0" ] || abort "候选 green 启动了网关（双写风险）"

echo "=== CANDIDATE $SHA READY（未切流；promote 需管理员逐 SHA 批准）==="
