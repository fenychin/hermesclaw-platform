#!/usr/bin/env bash
# Blue-green candidate deploy: d548408 -> green（非活跃候选色）. Per §13.3 + §13.7 + §13.12.
# 活跃色 blue(3ad4b65, 127.0.0.1:3002) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=d548408
OLD_ACTIVE_SHA=3ad4b65

echo '=== 0. preflight：镜像存在 ==='
docker image inspect ghcr.io/fenychin/hermesclaw-app:$SHA >/dev/null 2>&1 || { echo 'ABORT: 镜像缺失，先跑 build_d548408_green.sh'; exit 1; }

echo '=== 1. restore non-core sidecars（§13.9.5）==='
docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
sleep 3
for i in $(seq 1 10); do
  code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
  if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
  sleep 3
done

echo '=== 2. deploy candidate green = '"$SHA"' (stop-then-up) ==='
cd /opt/hermesclaw/repo
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_ACTIVE_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -3

echo '=== 3. health poll（容器启动含 prisma migrate deploy；本轮含 ImChannelAccount.purpose 迁移）==='
ok=0
for i in $(seq 1 48); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo "GREEN_HEALTH_FAIL"; docker logs hermesclaw-app-green --tail 60 2>&1; exit 1; }

echo '=== 4. version checks（候选/活跃/公网无头/公网预览头 四点）==='
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 140)"

echo '=== 5. 迁移结果核对（purpose 列 + 旧唯一索引已替换）==='
docker exec -i docker-postgres-1 psql -U postgres -d hermesclaw -X -c \
  "SELECT channel, purpose, count(*) FROM \"ImChannelAccount\" GROUP BY 1,2 ORDER BY 1,2;"
docker exec -i docker-postgres-1 psql -U postgres -d hermesclaw -X -c \
  "SELECT indexname FROM pg_indexes WHERE tablename='ImChannelAccount' AND indexname LIKE '%purpose%';"

echo '=== 6. reset admin verify gate (green) ==='
rm -f /opt/hermesclaw/verify-green.done && echo 'verify-green.done 已重置'

echo '=== 7. port binding audit ==='
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-green
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-green | grep -q '0.0.0.0:3000' && { echo 'ABORT: green 绑了 0.0.0.0:3000（§13.2 红线1）'; exit 1; } || echo 'binding OK: loopback only'

echo '=== 8. gateway ownership（活跃 blue 持网关，候选 green 必须关闭）==='
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "blue  START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "false" ] || { echo 'ABORT: 候选 green 持有网关会与活跃 blue 抢占单写者'; exit 1; }

echo "=== CANDIDATE $SHA (green) DEPLOY DONE — awaiting admin approval before promote (§13.7.2) ==="
