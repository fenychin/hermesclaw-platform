#!/usr/bin/env bash
# Smoke: c4c4586 green candidate（promote 前管理员验收辅助，§13.7.3 验收前置检查自动化部分）
# 检查：green healthy / version=c4c4586 / 公网预览头分流（新旧 SHA 对照）/ 关键路径
#       + 本轮专项：镜像内含「官方办公应用并入办公应用」代码（飞书/企微/Slack 卡片字符串）
set -euo pipefail
SHA=c4c4586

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

echo '=== 4. 本轮专项：镜像内包含并入后的官方办公应用卡片（字符串级证据）==='
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '飞书官方办公应用' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
if [ -n "$hit" ]; then
  echo "OK: 新代码已在候选色构建产物中 -> $hit"
else
  echo 'SMOKE_FAIL: 候选镜像未包含官方办公应用卡片字符串（代码未进入构建）'; exit 1
fi
# 旧独立分区副标题必须已消失（允许 0 命中）
old=$(docker exec hermesclaw-app-green sh -c "grep -rl '渠道授权即平台能力' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
if [ -n "$old" ]; then echo "WARN: 旧分区副标题仍在产物中 -> $old"; else echo 'OK: 旧独立分区副标题已消失'; fi

echo '=== 5. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-green --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (green) DONE ==="
