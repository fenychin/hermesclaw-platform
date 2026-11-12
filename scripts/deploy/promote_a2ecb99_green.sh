#!/usr/bin/env bash
# Promote: green a2ecb99 -> 活跃色（blue 7c244bda 退为回滚色）
# 2026-11-12 WhatsApp 出站链路修复轮（green 变体）。
# 前提：管理员对 a2ecb99 逐 SHA 显式批准（§13.7.2）；CONFIRM_PROMOTE=yes。
# 网关 env 文件映射（compose 原文锚定）：blue→gateway-active.env；green→gateway-standby.env。
set -euo pipefail

APPROVED_BY="${1:-}"
APPROVED_SHA="${2:-}"
CANDIDATE_SHA=a2ecb99
OLD_SHA=7c244bd
OLD_TAG=7c244bda
if [ "${CONFIRM_PROMOTE:-}" != "yes" ]; then
  echo "ABORT: 必须显式 CONFIRM_PROMOTE=yes（§13.7.2）"; exit 1
fi
[ -n "$APPROVED_BY" ] || { echo "ABORT: 缺少 approvedBy"; exit 1; }
[ "$APPROVED_SHA" = "$CANDIDATE_SHA" ] || { echo "ABORT: approvedSha=$APPROVED_SHA != $CANDIDATE_SHA"; exit 1; }

REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
GW_BLUE_FILE=/opt/hermesclaw/env/gateway-active.env    # compose 锚定：blue 读此文件
GW_GREEN_FILE=/opt/hermesclaw/env/gateway-standby.env  # compose 锚定：green 读此文件
BACKUP_DIR=/opt/hermesclaw/backups
TS=$(date -u +%Y%m%dT%H%M%SZ)
LOG=/opt/hermesclaw/promote-$CANDIDATE_SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== PROMOTE START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }
count_procs() {
  docker exec "$1" sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0
}

say "0. 预检（逐 SHA 批准 + 双色健康 + 构建锁 + 磁盘）"
BUILD_LOCK="${BUILD_LOCK_FILE:-/var/lock/hermesclaw-build.lock}"
if command -v flock >/dev/null 2>&1 && ! flock -n "$BUILD_LOCK" true 2>/dev/null; then
  abort "构建进行中（lock=$BUILD_LOCK），禁止切流（§13.10）"
fi
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "blue"'*|*'"active":"blue"'*) ;;
  *) abort "当前 active 不是 blue；读到 $active" ;;
esac
candidate=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
old=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$candidate" = "$CANDIDATE_SHA" ] || abort "候选 green SHA=$candidate（期望 $CANDIDATE_SHA）"
[ "$old" = "$OLD_SHA" ] || abort "活跃 blue SHA=$old（期望 $OLD_SHA）"
for port in 3001 3002; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$port/api/health" || true)
  [ "$code" = "200" ] || abort "端口 $port health=$code"
done
green_procs=$(count_procs hermesclaw-app-green)
[ "$green_procs" = "0" ] || abort "候选 green 已有网关进程（$green_procs）"
blue_procs=$(count_procs hermesclaw-app-blue)
[ "$blue_procs" -ge 1 ] || abort "活跃 blue 网关未运行（$blue_procs），拓扑异常"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "approved=$CANDIDATE_SHA rollback=$OLD_SHA approvedBy=$APPROVED_BY green_procs=$green_procs blue_procs=$blue_procs"

say "1. openclaw_state 备份（blue Node 24 VACUUM INTO）"
mkdir -p "$BACKUP_DIR"
cat > /tmp/oc-state-backup-$CANDIDATE_SHA.js <<'JS'
const { DatabaseSync } = require("node:sqlite");
const src = "/home/hermes/.openclaw/state/openclaw.sqlite";
const dest = process.argv[2];
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${dest}'`);
db.close();
console.log("BACKUP_OK " + dest);
JS
docker cp /tmp/oc-state-backup-$CANDIDATE_SHA.js hermesclaw-app-blue:/tmp/oc-state-backup.js
BACKUP_IN_VOLUME="/home/hermes/.openclaw/state/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker exec hermesclaw-app-blue node /tmp/oc-state-backup.js "$BACKUP_IN_VOLUME"
BACKUP_HOST="$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker cp "hermesclaw-app-blue:$BACKUP_IN_VOLUME" "$BACKUP_HOST"
docker cp hermesclaw-app-blue:/home/hermes/.openclaw/openclaw.json "$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.json"
[ -s "$BACKUP_HOST" ] || abort "状态备份为空：$BACKUP_HOST"
echo "state backup: $BACKUP_HOST ($(du -h "$BACKUP_HOST" | cut -f1))"

