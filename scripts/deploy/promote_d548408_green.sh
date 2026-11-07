#!/usr/bin/env bash
# Blue-green promote: d548408 green -> active. Per §13.3 step4 + §13.7.2 + §13.12.5.
# ⚠️ 硬门禁：只能在管理员对 d548408 显式批准后运行，批准人作为第一个参数留痕。
set -euo pipefail
SHA=d548408
OLD_SHA=3ad4b65
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_d548408_green.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env
GW_BLUE=/opt/hermesclaw/env/gateway-active.env
GW_GREEN=/opt/hermesclaw/env/gateway-standby.env

echo '=== 0. preflight: candidate green healthy + version prefix ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
[ "$code" = "200" ] || { echo "ABORT: green not healthy ($code)"; exit 1; }
ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
case "$ver" in "$SHA"*) echo "candidate sha=$ver (expect prefix $SHA)" ;; *) echo "ABORT: green sha=$ver expect prefix=$SHA"; exit 1 ;; esac
[ -f /opt/hermesclaw/verify-green.done ] && echo 'verify-green.done 存在' || echo 'WARN: verify-green.done 不存在——确认管理员已完成候选验收（§13.7.3）'

echo '=== 1. swap gateway gate env（green 持网关）==='
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE"
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN"
echo 'gateway-active.env(blue):';  cat "$GW_BLUE"
echo 'gateway-standby.env(green):'; cat "$GW_GREEN"

echo '=== 2. recreate green with gateway ON（切流前完成）==='
cd /opt/hermesclaw/repo
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
ok=0
for i in $(seq 1 36); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$c" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'ABORT: green unhealthy after gateway-on recreate'; docker logs hermesclaw-app-green --tail 30 2>&1; exit 1; }
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY)"
echo "green gateway procs: $(docker exec hermesclaw-app-green sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"')"

echo '=== 3. nginx three switch points -> green(3001) ==='
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -4
grep -q 'server 127.0.0.1:3002 max_fails=0;' "$NGINX" || { echo 'ABORT: 未找到 blue primary(3002) 切流点'; exit 1; }
grep -q 'server 127.0.0.1:3001 backup;' "$NGINX" || { echo 'ABORT: 未找到 green backup(3001) 切流点'; exit 1; }
cp "$NGINX" "$NGINX.bak-$SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$SHA"
sed -i 's|server 127.0.0.1:3002 max_fails=0;|server 127.0.0.1:3001 max_fails=0;|; s|server 127.0.0.1:3001 backup;|server 127.0.0.1:3002 backup;|' "$NGINX"
sed -i 's|^\( *\)set \$api_backend "127.0.0.1:3002";|\1set $api_backend "127.0.0.1:3001";|' "$NGINX"
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3002|127.0.0.1:3001|' "$UPSTREAM"
if ! nginx -t; then
  echo 'nginx -t FAILED, rolling back configs'
  cp "$NGINX.bak-$SHA" "$NGINX"
  cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"
  nginx -t
  exit 1
fi
nginx -s reload
echo 'nginx reloaded（三切流点 -> green/3001）'

echo '=== 4. recreate blue as rollback（网关关闭）==='
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-blue|app-green'

echo '=== 5. recreate sidecars -> ACTIVE_APP_HOST=app-green ==='
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-green IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 6. write active-color + deployed.json ==='
printf '{"active":"green","prev":"blue","sha":"%s","promotedAt":"%s"}\n' "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
printf '{"active":"green","prev":"blue","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' "$SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color; cat /opt/hermesclaw/deployed.json

echo '=== 7. public full-chain verification ==='
echo "public /api/version: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public /api/health:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "schedules hdr:       $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules)"
echo "notif-channels hdr:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "feishu webhook (expect 400/401): $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_a94c852691385bb7"},"event":{}}' https://os.acadai.cn/api/openclaw/channels/webhook/feishu)"
echo "=== PROMOTE $SHA -> green DONE ==="
