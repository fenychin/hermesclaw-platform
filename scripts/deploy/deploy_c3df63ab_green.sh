#!/usr/bin/env bash
# Blue-green candidate deploy: c3df63ab -> green (非活跃候选色). Per AGENTS.md §13.3 + §13.7.
# 活跃色 blue(462c98d9, 127.0.0.1:3002) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=c3df63ab
ACTIVE_SHA=462c98d9
SIDECARS="docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1"

echo '=== 1. restart non-core sidecars (build 期间停用) ==='
docker start $SIDECARS 2>&1 || true
sleep 3
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision|browser' | head -6

echo "=== 2. deploy candidate green = $SHA (stop-then-up) ==="
cd /opt/hermesclaw/repo
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$ACTIVE_SHA IMAGE_TAG_GREEN=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -3

echo '=== 3. health poll (up to 180s) ==='
ok=0
for i in $(seq 1 36); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
if [ "$ok" != "1" ]; then echo 'GREEN_HEALTH_FAIL'; exit 1; fi

echo '=== 4. version checks ==='
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 5. reset admin verify gate (green): 未 approve 禁止 promote ==='
rm -f /opt/hermesclaw/verify-green.done && echo 'verify-green.done 已重置'

echo "=== CANDIDATE $SHA DEPLOY DONE — awaiting admin approval before promote (§13.7.2) ==="
