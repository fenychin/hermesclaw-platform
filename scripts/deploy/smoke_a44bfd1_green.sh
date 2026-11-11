#!/usr/bin/env bash
# Smoke: a44bfd1 公网验收（active=green；promote 后可重复执行）
# 2026-11-11 深度研究/PPT 修复轮。
set -uo pipefail

SHA=a44bfd1
OLD_SHA=13c3bf2
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网版本 ==="
ver=$(curl -sk --max-time 10 "$BASE/api/version")
echo "  $ver"
echo "$ver" | grep -q "\"sha\":\"$SHA" && echo "  OK   public sha=$SHA" || { echo "  FAIL public sha 不是 $SHA"; fail=1; }

echo "=== 2. 公网健康 ==="
chk "GET /api/health" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE/api/health")" "200"

echo "=== 3. 预览双头（活跃=green / 回滚=blue） ==="
g=$(curl -sk -H "X-Hermes-Preview: green" --max-time 10 "$BASE/api/version")
b=$(curl -sk -H "X-Hermes-Preview: blue"  --max-time 10 "$BASE/api/version")
echo "$g" | grep -q "\"sha\":\"$SHA"     && echo "  OK   preview=green -> $SHA（活跃）" || { echo "  FAIL preview=green"; fail=1; }
echo "$b" | grep -q "\"sha\":\"$OLD_SHA" && echo "  OK   preview=blue  -> $OLD_SHA（回滚网）" || { echo "  FAIL preview=blue"; fail=1; }

echo "=== 4. 关键路由（未登录应 401） ==="
for p in /api/schedules /api/notification-channels "/api/search/research/stream?topic=x"; do
  chk "GET $p" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE$p")" "401"
done
chk "POST /api/config-doctor/repair" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"findingId":"x"}' "$BASE/api/config-doctor/repair")" "401"

echo "=== 5. 网关归属（单写者 = green） ==="
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
bp=$(docker exec hermesclaw-app-blue  sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  green procs=$gp blue procs=$bp"
{ [ "${gp:-0}" -ge 1 ] && [ "${bp:-1}" = "0" ]; } && echo "  OK   单写者：仅 green 持网关" || { echo "  FAIL 网关归属异常"; fail=1; }

echo "=== 6. active-color 记录 ==="
cat /opt/hermesclaw/active-color 2>/dev/null || { echo "  FAIL 读取失败"; fail=1; }

echo
[ "$fail" = "0" ] && echo "SMOKE PASS ($SHA)" || echo "SMOKE FAIL"
exit "$fail"
