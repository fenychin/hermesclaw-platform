#!/usr/bin/env bash
# Smoke: ee0e2c3 green candidate（promote 前管理员验收辅助）
set -euo pipefail
SHA=ee0e2c3

echo '=== 1. green health + version ==='
echo "health: $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health)"
echo "green loopback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 140)"
echo "blue  loopback version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 140)"

echo '=== 2. public dual-head ==='
echo "public no-head:    $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public blue-head:  $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 140)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 3. 候选色关键路径（green 头）==='
for p in /api/health /api/schedules /api/notification-channels /workspace/chat /workspace/projects /settings/im-channels; do
  echo "green-head $p -> $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Hermes-Preview: green' "https://os.acadai.cn$p")"
done

echo '=== 4. 飞书 webhook 归属（期望 400/401，禁止 409）==='
code=$(curl -s -o /tmp/feishu_smoke.txt -w '%{http_code}' --max-time 10 \
  -X POST -H 'Content-Type: application/json' --data '{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_a94c852691385bb7"},"event":{}}' \
  http://127.0.0.1:3001/api/openclaw/channels/webhook/feishu || true)
echo "feishu webhook synthetic -> $code $(head -c 160 /tmp/feishu_smoke.txt)"
rm -f /tmp/feishu_smoke.txt
case "$code" in 409) echo 'SMOKE_FAIL: 仍 409'; exit 1 ;; 200|400|401) echo 'OK: 不再 409' ;; *) echo "WARN: $code" ;; esac

echo '=== 5. 入口隔离数据核对（personal 不得有 projectId）==='
docker exec -i docker-postgres-1 psql -U postgres -d hermesclaw -X -c \
  "SELECT channel, purpose, \"projectId\" FROM \"ImChannelAccount\" ORDER BY channel, purpose;"

echo '=== 6. 网关单写者核对（blue=true / green=false）==='
echo "blue  START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "blue  openclaw procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)"
echo "green openclaw procs: $(docker exec hermesclaw-app-green sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)"

echo '=== 7. 候选色日志错误扫描 ==='
docker logs hermesclaw-app-green --since 10m 2>&1 | grep -iE '"level":"error"|FATAL' | tail -8 || echo '(无 error 级日志)'
echo "=== SMOKE $SHA (green) DONE ==="
