#!/usr/bin/env bash
# Blue-green promote: fc0cd321 green -> active. Per AGENTS.md §13.3 step4 + §13.7.2 + bluegreen.yml gateway 持有设计。
# ⚠️ 硬门禁：只能在管理员对 fc0cd321 显式批准后运行，批准人作为第一个参数留痕。
#    会话内概括性部署指令不构成批准（§13.7.2 逐版本显式批准原则）。
# 流程（对齐 promote_2bee791e_blue.sh 规范 + router-3000 三切流点，方向 blue->green）：
#   0. preflight：green healthy + /api/version=目标 SHA + verify gate
#   1. 互换 gateway 门禁 env（green 绑定文件=网关持有→true；blue 绑定文件→false）
#   2. recreate green（网关开启，nginx 切流前完成——候选期零公网影响）+ 网关进程验证
#   3. nginx 三切流点 → green(3001) + hermesclaw-upstream + reload（nginx -t 失败自动回滚配置）
#   4. recreate blue 为回滚色（网关关闭，共享卷 Baileys 单写者移交 green）
#   5. recreate sidecars -> ACTIVE_APP_HOST=app-green（research-service 保持 OUTBOUND_PROXY 直连覆盖）
#   6. 写 active-color + deployed.json（approvedBy 留痕）
#   7. 公网全链路验证 + 预览头残留检查（§13.8.6）
set -euo pipefail
SHA=fc0cd321
OLD_SHA=2bee791e
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_fc0cd321_green.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env
GW_BLUE=/opt/hermesclaw/env/gateway-active.env    # blue 绑定文件（命名沿用历史，按色不按状态）
GW_GREEN=/opt/hermesclaw/env/gateway-standby.env  # green 绑定文件

echo '=== 0. preflight: candidate green healthy + version + gate ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
if [ "$code" != "200" ]; then echo "ABORT: green not healthy ($code)"; exit 1; fi
ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
if [ "$ver" != "$SHA" ]; then echo "ABORT: green sha=$ver expect=$SHA"; exit 1; fi
if [ -f /opt/hermesclaw/verify-green.done ]; then echo 'verify-green.done 存在（管理员候选验收已做）'; else echo 'WARN: verify-green.done 不存在——确认管理员已完成候选色生产验收（§13.7.3）'; fi

echo '=== 1. swap gateway gate env（green 持网关，blue 释放；按色绑定，文件名为历史命名）==='
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE"
echo 'gateway-standby.env(green):'; cat "$GW_GREEN"
echo 'gateway-active.env(blue):';   cat "$GW_BLUE"

echo '=== 2. recreate green with gateway ON（切流前完成，候选期零公网影响）==='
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
[ "$ok" = "1" ] || { echo 'ABORT: green unhealthy after gateway-on recreate'; docker logs hermesclaw-app-green --tail 20 2>&1; exit 1; }
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY)"
echo "green gateway procs: $(docker exec hermesclaw-app-green sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"')"

echo '=== 3. nginx three switch points -> green(3001)（当前活跃 blue：primary=3002 backup=3001）==='
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -4
grep -q 'server 127.0.0.1:3002 max_fails=0;' "$NGINX" || { echo 'ABORT: 未找到 blue primary(3002) 切流点，拓扑与预期不符'; exit 1; }
grep -q 'server 127.0.0.1:3001 backup;' "$NGINX" || { echo 'ABORT: 未找到 green backup(3001) 切流点，拓扑与预期不符'; exit 1; }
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
echo 'nginx reloaded（三切流点全部 -> green/3001）'

echo '=== 4. recreate blue as rollback（网关关闭）==='
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-blue|app-green'

echo '=== 5. recreate sidecars -> ACTIVE_APP_HOST=app-green（research-service 保持直连覆盖）==='
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-green IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 6. write active-color + deployed.json ==='
printf '{"active":"green","prev":"blue","sha":"%s","promotedAt":"%s"}\n' "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
printf '{"active":"green","prev":"blue","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' "$SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color; cat /opt/hermesclaw/deployed.json

echo '=== 7. public full-chain verification（§13.3 step4 + §13.8.6 预览头残留检查）==='
echo "public /api/version: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public /api/health:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "schedules hdr:       $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules)"
echo "notif-channels hdr:  $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "--- 预览头残留检查（最近 preview=[...] 条目应为空或仅本次验收）---"
tail -50 /var/log/nginx/router3000_access.log 2>/dev/null | grep -oE 'preview=\[[a-z]*\]' | sort | uniq -c || echo '无预览头流量'
echo "=== PROMOTE $SHA -> green DONE ==="
