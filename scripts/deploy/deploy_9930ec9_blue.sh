#!/usr/bin/env bash
# Deploy candidate: 9930ec9 -> blue(3002). Per AGENTS.md §13.3 / §13.7 / §13.12.5.
# 活跃色 green(4b48364, 3001) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail
SHA=9930ec9
OLD_ACTIVE_SHA=4b48364
ENV_FILE=/opt/hermesclaw/env/production.env
COMPOSE_DIR=/opt/hermesclaw/repo/docker

echo '=== 1. preflight: active green healthy ==='
echo "active-color: $(cat /opt/hermesclaw/active-color 2>/dev/null)"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
[ "$code" = "200" ] || { echo "ABORT: active green not healthy ($code)"; exit 1; }

echo '=== 2. deploy candidate blue = 9930ec9 (stop-then-up, §13.3 step2) ==='
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
cd "$COMPOSE_DIR"
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_ACTIVE_SHA \
  docker compose -p docker -f docker-compose.prod.yml -f docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue --no-deps 2>&1 | tail -3

echo '=== 3. health poll blue 3002 (up to 240s；含 prisma migrate deploy) ==='
ok=0
for i in $(seq 1 48); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'BLUE_HEALTH_FAIL'; docker logs hermesclaw-app-blue --tail 80 2>&1; exit 1; }

echo '=== 4. version checks（候选/活跃/公网无头/公网预览头）==='
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 5. reset admin verify gate (blue): 未 approve 禁止 promote（§13.7.2）==='
rm -f /opt/hermesclaw/verify-blue.done && echo 'verify-blue.done 已重置'

echo '=== 6. port binding audit（§13.2 红线1：候选色只绑 loopback）==='
binding=$(docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-blue)
echo "$binding"
echo "$binding" | grep -q '0.0.0.0:3000' && { echo 'ABORT: blue 绑了 0.0.0.0:3000（§13.2 红线1）'; exit 1; } || echo 'binding OK: loopback only'

echo '=== 7. gateway ownership check（活跃 green 持网关；候选 blue 必须关闭）==='
echo "blue  START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "blue  openclaw procs=$(docker exec hermesclaw-app-blue sh -c "ps -eo comm | grep -c openclaw" 2>/dev/null || echo 0)"
echo "green openclaw procs=$(docker exec hermesclaw-app-green sh -c "ps -eo comm | grep -c openclaw" 2>/dev/null || echo 0)"
echo "=== DEPLOY $SHA (blue) CANDIDATE READY ==="
