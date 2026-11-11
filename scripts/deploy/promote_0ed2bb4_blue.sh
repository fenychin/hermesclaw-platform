#!/usr/bin/env bash
# Blue-green promote: 0ed2bb4 blue -> active. Per §13.3 step4 + §13.7.2 + §13.12.5.
# ⚠️ 硬门禁：只能在管理员对 0ed2bb4 显式批准后运行，批准人作为第一个参数留痕。
#
# 方向：green(0d91df4) 活跃 → blue(0ed2bb4) 活跃，green 作为回滚安全网。
# 网关单写者交接顺序（与 0d91df4 方向相反，不能照抄）：
#   1) 仅测试 nginx 配置（不 reload）；
#   2) 停掉活跃 green 的 gateway 子进程（HTTP 继续服务，飞书 webhook 不受影响；WhatsApp/TG 短暂停顿）；
#   3) 互换 gateway env（blue=true / green=false）；
#   4) 重建 blue 并带 gateway（此时 nginx 仍指向 green，blue 重建失败不影响公网）；
#   5) blue healthy + gateway 进程就绪后 reload nginx → blue；
#   6) 重建 green 为旧 SHA 回滚色（gateway=false）；
#   7) sidecar 指向 app-blue；写 active-color/deployed.json；公网全链路验证。
set -euo pipefail
SHA=0ed2bb4
OLD_SHA=0d91df4
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_0ed2bb4_blue.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env
GW_ACTIVE=/opt/hermesclaw/env/gateway-active.env
GW_STANDBY=/opt/hermesclaw/env/gateway-standby.env

echo '=== 0. preflight: candidate blue healthy + version prefix + active green old version ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
[ "$code" = "200" ] || { echo "ABORT: blue not healthy ($code)"; exit 1; }
ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
case "$ver" in "$SHA"*) echo "candidate sha=$ver (expect prefix $SHA)" ;; *) echo "ABORT: blue sha=$ver expect prefix=$SHA"; exit 1 ;; esac
gver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
case "$gver" in "$OLD_SHA"*) echo "active green sha=$gver (rollback base)" ;; *) echo "ABORT: green sha=$gver expect prefix=$OLD_SHA"; exit 1 ;; esac
[ -f /opt/hermesclaw/verify-blue.done ] && echo 'verify-blue.done 存在' || echo 'WARN: verify-blue.done 不存在——确认管理员已完成候选验收（§13.7.3）'

echo '=== 1. prepare + test nginx three switch points -> blue(3002)（不 reload）==='
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -4
grep -q 'server 127.0.0.1:3001 max_fails=0;' "$NGINX" || { echo 'ABORT: 未找到 green primary(3001) 切流点'; exit 1; }
grep -q 'server 127.0.0.1:3002 backup;' "$NGINX" || { echo 'ABORT: 未找到 blue backup(3002) 切流点'; exit 1; }
# 只统计/替换「默认行」（行首空格 + set $api_backend），绝不能动 if 预览头行：
#   if ($http_x_hermes_preview = "green") { set $api_backend "127.0.0.1:3001"; }
# 否则回退预览头会被错切到 blue，管理员将无法通过 green 头验收旧色。
api_count=$(grep -c '^ *set \$api_backend "127.0.0.1:3001";' "$NGINX" || true)
[ "$api_count" = "2" ] || { echo "ABORT: 期望 2 个硬编码 API 默认切流点，实际 $api_count"; exit 1; }
cp "$NGINX" "$NGINX.bak-$SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$SHA"
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|; s|server 127.0.0.1:3002 backup;|server 127.0.0.1:3001 backup;|' "$NGINX"
sed -i 's|^\( *\)set \$api_backend "127.0.0.1:3001";|\1set $api_backend "127.0.0.1:3002";|g' "$NGINX"
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -4
grep -n 'set \$api_backend' "$NGINX"
grep -q 'if ($http_x_hermes_preview = "green") { set $api_backend "127.0.0.1:3001"; }' "$NGINX" || { echo 'ABORT: green 预览头被误改'; cp "$NGINX.bak-$SHA" "$NGINX"; cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"; exit 1; }
if ! nginx -t; then
  echo 'nginx -t FAILED, rolling back configs'
  cp "$NGINX.bak-$SHA" "$NGINX"
  cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"
  nginx -t
  exit 1
fi

echo '=== 2. single-writer handoff: stop active green gateway process（HTTP 继续）==='
docker exec hermesclaw-app-green sh -c 'pkill -f "openclaw gateway run" || true' 2>&1 || true
sleep 2
echo "green openclaw procs: $(docker exec hermesclaw-app-green sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)"

echo '=== 3. swap gateway gate env（blue 持网关）==='
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_ACTIVE"   # app-blue
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_STANDBY"  # app-green
echo 'gateway-active.env(blue):';  cat "$GW_ACTIVE"
echo 'gateway-standby.env(green):'; cat "$GW_STANDBY"

echo '=== 4. recreate blue with gateway ON（nginx 仍指向 green，公网不受影响）==='
cd /opt/hermesclaw/repo
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
ok=0
for i in $(seq 1 36); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
if [ "$ok" != "1" ]; then
  echo 'ABORT: blue unhealthy after gateway-on recreate；恢复 green gateway 配置但流量仍走 green'
  printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_ACTIVE"
  printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_STANDBY"
  cp "$NGINX.bak-$SHA" "$NGINX"
  cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"
  nginx -t && nginx -s reload
  docker restart hermesclaw-app-green >/dev/null 2>&1 || true
  docker logs hermesclaw-app-blue --tail 30 2>&1
  exit 1
fi
echo "blue  START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
echo "blue  openclaw procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)"
echo "green openclaw procs: $(docker exec hermesclaw-app-green sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)"

echo '=== 5. reload nginx -> blue(3002)（三切流点）==='
nginx -s reload
echo 'nginx reloaded（三切流点 -> blue/3002）'

echo '=== 6. recreate green as rollback（旧 SHA，网关关闭）==='
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
ok=0
for i in $(seq 1 36); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$c" = "200" ]; then echo "green rollback healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'ABORT: green rollback unhealthy'; docker logs hermesclaw-app-green --tail 30 2>&1; exit 1; }
echo "green rollback version: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 140)"
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-blue|app-green'

echo '=== 7. recreate sidecars -> ACTIVE_APP_HOST=app-blue ==='
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$OLD_SHA IMAGE_TAG_BLUE=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 8. write active-color + deployed.json ==='
printf '{"active":"blue","prev":"green","sha":"%s","promotedAt":"%s"}\n' "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
printf '{"active":"blue","prev":"green","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' "$SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color; cat /opt/hermesclaw/deployed.json

echo '=== 9. public full-chain verification ==='
echo "public /api/version: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public /api/health:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "schedules hdr:       $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules)"
echo "notif-channels hdr:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "feishu webhook (expect 400/401): $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_a94c852691385bb7"},"event":{}}' https://os.acadai.cn/api/openclaw/channels/webhook/feishu)"
echo "=== PROMOTE $SHA -> blue DONE ==="
