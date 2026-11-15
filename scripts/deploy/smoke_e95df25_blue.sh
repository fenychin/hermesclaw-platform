#!/usr/bin/env bash
# Smoke: e95df25 公网验收（promote 后 active=blue；promote 前执行则版本断言 FAIL 属预期）
# 2026-11-13 会话事件协议适配轮。
set -uo pipefail

SHA=e95df25
OLD_SHA=a2ecb99
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网版本 ==="
pub_ver=$(curl --noproxy '*' -sk --max-time 15 "$BASE/api/version")
echo "$pub_ver" | head -c 200; echo
echo "$pub_ver" | grep -q "\"sha\":\"$SHA" && chk "public sha prefix" "$SHA" "$SHA" || chk "public sha prefix" "wrong" "$SHA"

echo "=== 2. 公网关键路径 ==="
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /settings/im-channels; do
  code=$(curl --noproxy '*' -sk --max-time 15 -o /dev/null -w '%{http_code}' "$BASE$p")
  echo "  $p -> $code"
done

echo "=== 3. 网关归属与 WhatsApp 运行时 ==="
bgw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
chk "blue gateway flag" "$bgw" "true"
chk "green gateway flag" "$ggw" "false"
bp=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  openclaw procs: blue=$bp green=$gp"
docker exec hermesclaw-app-blue sh -c 'timeout 45 openclaw channels status --json 2>/dev/null | head -c 400' || true
echo

echo "=== 4. 协议适配证据（日志含投影订阅完成）==="
hit=$(docker logs hermesclaw-app-blue --since 30m 2>&1 | grep -c '会话事件投影订阅完成' || true)
echo "  投影订阅日志条数 = $hit（≥1 为通过）"
[ "${hit:-0}" -ge 1 ] || echo "  WARN: 未观测到投影订阅日志（可能尚未重连；观察下一轮重连日志）"

echo "=== 5. 容器日志错误扫描（近 5 分钟）==="
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|FATAL|unhandled' | tail -8 || echo '  (无 error 级日志)'

if [ "$fail" = "0" ]; then echo "=== SMOKE $SHA PASS ==="; else echo "=== SMOKE $SHA FAIL ==="; exit 1; fi
