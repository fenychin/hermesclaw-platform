#!/usr/bin/env bash
# Blue-green promote: 8cd7f7c blue -> active. Per AGENTS.md §13.3 step4 + §13.7.2 + bluegreen.yml gateway 持有设计。
# ⚠️ 硬门禁：只能在管理员对 8cd7f7c 显式批准后运行，批准人作为第一个参数留痕。
#    会话内概括性部署指令不构成批准（§13.7.2 逐版本显式批准原则）。
# 方向 green(旧活跃) -> blue(新活跃)；流程对齐 promote_fc0cd321_green.sh（反向）。
set -euo pipefail
SHA=8cd7f7c
OLD_SHA=fc0cd321
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_8cd7f7c_blue.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env
GW_BLUE=/opt/hermesclaw/env/gateway-active.env    # blue 绑定文件（命名沿用历史，按色不按状态）
GW_GREEN=/opt/hermesclaw/env/gateway-standby.env  # green 绑定文件

echo '=== 0. preflight: candidate blue healthy + version + gate ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
if [ "$code" != "200" ]; then echo "ABORT: blue not healthy ($code)"; exit 1; fi
ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
case "$ver" in "$SHA"*) echo "candidate sha=$ver (expect prefix $SHA)" ;; *) echo "ABORT: blue sha=$ver expect prefix=$SHA"; exit 1 ;; esac
if [ -f /opt/hermesclaw/verify-blue.done ]; then echo 'verify-blue.done 存在（管理员候选验收已做）'; else echo 'WARN: verify-blue.done 不存在——确认管理员已完成候选色生产验收（§13.7.3）'; fi

echo '=== 1. swap gateway gate env（blue 持网关，green 释放；按色绑定，文件名为历史命名）==='
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_BLUE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_GREEN"
echo 'gateway-active.env(blue):';  cat "$GW_BLUE"
echo 'gateway-standby.env(green):'; cat "$GW_GREEN"

echo '=== 2. recreate blue with gateway ON（切流前完成，候选期零公网影响）==='
cd /opt/hermesclaw/repo
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$OLD_SHA IMAGE_TAG_BLUE=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
ok=0
for i in $(seq 1 36); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'ABORT: blue unhealthy after gateway-on recreate'; docker logs hermesclaw-app-blue --tail 20 2>&1; exit 1; }
echo "blue START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
echo "blue gateway procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"')"

echo '=== 3. nginx three switch points -> blue(3002)（当前活跃 green：primary=3001 backup=3002）==='
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -4
grep -q 'server 127.0.0.1:3001 max_fails=0;' "$NGINX" || { echo 'ABORT: 未找到 green primary(3001) 切流点，拓扑与预期不符'; exit 1; }
grep -q 'server 127.0.0.1:3002 backup;' "$NGINX" || { echo 'ABORT: 未找到 blue backup(3002) 切流点，拓扑与预期不符'; exit 1; }
cp "$NGINX" "$NGINX.bak-$SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$SHA"
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|; s|server 127.0.0.1:3002 backup;|server 127.0.0.1:3001 backup;|' "$NGINX"
sed -i 's|^\( *\)set \$api_backend "127.0.0.1:3001";|\1set $api_backend "127.0.0.1:3002";|' "$NGINX"
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
if ! nginx -t; then
  echo 'nginx -t FAILED, rolling back configs'
  cp "$NGINX.bak-$SHA" "$NGINX"
  cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"
  nginx -t
  exit 1
fi
nginx -s reload
echo 'nginx reloaded（三切流点全部 -> blue/3002）'

echo '=== 4. recreate green as rollback（网关关闭）==='
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$OLD_SHA IMAGE_TAG_BLUE=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-blue|app-green'

echo '=== 5. recreate sidecars -> ACTIVE_APP_HOST=app-blue（research-service 保持直连覆盖）==='
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$OLD_SHA IMAGE_TAG_BLUE=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 6. write active-color + deployed.json ==='
printf '{"active":"blue","prev":"green","sha":"%s","promotedAt":"%s"}\n' "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
printf '{"active":"blue","prev":"green","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' "$SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color; cat /opt/hermesclaw/deployed.json

echo '=== 7. public full-chain verification（§13.3 step4 + §13.8.6 预览头残留检查）==='
echo "public /api/version: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 140)"
echo "public /api/health:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "schedules hdr:       $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules)"
echo "notif-channels hdr:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "feishu webhook (expect 400/401, NOT 409): $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_a94c852691385bb7"},"event":{}}' https://os.acadai.cn/api/openclaw/channels/webhook/feishu)"
echo "--- 预览头残留检查（最近 preview=[...] 条目）---"
tail -50 /var/log/nginx/router3000_access.log 2>/dev/null | grep -oE 'preview=\[[a-z]*\]' | sort | uniq -c || echo '无预览头流量'
echo "=== PROMOTE $SHA -> blue DONE ==="