start_blue_gateway() {
  docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
}
rollback_before_cut() {
  local reason="$1"
  echo "ROLLBACK_BEFORE_CUT: $reason" >&2
  docker logs hermesclaw-app-green --tail 60 2>&1 >&2 || true
  printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_BLUE_FILE"
  printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_GREEN_FILE"
  start_blue_gateway
  docker update --restart=unless-stopped hermesclaw-app-blue >/dev/null 2>&1 || true
  echo "已恢复 blue 网关；公网仍指向 blue(3002)。" >&2
  exit 1
}

say "2. 停 blue 网关进程（blue Web 继续服务公网）"
docker update --restart=no hermesclaw-app-blue >/dev/null 2>&1 || true
docker exec hermesclaw-app-blue sh -c 'pkill -9 -f openclaw-gateway 2>/dev/null' || true
for i in $(seq 1 20); do
  n=$(count_procs hermesclaw-app-blue)
  if [ "$n" = "0" ]; then break; fi
  sleep 2
done
blue_gw_procs=$(count_procs hermesclaw-app-blue)
[ "$blue_gw_procs" = "0" ] || abort "blue 网关未停止（$blue_gw_procs），禁止启动 green（双写）"
echo "blue gateway stopped; blue web still serving 3002"

say "3. green=true 重建（新镜像；单写者）"
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN_FILE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE_FILE"
cd "$REPO"
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$OLD_TAG" IMAGE_TAG_GREEN="$CANDIDATE_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
green_ok=0
for i in $(seq 1 60); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$c" = "200" ]; then echo "green healthy after ~$((i*5))s"; green_ok=1; break; fi
done
[ "$green_ok" = "1" ] || rollback_before_cut "green health 未通过"
gw_ok=0
for i in $(seq 1 20); do
  n=$(count_procs hermesclaw-app-green)
  if [ "${n:-0}" -ge 1 ]; then echo "green gateway up (attempt $i, procs=$n)"; gw_ok=1; break; fi
  echo "green gateway not up yet (attempt $i); retry after lock cooldown"
  docker exec -d hermesclaw-app-green sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
  sleep 6
done
[ "$gw_ok" = "1" ] || rollback_before_cut "green 网关未启动"

say "4. router-3000 三切流点 → green(3001)（§13.9.6 动态断言）"
cp "$NGINX" "$NGINX.bak-$CANDIDATE_SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$CANDIDATE_SHA"
grep -q 'server 127.0.0.1:3002 max_fails=0;' "$NGINX" || abort "未找到 blue primary(3002)"
backup_line=$(grep -E 'server 127\.0\.0\.1:300[12] backup;' "$NGINX" | head -1 || true)
[ -n "$backup_line" ] || abort "未找到 app_pool backup 行"
echo "app_pool backup = $backup_line"
echo "$backup_line" | grep -q '3001' || abort "backup 不是 3001，拓扑与预期不符（§13.9.6）"
sed -i 's|server 127.0.0.1:3002 max_fails=0;|server 127.0.0.1:3001 max_fails=0;|' "$NGINX"
grep -q 'server 127.0.0.1:3001 max_fails=0;' "$NGINX" || abort "app_pool primary 未切到 3001"
grep -q 'server 127.0.0.1:3002 backup;' "$NGINX" || abort "app_pool backup 不是 3002"
sed -i '/set \$api_backend "127.0.0.1:3002";/{/preview/!s/3002/3001/}' "$NGINX"
changed=$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:3001";$' "$NGINX" || true)
echo "api_backend default switched in ${changed:-0} block(s)"
if [ "${changed:-0}" -lt 2 ]; then
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"
  abort "api 默认块切换不足 2 处，已回滚配置且未 reload"
