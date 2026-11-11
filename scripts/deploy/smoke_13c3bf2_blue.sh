#!/usr/bin/env bash
# Smoke: 13c3bf2 公网验收（promote 后任意时刻可重复执行）
# 2026-11-11 配置医生轮。
set -uo pipefail

SHA=13c3bf2
OLD_SHA=697626c
BASE=https://os.acadai.cn
fail=0
chk() { # $1=label $2=actual $3=expected
  if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi
}

echo "=== 1. 公网版本 ==="
ver=$(curl -sk --max-time 10 "$BASE/api/version")
echo "  $ver"
echo "$ver" | grep -q "\"sha\":\"$SHA" && echo "  OK   public sha=$SHA" || { echo "  FAIL public sha 不是 $SHA"; fail=1; }

echo "=== 2. 公网健康 ==="
chk "GET /api/health" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE/api/health")" "200"

echo "=== 3. 预览双头（回滚网可用） ==="
blue=$(curl -sk -H "X-Hermes-Preview: blue" --max-time 10 "$BASE/api/version")
green=$(curl -sk -H "X-Hermes-Preview: green" --max-time 10 "$BASE/api/version")
echo "$blue"  | grep -q "\"sha\":\"$SHA"     && echo "  OK   preview=blue  -> $SHA"     || { echo "  FAIL preview=blue"; fail=1; }
echo "$green" | grep -q "\"sha\":\"$OLD_SHA" && echo "  OK   preview=green -> $OLD_SHA（回滚网）" || { echo "  FAIL preview=green"; fail=1; }

echo "=== 4. 关键路由可路由（未登录应 401，不得 502/404） ==="
for p in /api/schedules /api/notification-channels; do
  code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE$p")
  chk "GET $p" "$code" "401"
done
code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"findingId":"x"}' "$BASE/api/config-doctor/repair")
chk "POST /api/config-doctor/repair" "$code" "401"

echo "=== 5. 网关归属（本机） ==="
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo "?")
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo "?")
echo "  blue procs=$blue_procs green procs=$green_procs"
[ "$green_procs" = "0" ] && echo "  OK   单写者：仅 blue 持网关" || { echo "  FAIL green 仍有网关进程"; fail=1; }

echo "=== 6. active-color 记录 ==="
cat /opt/hermesclaw/active-color 2>/dev/null || { echo "  FAIL 读取 active-color 失败"; fail=1; }

echo
[ "$fail" = "0" ] && echo "SMOKE PASS ($SHA)" || echo "SMOKE FAIL"
exit "$fail"
