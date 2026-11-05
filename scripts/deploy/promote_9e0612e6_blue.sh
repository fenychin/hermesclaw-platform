#!/usr/bin/env bash
# Blue-green promote: 9e0612e6 blue -> active. Per AGENTS.md §13.3 step4 + §13.7.2 + bluegreen.yml gateway 持有设计。
# ⚠️ 硬门禁：只能在管理员对 9e0612e6 显式批准后运行，批准人作为第一个参数留痕。
#    会话内概括性部署指令不构成批准（§13.7.2 逐版本显式批准原则）。
# 流程（对齐 promote_f97037c8.sh 规范 + router-3000 三切流点）：
#   0. preflight：blue healthy + /api/version=目标 SHA
#   1. 互换 gateway 门禁 env（gateway-active.env=blue 绑定→true；gateway-standby.env=green 绑定→false）
#   2. recreate blue（网关开启，nginx 切流前完成——候选期零公网影响）+ 网关进程验证
#   3. nginx 三切流点 → blue(3002) + hermesclaw-upstream + reload（nginx -t 失败自动回滚配置）
#   4. recreate green 为回滚色（网关关闭，共享卷 Baileys 单写者移交 blue）
#   5. recreate sidecars -> ACTIVE_APP_HOST=app-blue（research-service 保持 OUTBOUND_PROXY 直连覆盖）
#   6. 写 active-color + deployed.json（approvedBy 留痕）
#   7. 公网全链路验证 + 预览头残留检查（§13.8.6）
set -euo pipefail
SHA=9e0612e6
OLD_SHA=c3df63ab
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_9e0612e6_blue.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env
GW_ACTIVE=/opt/hermesclaw/env/gateway-active.env    # blue 绑定文件（命名沿用历史，按色不按状态）
GW_STANDBY=/opt/hermesclaw/env/gateway-standby.env  # green 绑定文件

echo '=== 0. preflight: candidate blue healthy + version ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
if [ "$code" != "200" ]; then echo "ABORT: blue not healthy ($code)"; exit 1; fi
ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
if [ "$ver" != "$SHA" ]; then echo "ABORT: blue sha=$ver expect=$SHA"; exit 1; fi
if [ -f /opt/hermesclaw/verify-blue.done ]; then echo 'verify-blue.done 存在（管理员候选验收已做）'; else echo 'WARN: verify-blue.done 不存在——确认管理员已完成候选色生产验收（§13.7.3）'; fi

echo '=== 1. swap gateway gate env（blue 持网关，green 释放）==='
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_ACTIVE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_STANDBY"
echo 'gateway-active.env(blue):'; cat "$GW_ACTIVE"
echo 'gateway-standby.env(green):'; cat "$GW_STANDBY"

echo '=== 2. recreate blue with gateway ON（切流前完成，候选期零公网影响）==='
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
[ "$ok" = "1" ] || { echo 'ABORT: blue unhealthy after gateway-on recreate'; docker logs hermesclaw-app-blue --tail 20 2>&1; exit 1; }
echo "blue START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
echo "blue gateway procs: $(docker exec hermesclaw-app-blue sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"')"

echo '=== 3. nginx three switch points -> blue(3002) ==='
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
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-blue|app-green'

echo '=== 5. recreate sidecars -> ACTIVE_APP_HOST=app-blue（research-service 保持直连覆盖）==='
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 6. write active-color + deployed.json ==='
printf '{"active": "blue", "prev": "green"}' > /opt/hermesclaw/active-color
if command -v jq >/dev/null 2>&1; then
  ts=$(date +%s)
  tmp=$(mktemp)
  jq --arg ts "$ts" --arg by "$APPROVED_BY" --arg sha "$SHA" --arg old "$OLD_SHA" \
    '.sha = $sha | .active = "blue" | .image = "hermesclaw-app:" + $sha |
     .approvedBy = $by | .approvedSha = $sha | .approvedAt = (now | todate) |
     .lastSwitch = {"color":"blue","target":$sha,"prev":$old,"switchedAt":($ts|tonumber),"approvedBy":$by,"reason":"v3.00.26.00-beta: PPT visual self-check + history hygiene + upstream watchdog + task error persistence (per-version approval in session)"} |
     .switches += [.lastSwitch]' \
    /opt/hermesclaw/deployed.json > "$tmp" && mv "$tmp" /opt/hermesclaw/deployed.json
  echo 'deployed.json updated'
else
  echo 'WARN: jq not found — deployed.json needs manual update'
fi
cat /opt/hermesclaw/active-color

echo '=== 7. public full-chain verify ==='
echo "public no-head:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 120)"
tpl=$(curl -sk --max-time 10 https://os.acadai.cn/api/schedules/templates 2>/dev/null | head -c 80)
echo "public /api/schedules/templates: $tpl"
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' https://os.acadai.cn/api/notification-channels 2>/dev/null || true)
echo "public /api/notification-channels (未登录): HTTP $code（401/403 为正常）"

echo '=== 8. preview residue check（router3000_access.log，§13.8.6）==='
tail -50 /var/log/nginx/router3000_access.log | grep -o 'preview=\[[a-z]*\]' | sort | uniq -c | tail -5 || echo 'no preview hits'

echo "=== PROMOTE $SHA DONE（blue active 持网关；green $OLD_SHA 回滚安全网，网关关闭）==="
