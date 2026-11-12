#!/usr/bin/env bash
# Smoke: 7c244bda 公网验收（promote 后 active=blue；promote 前执行则 FAIL 属预期）
# 2026-11-12 蜂群治理/深研防护轮。
set -uo pipefail

SHA=7c244bda
OLD_SHA=a44bfd1
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网版本 ==="
ver=$(curl -sk --max-time 10 "$BASE/api/version")
echo "  $ver"
echo "$ver" | grep -q "\"sha\":\"$SHA" && echo "  OK   public sha=$SHA" || { echo "  FAIL public sha 不是 $SHA"; fail=1; }

echo "=== 2. 公网健康 ==="
chk "GET /api/health" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE/api/health")" "200"

echo "=== 3. 预览双头（活跃=blue / 回滚=green） ==="
b=$(curl -sk -H "X-Hermes-Preview: blue"  --max-time 10 "$BASE/api/version")
g=$(curl -sk -H "X-Hermes-Preview: green" --max-time 10 "$BASE/api/version")
echo "$b" | grep -q "\"sha\":\"$SHA"     && echo "  OK   preview=blue -> $SHA（活跃）" || { echo "  FAIL preview=blue"; fail=1; }
echo "$g" | grep -q "\"sha\":\"$OLD_SHA" && echo "  OK   preview=green -> $OLD_SHA（回滚网）" || { echo "  FAIL preview=green"; fail=1; }

echo "=== 4. 关键路由（未登录应 401） ==="
for p in /api/schedules /api/notification-channels "/api/search/research/stream?topic=x"; do
  chk "GET $p" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE$p")" "401"
done
chk "POST /api/config-doctor/repair" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"findingId":"x"}' "$BASE/api/config-doctor/repair")" "401"

echo "=== 5. 网关归属（单写者 = blue） ==="
bp=$(docker exec hermesclaw-app-blue  sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  blue procs=$bp green procs=$gp"
{ [ "${bp:-0}" -ge 1 ] && [ "${gp:-1}" = "0" ]; } && echo "  OK   单写者：仅 blue 持网关" || { echo "  FAIL 网关归属异常"; fail=1; }

echo "=== 6. active-color 记录 ==="
cat /opt/hermesclaw/active-color 2>/dev/null || { echo "  FAIL 读取失败"; fail=1; }

echo "=== 7. 深研侧车 ADR-041 L1（机密防护指令已随镜像生效） ==="
gn=$(docker exec docker-research-service-1 sh -c 'grep -c CONFIDENTIAL_GUARD_SYSTEM_PROMPT /app/main.py' 2>/dev/null || echo 0)
# ≥1 即视为防护指令在镜像内（常量定义+docstring 引用共 2 处属正常）
{ [ "${gn:-0}" -ge 1 ] && echo "  OK   research-service guard marker=$gn (≥1)" || { echo "  FAIL guard marker=$gn (期望 ≥1)"; fail=1; }; }
rh=$(docker exec docker-research-service-1 curl -sf --max-time 5 http://localhost:8100/health >/dev/null 2>&1 && echo 200 || echo FAIL)
chk "research-service /health" "$rh" "200"
cr=$(docker exec docker-cron-1 printenv APP_URL 2>/dev/null | grep -c 'app-blue')
chk "cron sidecar APP_URL -> app-blue" "$cr" "1"

echo
[ "$fail" = "0" ] && echo "SMOKE PASS ($SHA)" || echo "SMOKE FAIL"
exit "$fail"
