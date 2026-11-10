#!/usr/bin/env bash
# Smoke: a0e29b9 green candidate（promote 前管理员验收辅助，§13.7.3 验收前置检查自动化部分）
# 检查：green healthy / version=a0e29b9 / 公网预览头分流（新旧 SHA 对照）/ 关键路径
#       + 本轮专项：五条统一回调路由生效 + Config 页含「统一回调」文案
set -euo pipefail
SHA=a0e29b9

echo '=== 1. green health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 140)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 140)"

echo '=== 2. public dual-head（不带=活跃 blue；带头=候选 green；SHA 必须不同，§13.8.3）==='
echo "public no-head:    $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 3. 候选色关键路径（green 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /plugins; do
  echo "green-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: green' "https://os.acadai.cn$p")"
done

echo '=== 4. 本轮专项：五条统一回调路由（直连候选 loopback，非 404 且返回缺参文案）==='
for p in slack github google microsoft notion; do
  body=$(curl -s --max-time 8 "http://127.0.0.1:3001/api/connectors/$p-oauth/callback" || true)
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:3001/api/connectors/$p-oauth/callback" || true)
  echo "$p-oauth/callback -> HTTP $code $(echo "$body" | grep -o '回调缺少 code 或 state 参数' | head -1)"
done

echo '=== 5. 本轮专项：前端产物包含「统一回调」面板文案（字符串级证据）==='
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '统一回调' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
if [ -n "$hit" ]; then echo "OK: 统一回调面板已在候选色构建产物中 -> $hit"; else echo 'SMOKE_FAIL: 候选镜像未包含统一回调面板文案'; exit 1; fi

echo '=== 6. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-green --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (green) DONE ==="
