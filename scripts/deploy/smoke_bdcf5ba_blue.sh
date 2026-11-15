#!/usr/bin/env bash
# Smoke: bdcf5ba 候选色双头验收（promote 前执行；公网无头仍应=green/baa48a7）。
# 2026-11-15 官方插件安装修复轮（blue 变体）。
set -uo pipefail

SHA=bdcf5ba
OLD_SHA=baa48a7
BASE=https://os.acadai.cn
fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK   $1 = $2"; else echo "  FAIL $1 = $2 (期望 $3)"; fail=1; fi; }

echo "=== 1. 公网双头版本分流（§13.8.3）==="
pub_ver=$(curl --noproxy '*' -sk --max-time 15 "$BASE/api/version")
pv=$(echo "$pub_ver" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public 无头(活跃 green)" "$pv" "$OLD_SHA"
bv=$(curl --noproxy '*' -sk --max-time 15 -H 'X-Hermes-Preview: blue' "$BASE/api/version" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public blue 头(候选)" "$bv" "$SHA"
gv=$(curl --noproxy '*' -sk --max-time 15 -H 'X-Hermes-Preview: green' "$BASE/api/version" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
chk "public green 头(活跃)" "$gv" "$OLD_SHA"

echo "=== 2. 候选 blue loopback 关键路径 ==="
for p in /api/health /api/schedules/templates /api/notification-channels; do
  code=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3002$p")
  echo "  blue $p -> $code"
done
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 15 "http://127.0.0.1:3002/api/plugins/official/wecom-mcp/install")
echo "  blue POST /api/plugins/official/wecom-mcp/install -> $code (期望 401/403)"

echo "=== 3. 网关归属 ==="
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
bgw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
chk "green gateway flag" "$ggw" "true"
chk "blue gateway flag" "$bgw" "false"
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
bp=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "  openclaw procs: green=$gp blue=$bp"
[ "$gp" -ge 1 ] || { echo "  FAIL green 网关未运行"; fail=1; }
[ "$bp" = "0" ] || { echo "  FAIL 候选 blue 出现网关进程（双写风险）"; fail=1; }

echo "=== 4. 新代码证据（候选 blue 内插件安装修复标记）==="
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'config.patch' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
chk "MCP 在线配置写入标记" "$([ -n "$hit" ] && echo present || echo missing)" "present"

echo "=== 5. 候选 blue 容器日志错误扫描（近 5 分钟）==="
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|FATAL|unhandled' | tail -8 || echo '  (无 error 级日志)'

if [ "$fail" = "0" ]; then echo "=== SMOKE $SHA (blue candidate) PASS ==="; else echo "=== SMOKE $SHA FAIL ==="; exit 1; fi
