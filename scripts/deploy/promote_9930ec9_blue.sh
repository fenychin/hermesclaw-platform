#!/usr/bin/env bash
# Blue-green promote: 9930ec9 blue -> active. Per AGENTS.md §13.3 step4 + §13.7.2.
# ⚠️ 硬门禁：只能在管理员对 9930ec9 显式批准后运行；批准人作为第一个参数留痕。
#    会话内概括性部署指令不构成批准（§13.7.2 逐版本显式批准原则）。
# 方向 green(旧活跃 4b48364, 3001) -> blue(新活跃 9930ec9, 3002)；三切流点全改。
set -euo pipefail
SHA=9930ec9
OLD_SHA=4b48364
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_9930ec9_blue.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
ENV_FILE=/opt/hermesclaw/env/production.env
COMPOSE_DIR=/opt/hermesclaw/repo/docker
GW_ACTIVE=/opt/hermesclaw/env/gateway-active.env    # 按色绑定：blue
GW_STANDBY=/opt/hermesclaw/env/gateway-standby.env  # 按色绑定：green

echo '=== 0. preflight: candidate blue healthy + version ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
[ "$code" = "200" ] || { echo "ABORT: blue not healthy ($code)"; exit 1; }
ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
case "$ver" in "$SHA"*) echo "candidate sha=$ver (expect prefix $SHA)" ;; *) echo "ABORT: blue sha=$ver expect prefix=$SHA"; exit 1 ;; esac

echo '=== 1. swap gateway gate env（blue 接网关，green 释放）==='
printf 'START_OPENCLAW_GATEWAY=true\n' > "$GW_ACTIVE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_STANDBY"
cat "$GW_ACTIVE" "$GW_STANDBY"

echo '=== 2. 先停旧活跃 green 的网关进程（防双写 Baileys 共享卷），再重建 blue 持网关 ==='
docker exec hermesclaw-app-green pkill -x openclaw 2>/dev/null || true
sleep 3
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
cd "$COMPOSE_DIR"
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker-compose.prod.yml -f docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue --no-deps 2>&1 | tail -2
ok=0
for i in $(seq 1 36); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo 'ABORT: blue unhealthy after gateway-on recreate'; docker logs hermesclaw-app-blue --tail 30 2>&1; exit 1; }
echo "blue START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
echo "blue gateway procs: $(docker exec hermesclaw-app-blue sh -c 'pgrep -x openclaw | wc -l')"

echo '=== 3. nginx 三切流点 -> blue(3002)（switch-upstream.sh v4 原子校验）==='
/opt/hermesclaw/switch-upstream.sh 3002 || { echo 'ABORT: nginx 切流失败，流量仍在 3001'; exit 1; }
nginx -t
nginx -s reload
grep -nE "server 127.0.0.1:300[12]" "$NGINX" | head -4

echo '=== 4. sidecar 指向 app-blue ==='
TAG_BLUE=$SHA; TAG_GREEN=$OLD_SHA
IMAGE_TAG=x IMAGE_TAG_BLUE=$TAG_BLUE IMAGE_TAG_GREEN=$TAG_GREEN ACTIVE_APP_HOST=app-blue ACTIVE_APP_PORT=3000 \
  docker compose -p docker -f docker-compose.prod.yml -f docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d cron research-service vision-ocr-service --no-deps --force-recreate 2>&1 | tail -2
IMAGE_TAG=x IMAGE_TAG_BLUE=$TAG_BLUE IMAGE_TAG_GREEN=$TAG_GREEN \
  docker compose -p docker -f docker-compose.prod.yml -f docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d browser-vnc --no-deps 2>&1 | tail -1

echo '=== 5. 写 active-color + deployed.json（approvedBy 留痕，§13.7.2）==='
python3 - <<PY
import json, datetime, pathlib
pathlib.Path('/opt/hermesclaw/active-color').write_text(json.dumps({
    'active': 'blue', 'prev': 'green', 'sha': '$SHA',
    'approvedBy': '''$APPROVED_BY''', 'promotedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
}))
PY
cat /opt/hermesclaw/active-color

echo '=== 6. 公网全链路验证 ==='
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 160)"
echo "schedules: $(curl -sk --max-time 10 https://os.acadai.cn/api/schedules | head -c 120)"
echo "notification-channels: $(curl -sk --max-time 10 https://os.acadai.cn/api/notification-channels | head -c 120)"
echo "=== PROMOTE $SHA DONE (approvedBy=$APPROVED_BY) ==="
