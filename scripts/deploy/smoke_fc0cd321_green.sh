#!/usr/bin/env bash
# Smoke: fc0cd321 green candidate（promote 前管理员验收辅助，§13.7.3 验收前置检查自动化部分）
# 检查：green healthy / version=fc0cd321 / 公网预览头分流生效（新旧 SHA 对照）/ 关键页面 200
set -euo pipefail
SHA=fc0cd321

echo '=== 1. green health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 120)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 120)"

echo '=== 2. public dual-head（不带=旧活跃 blue；带头=候选 green；SHA 必须不同，§13.8.3）==='
echo "public no-head:     $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public green-head:  $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 3. 候选色关键路径（green 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat; do
  echo "green-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: green' "https://os.acadai.cn$p")"
done

echo '=== 4. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-green --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -5 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (green) DONE ==="
