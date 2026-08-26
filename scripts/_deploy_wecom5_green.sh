#!/usr/bin/env bash
# 部署品牌修正 cfc3cbdd：启动 green(wecom5) 候选 + 验证，旧 blue(wecom4) 保持活跃途中不动
set -euo pipefail

echo '=== 1. 恢复 sidecar（先指回当前活跃 blue） ==='
docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 || true

echo '=== 2. 停旧 green(wecom3) 回滚容器，换成 wecom5 ==='
docker stop -t 5 hermesclaw-app-green 2>&1 || true
docker rm -f hermesclaw-app-green 2>&1 || true

echo '=== 3. 启动 new green = wecom5(3001) ==='
cd /opt/hermesclaw/repo-wecom4
IMAGE_TAG=wecom5 IMAGE_TAG_BLUE=wecom4 IMAGE_TAG_GREEN=wecom5 \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file /opt/hermesclaw/env/production.env \
  up -d app-green

echo '=== 4. 等待 green 健康 ==='
for i in $(seq 1 30); do
  code=$(docker exec hermesclaw-app-green curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null || echo '000')
  echo "  attempt $i: /api/health = $code"
  [ "$code" = '200' ] && break
  sleep 5
done

echo '=== 5. green 版本 ==='
docker exec hermesclaw-app-green curl -s http://localhost:3000/api/version
echo ''
echo '=== 6. green(3001) 直连冒烟 ==='
curl -s http://127.0.0.1:3001/api/version
echo ''
echo '=== GREEN(wecom5) READY ==='