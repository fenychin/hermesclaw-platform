#!/usr/bin/env bash
# Smoke: 90fa9940 blue candidate（promote 前管理员验收辅助，§13.7.3 验收前置检查自动化部分）
# 检查：blue healthy / version=90fa9940 / 公网预览头分流生效（新旧 SHA 对照）/ 关键路径
#       + 本轮修复专项：飞书 webhook 不再 409（重复凭据歧义已消除）、通知渠道状态可读。
set -euo pipefail
SHA=90fa9940

echo '=== 1. blue health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 140)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 140)"

echo '=== 2. public dual-head（不带=旧活跃 green；带头=候选 blue；SHA 必须不同，§13.8.3）==='
echo "public no-head:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 3. 候选色关键路径（blue 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /workspace/projects; do
  echo "blue-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: blue' "https://os.acadai.cn$p")"
done

echo '=== 4. 本轮修复专项：飞书 webhook 归属消歧（重复凭据已清除，期望 401/400，禁止 409）==='
code=$(curl -s -o /tmp/feishu_smoke.txt -w '%{http_code}' --max-time 10 \
  -X POST -H 'Content-Type: application/json' --data '{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_a94c852691385bb7"},"event":{}}' \
  http://127.0.0.1:3002/api/openclaw/channels/webhook/feishu || true)
echo "feishu webhook synthetic -> $code $(head -c 160 /tmp/feishu_smoke.txt)"
rm -f /tmp/feishu_smoke.txt
case "$code" in
  409) echo 'SMOKE_FAIL: 仍返回 409（多工作区同应用凭据未清理）'; exit 1 ;;
  200|400|401) echo 'OK: 不再 409' ;;
  *) echo "WARN: 非预期状态 $code" ;;
esac

echo '=== 5. 候选色容器日志尾部错误扫描 ==='
docker logs hermesclaw-app-blue --since 5m 2>&1 | grep -iE '"level":"error"|unhandled|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (blue) DONE ==="
