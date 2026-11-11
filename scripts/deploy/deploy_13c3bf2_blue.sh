#!/usr/bin/env bash
# Candidate deploy: blue = 13c3bf2（active green = 697626c 全程不动）
# 2026-11-11 配置医生轮。promote 需管理员对 13c3bf2 的逐 SHA 批准（§13.7.2）。
set -euo pipefail

SHA=13c3bf2
OLD_SHA=697626c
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
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "false" ] || abort "blue START_OPENCLAW_GATEWAY=$blue_gw（应为 false）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=green($OLD_SHA) candidate=blue($SHA) gateway(blue)=false"

say '1. 重建候选 blue（stop-then-up，禁止 --force-recreate）'
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -3

say '2. blue health 轮询（3002，最多 300s）'
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
if [ "$ok" != "1" ]; then
  echo 'BLUE_HEALTH_FAIL'; docker logs hermesclaw-app-blue --tail 120 2>&1 || true
  exit 1
fi

say '3. 版本四点校验 + 公网可用性'
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "blue : $blue_ver"
echo "green: $green_ver"
echo "public health: $pub"
echo "$blue_ver" | grep -q "\"sha\":\"$SHA" || abort "blue /api/version 不是 $SHA"
echo "$green_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "green /api/version 不是 $OLD_SHA（活跃色被改动）"
[ "$pub" = "200" ] || abort "公网 /api/health=$pub（活跃 green 受影响）"

say '4. 新代码证据（配置医生路由 + 构建期版本信号）'
for marker in config_doctor CONFIG_DOCTOR_REPAIR configDoctorReport; do
  hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
repair_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X POST -H 'Content-Type: application/json' -d '{"findingId":"x"}' http://127.0.0.1:3002/api/config-doctor/repair || true)
echo "POST /api/config-doctor/repair (未登录) -> $repair_code (期望 401)"
[ "$repair_code" = "401" ] || abort "配置医生修复路由校验失败（$repair_code）"

say '5. 迁移核对（配置医生 5 张表）'
for t in config_doctor_runs config_doctor_findings config_doctor_sandboxes config_doctor_repairs config_doctor_repair_ops; do
  n=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "select to_regclass('public.$t')" 2>/dev/null || echo "")
  echo "  $t -> ${n:-MISSING}"
done
fb=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "select column_default from information_schema.columns where table_name='FeedbackRecord' and column_name='source'" 2>/dev/null || echo "")
echo "  FeedbackRecord.source default -> ${fb:-MISSING}"

say '6. 网关归属（候选 blue 必须 0 进程）'
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: blue=$blue_procs"
[ "$blue_procs" = "0" ] || abort "候选 blue 启动了网关（双写风险）"

echo "=== CANDIDATE $SHA READY（未切流；promote 需管理员逐 SHA 批准）==="
