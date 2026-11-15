#!/usr/bin/env bash
# Smoke: a2ecb99 公网验收（promote 后 active=blue；promote 前执行则版本断言 FAIL 属预期）
# 2026-11-12 WhatsApp 出站链路修复轮。
set -uo pipefail

SHA=a2ecb99
OLD_SHA=a44bfd1
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网版本 ==="
pub_ver=$(curl -sk --max-time 10 "$BASE/api/version")
echo "$pub_ver" | head -c 200; echo
echo "$pub_ver" | grep -q "\"sha\":\"$SHA" && chk "public sha prefix" "$SHA" "$SHA" || chk "public sha prefix" "wrong" "$SHA"

echo "=== 2. 公网关键路径 ==="
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /settings/im-channels; do
  code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$BASE$p")
  echo "  $p -> $code"
done

echo "=== 3. 本轮专项：WhatsApp test 路由（未登录 401/403=存在）==="
tr=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST "$BASE/api/im/channels/whatsapp/test")
echo "  POST /api/im/channels/whatsapp/test -> $tr"
case "$tr" in 200|307|308|401|403) echo "  OK   test 路由存在" ;; *) echo "  FAIL test 路由异常"; fail=1 ;; esac

echo "=== 4. 本轮专项：出站修复标记进入构建产物 ==="
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '回退 CLI 桥接' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
if [ -n "$hit" ]; then echo "  OK   修复标记 -> $hit"; else echo "  FAIL 修复标记缺失"; fail=1; fi

echo "=== 5. 网关归属与 WhatsApp 运行时 ==="
bgw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
chk "blue gateway flag" "$bgw" "true"
chk "green gateway flag" "$ggw" "false"
bp=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  openclaw procs: blue=$bp green=$gp"
docker exec hermesclaw-app-blue sh -c 'timeout 45 openclaw channels status --json 2>/dev/null | head -c 600' || true
echo

echo "=== 6. 容器日志错误扫描（近 5 分钟）==="
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '  (无 error 级日志)'

if [ "$fail" = "0" ]; then echo "=== SMOKE $SHA PASS ==="; else echo "=== SMOKE $SHA FAIL ==="; exit 1; fi
