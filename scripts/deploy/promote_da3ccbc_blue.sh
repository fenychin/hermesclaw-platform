#!/usr/bin/env bash
# Promote: blue da3ccbc -> 活跃色（green 8f04efb 退为回滚色）
# 2026-11-15 Slack 安装就地 Bot Token 修复轮。前提：逐 SHA 批准（§13.7.2）。
# 网关 env 映射：blue→gateway-active.env；green→gateway-standby.env。
set -euo pipefail

APPROVED_BY="${1:-}"
APPROVED_SHA="${2:-}"
CANDIDATE_SHA=da3ccbc
OLD_SHA=8f04efb
OLD_TAG=8f04efb
[ "${CONFIRM_PROMOTE:-}" != "yes" ] && { echo "ABORT: 需 CONFIRM_PROMOTE=yes"; exit 1; }
[ -n "$APPROVED_BY" ] || { echo "ABORT: 缺少 approvedBy"; exit 1; }
[ "$APPROVED_SHA" = "$CANDIDATE_SHA" ] || { echo "ABORT: approvedSha 不匹配"; exit 1; }

REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
GW_BLUE_FILE=/opt/hermesclaw/env/gateway-active.env
GW_GREEN_FILE=/opt/hermesclaw/env/gateway-standby.env
BACKUP_DIR=/opt/hermesclaw/backups
TS=$(date -u +%Y%m%dT%H%M%SZ)
LOG=/opt/hermesclaw/promote-$CANDIDATE_SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== PROMOTE START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }
count_procs() { docker exec "$1" sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0; }

say "0. 预检"
BUILD_LOCK="${BUILD_LOCK_FILE:-/var/lock/hermesclaw-build.lock}"
if command -v flock >/dev/null 2>&1 && ! flock -n "$BUILD_LOCK" true 2>/dev/null; then abort "构建进行中"; fi
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in *'"active": "green"'*|*'"active":"green"'*) ;; *) abort "active 不是 green：$active" ;; esac
candidate=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
old=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$candidate" = "$CANDIDATE_SHA" ] || abort "候选 blue=$candidate"
[ "$old" = "$OLD_SHA" ] || abort "活跃 green=$old"
for port in 3001 3002; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$port/api/health" || true)
  [ "$code" = "200" ] || abort "端口 $port health=$code"
done
[ "$(count_procs hermesclaw-app-blue)" = "0" ] || abort "候选 blue 已有网关"
[ "$(count_procs hermesclaw-app-green)" -ge 1 ] || abort "活跃 green 网关未运行"
[ $(( $(df -Pk / | awk 'NR==2{print $4}') / 1048576 )) -ge 10 ] || abort "磁盘 <10G"
echo "approved=$CANDIDATE_SHA rollback=$OLD_SHA approvedBy=$APPROVED_BY"

say "1. openclaw_state 备份（green）"
mkdir -p "$BACKUP_DIR"
cat > /tmp/oc-state-backup-$CANDIDATE_SHA.js <<'JS'
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/home/hermes/.openclaw/state/openclaw.sqlite");
db.exec(`VACUUM INTO '${process.argv[2]}'`);
db.close();
console.log("BACKUP_OK");
JS
docker cp /tmp/oc-state-backup-$CANDIDATE_SHA.js hermesclaw-app-green:/tmp/oc-state-backup.js
BACKUP_IN_VOLUME="/home/hermes/.openclaw/state/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker exec hermesclaw-app-green node /tmp/oc-state-backup.js "$BACKUP_IN_VOLUME"
BACKUP_HOST="$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker cp "hermesclaw-app-green:$BACKUP_IN_VOLUME" "$BACKUP_HOST"
docker cp hermesclaw-app-green:/home/hermes/.openclaw/openclaw.json "$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.json" || true
[ -s "$BACKUP_HOST" ] || abort "状态备份为空"
echo "state backup: $BACKUP_HOST"

start_green_gateway() {
  docker exec -d hermesclaw-app-green sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
}
rollback_before_cut() {
  echo "ROLLBACK_BEFORE_CUT: $1" >&2
  docker logs hermesclaw-app-blue --tail 60 2>&1 >&2 || true
  printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE_FILE"
  printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN_FILE"
  start_green_gateway
  docker update --restart=unless-stopped hermesclaw-app-green >/dev/null 2>&1 || true
  echo "已恢复 green 网关；公网仍指向 green(3001)。" >&2
  exit 1
}

say "2. 停 green 网关"
docker update --restart=no hermesclaw-app-green >/dev/null 2>&1 || true
docker exec hermesclaw-app-green sh -c 'pkill -9 -f openclaw-gateway 2>/dev/null' || true
for i in $(seq 1 20); do [ "$(count_procs hermesclaw-app-green)" = "0" ] && break; sleep 2; done
[ "$(count_procs hermesclaw-app-green)" = "0" ] || abort "green 网关未停止"

