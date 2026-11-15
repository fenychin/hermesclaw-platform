#!/usr/bin/env bash
# Smoke: 8afaed4 blue candidate（promote 前管理员验收辅助，§13.7.3 验收前置检查自动化部分）
# 检查：blue healthy / version=8afaed4 / 公网预览头分流（新旧 SHA 对照）/ 关键路径
#       + 本轮专项：候选产物包含 ?load 门禁实现（shouldHandleLoadParam 逻辑可被静态识别）
set -euo pipefail
SHA=8afaed4

echo '=== 1. blue health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 140)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 140)"

echo '=== 2. public dual-head（不带=活跃 green；带头=候选 blue；SHA 必须不同，§13.8.3）==='
echo "public no-head:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 3. 候选色关键路径（blue 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /plugins; do
  echo "blue-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: blue' "https://os.acadai.cn$p")"
done

echo '=== 4. 本轮专项：候选客户端产物含 ?load 门禁修复（活跃话题独占加载）==='
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'handledLoadId' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
if [ -n "$hit" ]; then
  echo "OK: 新代码已在候选产物中 -> $hit"
else
  echo 'WARN: 未在客户端 chunk 中检索到 handledLoadId（压缩可能改名；以管理员实际验收为准）'
fi

echo '=== 5. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (blue) DONE ==="
