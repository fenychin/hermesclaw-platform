#!/usr/bin/env bash
# Smoke: baa48a7 候选色双头验收（promote 前执行；公网无头仍应=blue/e95df25）。
# 2026-11-13 WhatsApp 投递闭环 + 聊天单视图轮（green 变体）。
set -uo pipefail

SHA=baa48a7
OLD_SHA=e95df25
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网双头版本分流（§13.8.3）==="
pub_ver=$(curl --noproxy '*' -sk --max-time 15 "$BASE/api/version")
pv=$(echo "$pub_ver" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public 无头(活跃 blue)" "$pv" "$OLD_SHA"
gv=$(curl --noproxy '*' -sk --max-time 15 -H 'X-Hermes-Preview: green' "$BASE/api/version" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public green 头(候选)" "$gv" "$SHA"
bv=$(curl --noproxy '*' -sk --max-time 15 -H 'X-Hermes-Preview: blue' "$BASE/api/version" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public blue 头(活跃)" "$bv" "$OLD_SHA"

echo "=== 2. 候选 green loopback 关键路径 ==="
for p in /api/health /api/schedules/templates /api/notification-channels; do
  code=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3001$p")
  echo "  green $p -> $code"
done

echo "=== 3. 网关归属 ==="
bgw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
chk "blue gateway flag" "$bgw" "true"
chk "green gateway flag" "$ggw" "false"
bp=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  openclaw procs: blue=$bp green=$gp"
[ "$bp" -ge 1 ] || { echo "  FAIL blue 网关未运行"; fail=1; }
[ "$gp" = "0" ] || { echo "  FAIL 候选 green 出现网关进程（双写风险）"; fail=1; }

echo "=== 4. 新代码证据（候选 green 内 WhatsApp 修复标记）==="
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '仅恢复已禁用账户' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
chk "WhatsApp 投递闭环标记" "$([ -n "$hit" ] && echo present || echo missing)" "present"

echo "=== 5. 候选 green 容器日志错误扫描（近 5 分钟）==="
docker logs hermesclaw-app-green --since 5m 2>&1 | grep -iE '"level":"error"|FATAL|unhandled' | tail -8 || echo '  (无 error 级日志)'

if [ "$fail" = "0" ]; then echo "=== SMOKE $SHA (green candidate) PASS ==="; else echo "=== SMOKE $SHA FAIL ==="; exit 1; fi
