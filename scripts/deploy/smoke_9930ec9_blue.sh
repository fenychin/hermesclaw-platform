#!/usr/bin/env bash
# Smoke: 9930ec9 blue candidate（promote 前管理员验收辅助，§13.7.3 + §13.12.5）
set -euo pipefail
SHA=9930ec9

echo '=== 1. blue health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 160)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 160)"

echo '=== 2. public dual-head（不带=活跃 green；带头=候选 blue；SHA 必须不同，§13.8.3）==='
echo "public no-head:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 160)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 160)"

echo '=== 3. 候选色关键路径（blue 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat; do
  echo "blue-head $p -> $(curl -sk --max-time 12 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: blue' "https://os.acadai.cn$p")"
done

echo '=== 4. 本轮专项：前端产物含已注册 token 文案（字符串级证据）==='
present=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'text-brand-foreground' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
absent=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'bg-brand-primary' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
if [ -n "$present" ]; then echo "OK: text-brand-foreground 已在候选构建产物中 -> $present"; else echo 'SMOKE_FAIL: 候选镜像未包含修复后的按钮 token'; exit 1; fi
if [ -z "$absent" ]; then echo "OK: bg-brand-primary 已从候选构建产物消失"; else echo "SMOKE_FAIL: 仍存在 bg-brand-primary -> $absent"; exit 1; fi

echo '=== 5. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-blue --since 10m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (blue) DONE ==="
