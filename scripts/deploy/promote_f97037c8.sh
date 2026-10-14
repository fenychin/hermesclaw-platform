#!/usr/bin/env bash
# Promote f97037c8: candidate green -> active. Per AGENTS.md §13.3.4 + §13.7.2.
# 管理员已在会话中对该 SHA 显式批准（approvedBy=admin-session-20261014）。
# 活跃色 blue(5f0ddf99) 保留为回滚安全网；网关门禁随切流互换（防双 Baileys）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=f97037c8
OLD_SHA=5f0ddf99
TS=$(date +%Y%m%d%H%M%S)

echo '=== 1. backup nginx confs ==='
cp /etc/nginx/conf.d/router-3000.conf "/etc/nginx/conf.d/router-3000.conf.promote-$TS"
cp /etc/nginx/conf.d/hermesclaw-upstream.conf "/etc/nginx/conf.d/hermesclaw-upstream.conf.promote-$TS"

echo '=== 2. swap gateway gate env files (active=green holds gateway) ==='
printf 'START_OPENCLAW_GATEWAY=false\n' > /opt/hermesclaw/env/gateway-active.env
printf 'START_OPENCLAW_GATEWAY=true\n'  > /opt/hermesclaw/env/gateway-standby.env
cat /opt/hermesclaw/env/gateway-active.env /opt/hermesclaw/env/gateway-standby.env

echo '=== 3. recreate green with gateway enabled; wait healthy ==='
cd /opt/hermesclaw/repo
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$OLD_SHA IMAGE_TAG_GREEN=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
ok=0
for i in $(seq 1 24); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo "ABORT: green not healthy"; exit 1; }
v=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o "$SHA" || true)
[ "$v" = "$SHA" ] || { echo "ABORT: green version mismatch"; exit 1; }
docker exec hermesclaw-app-green sh -c 'env | grep START_OPENCLAW_GATEWAY'

echo '=== 4. nginx three switch points -> green(3001) ==='
python3 - << 'PYEOF'
import re
p1 = "/etc/nginx/conf.d/router-3000.conf"
s = open(p1, encoding="utf-8").read()
old_pool = (
    "    server 127.0.0.1:3002 max_fails=0;  # 2026-09-10：禁用失败摘除（建会话本身耗时 4-8s，易被误判）\n"
    "    server 127.0.0.1:3001 backup;       # 2026-10-14：回滚安全网（§13.1 拓扑：primary=活跃色 / backup=回滚色，blue 重建窗口承接）  # 2026-09-10：禁用失败摘除（建会话本身耗时 4-8s，易被误判）"
)
new_pool = (
    "    server 127.0.0.1:3001 max_fails=0;  # 2026-10-14 promote f97037c8：primary=green（禁用失败摘除，2026-09-10）\n"
    "    server 127.0.0.1:3002 backup;       # 回滚安全网：blue=上一稳定版 5f0ddf99"
)
assert s.count(old_pool) == 1, "app_pool block not matched"
s = s.replace(old_pool, new_pool)
old_api = '        set $api_backend "127.0.0.1:3002";\n        if ($http_x_hermes_preview = "blue") { set $api_backend "127.0.0.1:3002"; }'
new_api = '        set $api_backend "127.0.0.1:3001";\n        if ($http_x_hermes_preview = "blue") { set $api_backend "127.0.0.1:3002"; }'
assert s.count(old_api) == 2, f"api_backend defaults not 2: {s.count(old_api)}"
s = s.replace(old_api, new_api)
open(p1, "w", encoding="utf-8").write(s)

p2 = "/etc/nginx/conf.d/hermesclaw-upstream.conf"
s2 = open(p2, encoding="utf-8").read()
old_port = "# HERMESCLAW_ACTIVE_PORT-BEGIN（脚本替换标记）\n    server 127.0.0.1:3002;"
new_port = "# HERMESCLAW_ACTIVE_PORT-BEGIN（脚本替换标记）\n    server 127.0.0.1:3001;"
assert s2.count(old_port) == 1, "ACTIVE_PORT block not matched"
s2 = s2.replace(old_port, new_port)
open(p2, "w", encoding="utf-8").write(s2)
print("NGINX_EDIT_OK")
PYEOF
nginx -t
nginx -s reload
sleep 1
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 100)"
echo "public blue-head(rollback): $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 100)"

echo '=== 5. recreate blue as rollback (gateway off) ==='
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$OLD_SHA IMAGE_TAG_GREEN=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
ok=0
for i in $(seq 1 24); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || echo "WARN: blue rollback net not healthy yet"

echo '=== 6. sidecars -> app-green ==='
IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$OLD_SHA IMAGE_TAG_GREEN=$SHA ACTIVE_APP_HOST=app-green \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate cron research-service vision-ocr-service 2>&1 | tail -3
sleep 3
docker exec docker-cron-1 sh -c 'echo "cron APP_URL: $APP_URL"' 2>/dev/null || true

echo '=== 7. record active-color + deployed.json ==='
printf '{"active": "green", "prev": "blue"}' > /opt/hermesclaw/active-color
python3 - << 'PYEOF'
import json, time
p = "/opt/hermesclaw/deployed.json"
try:
    d = json.load(open(p, encoding="utf-8"))
except Exception:
    d = {}
d.update({
    "sha": "f97037c8",
    "fullSha": "f97037c8824fd62c114882fc4294c5c965da8701",
    "active": "green",
    "prev": "blue",
    "prevSha": "5f0ddf99",
    "image": "hermesclaw-app:f97037c8",
    "approvedBy": "admin-session-20261014",
    "approvedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
})
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("DEPLOYED_JSON_OK")
PYEOF
cat /opt/hermesclaw/deployed.json

echo '=== 8. full-chain verification ==='
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 110)"
echo "public health: $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "schedules(default->green): $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules/templates)"
echo "notif-channels(default->green): $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "blue-head rollback check: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | grep -o "$OLD_SHA" || echo FAIL)"
docker ps --format '{{.Names}} {{.Status}}' | grep -E "app-blue|app-green|cron|research|vision"
echo "=== PROMOTE $SHA DONE — active=green, rollback=blue($OLD_SHA) ==="
