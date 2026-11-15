#!/usr/bin/env bash
# Smoke: 8449168b blue candidate（promote 前管理员验收辅助，§13.7.3）
set -euo pipefail
SHA=8449168b

echo '=== 1. blue health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 120)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 120)"

echo '=== 2. public dual-head（不带=活跃 green；带头=候选 blue；SHA 必须不同，§13.8.3）==='
echo "public no-head:    $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public blue-head:  $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 3. 候选色关键路径（blue 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat; do
  echo "blue-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: blue' "https://os.acadai.cn$p")"
done

echo '=== 4. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -5 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (blue) DONE ==="
