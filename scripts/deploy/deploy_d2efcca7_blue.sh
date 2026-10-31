#!/usr/bin/env bash
# Blue-green candidate deploy: d2efcca7 -> blue (非活跃候选色). Per AGENTS.md §13.3 + §13.7.
# 活跃色 green(c3df63ab, 127.0.0.1:3001) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
# 候选启动时容器 CMD 自动 prisma migrate deploy（新增 20261028120000 B4 回迁迁移，additive only）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=d2efcca7
OLD_ACTIVE_SHA=c3df63ab

echo '=== 1. restart non-core sidecars (build 期间停用) ==='
docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
sleep 3
docker ps --format '{{.Names}} {{.Status}}' | grep -E "cron|research|vision|browser" | head -6

echo "=== 2. deploy candidate blue = $SHA (stop-then-up) ==="
cd /opt/hermesclaw/repo
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_ACTIVE_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -3

echo '=== 3. health poll (up to 180s，含迁移时间余量) ==='
ok=0
for i in $(seq 1 36); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'BLUE_HEALTH_FAIL — 迁移失败可能性，查日志:'; docker logs hermesclaw-app-blue 2>&1 | tail -20; exit 1; }

echo '=== 4. version checks ==='
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 5. reset admin verify gate (blue): 未 approve 禁止 promote ==='
rm -f /opt/hermesclaw/verify-blue.done && echo 'verify-blue.done 已重置'

echo "=== CANDIDATE $SHA DEPLOY DONE — awaiting admin approval before promote (§13.7.2) ==="
