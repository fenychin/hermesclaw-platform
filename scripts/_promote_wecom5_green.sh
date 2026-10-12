#!/usr/bin/env bash
# 蓝绿 promote：三切流点切到 green(wecom5, cfc3cbdd) + sidecar + 状态 + 验证
set -euo pipefail

echo '=== 1. 备份 Nginx conf ==='
TS=$(date +%Y%m%d%H%M%S)
cp /etc/nginx/conf.d/router-3000.conf /etc/nginx/conf.d/router-3000.conf.bak.$TS

echo '=== 2. router-3000.conf 三切流点 → 3001(green) ==='
# ① app_pool primary: 3002→3001, backup: 3001→3002
sed -i 's/server 127\.0\.0\.1:3002 max_fails=2 fail_timeout=10s;/server 127.0.0.1:3001 max_fails=2 fail_timeout=10s;/' /etc/nginx/conf.d/router-3000.conf
sed -i 's/server 127\.0\.0\.1:3001 backup;/server 127.0.0.1:3002 backup;/' /etc/nginx/conf.d/router-3000.conf
# ②③ 硬编码 location /api/schedules /api/notification-channels: 3002→3001
sed -i 's#proxy_pass http://127.0.0.1:3002;#proxy_pass http://127.0.0.1:3001;#' /etc/nginx/conf.d/router-3000.conf
echo '  改动后切流点：'
grep -nE 'server 127|proxy_pass http://127.0.0.1:30' /etc/nginx/conf.d/router-3000.conf

echo '=== 3. hermesclaw-upstream.conf 活跃端口 → 3001 ==='
cp /etc/nginx/conf.d/hermesclaw-upstream.conf /etc/nginx/conf.d/hermesclaw-upstream.conf.bak.$TS
sed -i "/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/{
  s/server[[:space:]]*127.0.0.1:300[012];/server 127.0.0.1:3001;/
}" /etc/nginx/conf.d/hermesclaw-upstream.conf

echo '=== 4. nginx -t + reload ==='
nginx -t
nginx -s reload

echo '=== 5. sidecar recreate → app-green ==='
cd /opt/hermesclaw/repo-wecom4
export IMAGE_TAG=wecom5
export IMAGE_TAG_BLUE=wecom4
export IMAGE_TAG_GREEN=wecom5
export ACTIVE_APP_HOST=app-green
export ACTIVE_APP_PORT=3000
docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file /opt/hermesclaw/env/production.env \
  up -d cron research-service vision-ocr-service --no-deps --force-recreate

echo '=== 6. 状态文件 ==='
printf '%s\n' '{"active":"green","prev":"blue"}' > /opt/hermesclaw/active-color
printf '{"sha":"cfc3cbddf8a4f64481cb0be9e436c270a1000c23","time":"%s","active":"green","image":"hermesclaw-app:wecom5"}\n' "$(date +%s)" > /opt/hermesclaw/deployed.json
echo "active-color = $(cat /opt/hermesclaw/active-color)"

echo '=== 7. sidecar 指向检查 ==='
for c in docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1; do
  echo "$c:"
  docker inspect "$c" --format '  {{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E 'APP_URL|INTERNAL_SEARCH_URL' || echo '  (无相关 env)'
done

echo '=== 8. 验证 ==='
echo "-- green 直连 3001: $(curl -s http://127.0.0.1:3001/api/version)"
echo "-- router 入口 3000: $(curl -s http://127.0.0.1:3000/api/version)"
echo "-- blue 回滚网 3002: $(curl -s http://127.0.0.1:3002/api/version)"
echo '=== PROMOTE DONE ==='