fi
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3002|127.0.0.1:3001|' "$UPSTREAM"
if ! nginx -t; then
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; nginx -t
  abort "nginx -t 失败，未 reload"
fi
nginx -s reload
echo "nginx reloaded -> green/3001"

say "5. blue=false 旧镜像重建（回滚网，网关关闭）"
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$OLD_TAG" IMAGE_TAG_GREEN="$CANDIDATE_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
blue_ok=0
for i in $(seq 1 48); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue rollback healthy after ~$((i*5))s"; blue_ok=1; break; fi
done
[ "$blue_ok" = "1" ] && echo "blue rollback OK" || echo "WARN: blue 回滚色不健康；公网仍在 green"
blue_procs=$(count_procs hermesclaw-app-blue)
[ "$blue_procs" = "0" ] || echo "WARN: blue 网关进程=$blue_procs（预期 0）"

say "6. sidecar → app-green（§13.9.6：与切流不同窗；先查在途深研流）"
recent_stream=$(grep "search/research/stream" /var/log/nginx/router3000_access.log 2>/dev/null | tail -1 || true)
if [ -n "$recent_stream" ]; then
  echo "最近一条深研流日志: $recent_stream"
  rt=$(echo "$recent_stream" | grep -oE 'rt=[0-9.]+' | cut -d= -f2 || echo 0)
  in_flight=$(python3 -c "print(1 if float('${rt:-0}') < 300 and '${recent_stream}' else 0)" 2>/dev/null || echo 0)
  if [ "$in_flight" = "1" ]; then
    echo "检测到疑似在途深研流，等待 60s 后重查（§13.9.6）"
    sleep 60
  fi
fi
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-green IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$OLD_TAG" IMAGE_TAG_GREEN="$CANDIDATE_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
printf '{"active":"green","prev":"blue","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' \
  "$CANDIDATE_SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
cp /opt/hermesclaw/active-color /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color

say "7. 公网 + 网关归属 + WhatsApp 运行时验收"
pub_ver=$(curl -sk --max-time 10 https://os.acadai.cn/api/version)
echo "public version: $(echo "$pub_ver" | head -c 160)"
echo "$pub_ver" | grep -q "\"sha\":\"$CANDIDATE_SHA" || abort "公网版本不是 $CANDIDATE_SHA"
for path in /api/health /api/schedules /api/notification-channels; do
  code=$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://os.acadai.cn$path" || true)
  echo "public $path = $code"
done
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
green_procs=$(count_procs hermesclaw-app-green)
blue_procs=$(count_procs hermesclaw-app-blue)
echo "gateway env: green=$green_gw blue=$blue_gw"
echo "gateway procs: green=$green_procs blue=$blue_procs"
[ "$green_gw" = "true" ] && [ "$blue_gw" = "false" ] || abort "网关归属错误（green=$green_gw blue=$blue_gw）"
[ "$green_procs" -ge 1 ] || abort "green 网关未运行"
[ "$blue_procs" = "0" ] || abort "blue 仍有网关（双写）"
echo "--- WhatsApp 运行时（新活跃色 green）---"
marker=$(docker exec hermesclaw-app-green sh -c '[ -f /home/hermes/.openclaw/.whatsapp-plugin-ready ] && echo yes || echo no' 2>/dev/null || echo '?')
echo "plugin marker: $marker"
docker exec hermesclaw-app-green sh -c 'timeout 60 openclaw plugins list 2>/dev/null | grep -i whatsapp' || echo "WARN: plugins list 未见 whatsapp（网络问题时可手动补装）"
docker exec hermesclaw-app-green sh -c 'timeout 45 openclaw channels status --json 2>/dev/null | head -c 600' || true
echo
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 120)"
echo "blue loopback:  $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 120)"
echo "=== PROMOTE $CANDIDATE_SHA DONE ==="
echo "下一步：/settings/im-channels → WhatsApp → 发送测试消息；手机发 /bind 完成用户绑定。"
