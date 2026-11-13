#!/usr/bin/env bash
# Smoke: 候选 blue d69e992 验收面（部署候选后、promote 前执行；§13.8/§13.12.5）
# 产出双头对照 + 端口绑定 + 网关归属 + 新代码标记证据。
set -euo pipefail
SHA=d69e992
OLD_SHA=a2ecb99

say() { printf '\n=== %s ===\n' "$*"; }

say '1. 公网双头对照（无头=活跃 green 旧版；blue 头=候选新版）'
pub_active=$(curl -sk --max-time 10 https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
pub_preview=$(curl -sk --max-time 10 -H "X-Hermes-Preview: blue" https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
echo "public(no header)  = $pub_active （期望 $OLD_SHA）"
echo "public(preview:blue)= $pub_preview （期望 $SHA）"
[ "$pub_active" = "$OLD_SHA" ] || echo "FAIL: 公网活跃版本漂移（$pub_active）"
[ "$pub_preview" = "$SHA" ] || echo "FAIL: 公网预览未分流到候选（$pub_preview）"

say '2. loopback 版本'
echo "3001 (green/active): $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -c1-20)"
echo "3002 (blue/candidate): $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -c1-20)"

say '3. 健康'
for port in 3001 3002; do
  echo "port $port /api/health = $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:$port/api/health || true)"
done

say '4. 端口绑定铁律（只绑 loopback，未绑 0.0.0.0）'
docker ps --format '{{.Names}}\t{{.Ports}}' | grep -E 'hermesclaw-app-(blue|green)'

say '5. 网关归属（green=true 持网关 ≥1；blue=false 0 进程）'
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "gateway env: blue=$blue_gw green=$green_gw; procs: blue=$blue_procs green=$green_procs"

say '6. 候选新代码标记（编队技能绑定修复）'
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '存量回填跳过' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
[ -n "$hit" ] && echo "OK fleet-service 审批链保护标记 -> $hit" || echo "MISS fleet-service 标记"

say '7. /api/version 完整对照（构建时间）'
curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 300; echo
echo "=== SMOKE $SHA (blue) DONE ==="
