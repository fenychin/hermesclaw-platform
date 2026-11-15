#!/usr/bin/env bash
# Smoke: 8f04efb 候选色双头验收（promote 前执行；公网无头仍应=blue/bdcf5ba）。
# 2026-11-15 能力唯一键 workspace 隔离 + Slack Signing Secret 可选。
set -uo pipefail

SHA=8f04efb
OLD_SHA=bdcf5ba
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
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 15 "http://127.0.0.1:3001/api/plugins/official/feishu-mcp/install")
echo "  green POST /api/plugins/official/feishu-mcp/install -> $code (期望 401/403)"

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

echo "=== 4. 迁移与代码证据 ==="
IDX=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -A -t -c \
  "SELECT indexname FROM pg_indexes WHERE tablename='CapabilityVersion' AND indexname LIKE '%workspaceId_capabilityId_version%';" | tr -d '[:space:]')
chk "CapabilityVersion workspace 唯一索引" "$IDX" "CapabilityVersion_workspaceId_capabilityId_version_key"
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl 'workspaceId_capabilityId_version' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
chk "候选镜像能力隔离标记" "$([ -n "$hit" ] && echo present || echo missing)" "present"

echo "=== 5. 候选 green 容器日志错误扫描（近 5 分钟）==="
docker logs hermesclaw-app-green --since 5m 2>&1 | grep -iE '"level":"error"|FATAL|unhandled' | tail -8 || echo '  (无 error 级日志)'

if [ "$fail" = "0" ]; then echo "=== SMOKE $SHA (green candidate) PASS ==="; else echo "=== SMOKE $SHA FAIL ==="; exit 1; fi