say "3. blue=true 重建"
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_BLUE_FILE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_GREEN_FILE"
cd "$REPO"
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_TAG" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
blue_ok=0
for i in $(seq 1 60); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue healthy after ~$((i*5))s"; blue_ok=1; break; fi
done
[ "$blue_ok" = "1" ] || rollback_before_cut "blue health 未通过"
gw_ok=0
for i in $(seq 1 20); do
  n=$(count_procs hermesclaw-app-blue)
  if [ "${n:-0}" -ge 1 ]; then echo "blue gateway up (attempt $i, procs=$n)"; gw_ok=1; break; fi
  docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
  sleep 6
done
[ "$gw_ok" = "1" ] || rollback_before_cut "blue 网关未启动"

say "4. 切流 → blue(3002)"
cp "$NGINX" "$NGINX.bak-$CANDIDATE_SHA"; cp "$UPSTREAM" "$UPSTREAM.bak-$CANDIDATE_SHA"
grep -qE 'server 127\.0\.0\.1:300[12] max_fails=0;' "$NGINX" || abort "未找到 app_pool primary"
sed -i -E 's|server 127\.0\.0\.1:300[12] max_fails=0;|server 127.0.0.1:3002 max_fails=0;|' "$NGINX"
sed -i -E 's|server 127\.0\.0\.1:300[12]([[:space:]]+)backup;|server 127.0.0.1:3001\1backup;|' "$NGINX"
grep -q 'server 127.0.0.1:3002 max_fails=0;' "$NGINX" || abort "primary 未切到 3002"
grep -Eq 'server 127\.0\.0\.1:3001[[:space:]]+backup;' "$NGINX" || abort "backup 不是 3001"
sed -i '/set \$api_backend "127.0.0.1:3001";/{/preview/!s/3001/3002/}' "$NGINX"
changed=$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:3002";$' "$NGINX" || true)
if [ "${changed:-0}" -lt 2 ]; then
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"
  abort "api 默认块切换不足 2 处，已回滚配置"
fi
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
if ! nginx -t; then
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"
  abort "nginx -t 失败"
fi
nginx -s reload
echo "nginx reloaded -> blue/3002"

say "5. green 回滚网重建（旧镜像 8f04efb；gateway=false）"
docker update --restart=unless-stopped hermesclaw-app-green >/dev/null 2>&1 || true
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_TAG" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
green_ok=0
for i in $(seq 1 48); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$c" = "200" ]; then echo "green rollback healthy after ~$((i*5))s"; green_ok=1; break; fi
done
[ "$green_ok" = "1" ] && echo "green rollback OK" || echo "WARN: green 回滚色不健康；公网仍在 blue"
[ "$(count_procs hermesclaw-app-green)" = "0" ] || echo "WARN: green 出现网关进程"
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$ggw" = "false" ] || abort "回滚 green env 标记=$ggw"

say "6. sidecar → app-blue + 写入活跃状态"
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_TAG" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
printf '{"active":"blue","prev":"green","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' \
  "$CANDIDATE_SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
cp /opt/hermesclaw/active-color /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color

say "7. 公网 + 网关 + 数据链验收"
pub_ver=$(curl -sk --max-time 10 https://os.acadai.cn/api/version)
echo "public version: $(echo "$pub_ver" | head -c 160)"
echo "$pub_ver" | grep -q "\"sha\":\"$CANDIDATE_SHA" || abort "公网版本不是 $CANDIDATE_SHA"
for path in /api/health /api/schedules /api/notification-channels; do
  code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://os.acadai.cn$path" || true)
  echo "public $path = $code"
done
bgw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
ggw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
echo "gateway env: blue=$bgw green=$ggw"
echo "gateway procs: blue=$(count_procs hermesclaw-app-blue) green=$(count_procs hermesclaw-app-green)"
[ "$bgw" = "true" ] && [ "$ggw" = "false" ] || abort "网关归属错误"
[ "$(count_procs hermesclaw-app-blue)" -ge 1 ] || abort "blue 网关未运行"
[ "$(count_procs hermesclaw-app-green)" = "0" ] || abort "green 仍有网关（双写）"
idx=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -A -t -c "SELECT indexname FROM pg_indexes WHERE tablename='CapabilityVersion' AND indexname LIKE '%workspaceId_capabilityId_version%';" | tr -d '[:space:]')
[ "$idx" = "CapabilityVersion_workspaceId_capabilityId_version_key" ] || abort "能力唯一键迁移缺失"
echo "CapabilityVersion workspace unique index OK"
echo "=== PROMOTE $CANDIDATE_SHA DONE（blue 活跃；green 回滚网）==="
