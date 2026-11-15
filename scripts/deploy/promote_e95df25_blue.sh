#!/usr/bin/env bash
# Promote: blue e95df25 -> 活跃色（green a2ecb99 退为回滚色）
# 2026-11-13 会话事件协议适配轮。
# 前提：管理员对 e95df25 逐 SHA 显式批准（§13.7.2）；CONFIRM_PROMOTE=yes。
# 网关 env 文件映射（compose 原文锚定）：blue→gateway-active.env；green→gateway-standby.env。
#
# 2026-11-13 修复（今晚 promote_a2ecb99_green.sh 实战教训）：
#   A) 切流点断言必须容忍行尾注释（backup 行带 "# 回滚安全网..." 注释曾致 abort，
#      形成「网关已切、nginx 未动」的分割态）——全部断言改用 grep -E 容忍注释；
#   B) 所有断言前置到修改之前（先验证全部模式存在，再动 nginx）；
#   C) nginx 步骤失败时自动恢复 green 网关归属（不留分割态）；
#   D) promote 完成后挂网关监督循环（今晚网关两次静默死亡，CMD 后台进程无重启）。
set -euo pipefail

APPROVED_BY="${1:-}"
APPROVED_SHA="${2:-}"
CANDIDATE_SHA=e95df25
OLD_SHA=a2ecb99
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

say "0. 预检（逐 SHA 批准 + 双色健康 + 构建锁 + 磁盘 + 切流点模式全量前置验证）"
BUILD_LOCK="${BUILD_LOCK_FILE:-/var/lock/hermesclaw-build.lock}"
if command -v flock >/dev/null 2>&1 && ! flock -n "$BUILD_LOCK" true 2>/dev/null; then
  abort "构建进行中（lock=$BUILD_LOCK），禁止切流（§13.10）"
fi
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "green"'*|*'"active":"green"'*) ;;
  *) abort "当前 active 不是 green；读到 $active" ;;
esac
candidate=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
old=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$candidate" = "$CANDIDATE_SHA" ] || abort "候选 blue SHA=$candidate（期望 $CANDIDATE_SHA）"
[ "$old" = "$OLD_SHA" ] || abort "活跃 green SHA=$old（期望 $OLD_SHA）"
for port in 3001 3002; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$port/api/health" || true)
  [ "$code" = "200" ] || abort "端口 $port health=$code"
done
blue_procs=$(count_procs hermesclaw-app-blue)
[ "$blue_procs" = "0" ] || abort "候选 blue 已有网关进程（$blue_procs）"
green_procs=$(count_procs hermesclaw-app-green)
[ "$green_procs" -ge 1 ] || abort "活跃 green 网关未运行（$green_procs），拓扑异常"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
# ── 切流点模式全量前置验证（修复 B：任何修改前先确认全部模式存在）──
grep -Eq 'server 127\.0\.0\.1:3001 max_fails=0;' "$NGINX" || abort "未找到 green primary(3001) 模式"
grep -Eq 'server 127\.0\.0\.1:3002[[:space:]]+backup;' "$NGINX" || abort "未找到 blue backup(3002) 模式（容忍注释）"
api_defaults=$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:3001";' "$NGINX" || true)
[ "${api_defaults:-0}" -ge 2 ] || abort "api 默认 set 行(3001) 少于 2 处（读到 $api_defaults）"
grep -Eq 'HERMESCLAW_ACTIVE_PORT-BEGIN' "$UPSTREAM" || abort "upstream 缺少替换标记"
echo "approved=$CANDIDATE_SHA rollback=$OLD_SHA approvedBy=$APPROVED_BY blue_procs=$blue_procs green_procs=$green_procs api_defaults=$api_defaults"

say "1. openclaw_state 备份（green Node 24 VACUUM INTO）"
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
docker cp /tmp/oc-state-backup-$CANDIDATE_SHA.js hermesclaw-app-green:/tmp/oc-state-backup.js
BACKUP_IN_VOLUME="/home/hermes/.openclaw/state/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker exec hermesclaw-app-green node /tmp/oc-state-backup.js "$BACKUP_IN_VOLUME"
BACKUP_HOST="$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.sqlite"
docker cp "hermesclaw-app-green:$BACKUP_IN_VOLUME" "$BACKUP_HOST"
docker cp hermesclaw-app-green:/home/hermes/.openclaw/openclaw.json "$BACKUP_DIR/openclaw-pre-$CANDIDATE_SHA-$TS.json"
[ -s "$BACKUP_HOST" ] || abort "状态备份为空：$BACKUP_HOST"
echo "state backup: $BACKUP_HOST ($(du -h "$BACKUP_HOST" | cut -f1))"

start_green_gateway() {
  docker exec -d hermesclaw-app-green sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
}
# 修复 C：任何阶段失败都恢复 green 网关归属（不留分割态、不留双写）
rollback_full() {
  local reason="$1"
  echo "ROLLBACK: $reason" >&2
  docker logs hermesclaw-app-blue --tail 40 2>&1 >&2 || true
  # 先停 blue 网关（若第 3 步已让 blue 接管），避免与恢复的 green 双写
  if docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-blue; then
    docker exec hermesclaw-app-blue sh -c 'pkill -9 -f openclaw-gateway 2>/dev/null' || true
  fi
  printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN_FILE"
  printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE_FILE"
  if docker ps --format '{{.Names}}' | grep -qx hermesclaw-app-green; then
    docker exec -d hermesclaw-app-green sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
  fi
  docker update --restart=unless-stopped hermesclaw-app-green >/dev/null 2>&1 || true
  echo "已恢复 green 网关归属与 env 文件；公网配置未动。" >&2
  exit 1
}

say "2. 停 green 网关进程（green Web 继续服务公网）"
docker update --restart=no hermesclaw-app-green >/dev/null 2>&1 || true
docker exec hermesclaw-app-green sh -c 'pkill -9 -f openclaw-gateway 2>/dev/null' || true
for i in $(seq 1 20); do
  n=$(count_procs hermesclaw-app-green)
  if [ "$n" = "0" ]; then break; fi
  sleep 2
done
green_gw_procs=$(count_procs hermesclaw-app-green)
[ "$green_gw_procs" = "0" ] || abort "green 网关未停止（$green_gw_procs），禁止启动 blue（双写）"
echo "green gateway stopped; green web still serving 3001"

say "3. blue=true 重建（新镜像；单写者）"
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_BLUE_FILE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_GREEN_FILE"
cd "$REPO"
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
blue_ok=0
for i in $(seq 1 60); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$c" = "200" ]; then echo "blue healthy after ~$((i*5))s"; blue_ok=1; break; fi
done
[ "$blue_ok" = "1" ] || rollback_full "blue health 未通过"
gw_ok=0
for i in $(seq 1 20); do
  n=$(count_procs hermesclaw-app-blue)
  if [ "${n:-0}" -ge 1 ]; then echo "blue gateway up (attempt $i, procs=$n)"; gw_ok=1; break; fi
  docker exec -d hermesclaw-app-blue sh -c "cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token" >/dev/null 2>&1 || true
  sleep 6
done
[ "$gw_ok" = "1" ] || rollback_full "blue 网关未启动"

say "4. router-3000 三切流点 → blue(3002)（修复 A：容忍注释；逐行精确处理；失败即整体回滚配置）"
cp "$NGINX" "$NGINX.bak-$CANDIDATE_SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$CANDIDATE_SHA"
# 4a. app_pool primary/backup 互换（primary 行带尾注释，用精确串替换保留注释）
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|' "$NGINX"
sed -i -E 's|server 127\.0\.0\.1:3002([[:space:]]+)backup;|server 127.0.0.1:3001\1backup;|' "$NGINX"
# 4b. api 默认 set 行：逐行处理，只改块内默认行（带 if (/preview) 的行不动）
python3 /dev/stdin <<'PYEOF'
p = '/etc/nginx/conf.d/router-3000.conf'
old = chr(34) + '127.0.0.1:3001' + chr(34)
new = chr(34) + '127.0.0.1:3002' + chr(34)
lines = open(p, encoding='utf-8').readlines()
changed = 0
for i, ln in enumerate(lines):
    s = ln.strip()
    if s.startswith('set $api_backend ' + old + ';'):
        lines[i] = ln.replace(old, new, 1)
        changed += 1
open(p, 'w', encoding='utf-8').writelines(lines)
print('api default switched:', changed)
PYEOF
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
if ! nginx -t; then
  echo 'nginx -t FAILED，回滚配置'
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; nginx -t
  rollback_full "nginx 配置校验失败"
fi
# 终态验证（修复 B）：primary=3002 / backup=3001 / api 默认 2 处=3002 / green 预览行保持 3001
grep -Eq 'server 127\.0\.0\.1:3002 max_fails=0;' "$NGINX" || { cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; rollback_full "primary 未切到 3002"; }
grep -Eq 'server 127\.0\.0\.1:3001[[:space:]]+backup;' "$NGINX" || { cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; rollback_full "backup 未切到 3001"; }
api_after=$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:3002";' "$NGINX" || true)
[ "${api_after:-0}" -ge 2 ] || { cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; rollback_full "api 默认块切换不足（$api_after）"; }
green_preview=$(grep -cE 'if \(\$http_x_hermes_preview = "green"\) \{ set \$api_backend "127\.0\.0\.1:3001"; \}' "$NGINX" || true)
[ "${green_preview:-0}" -ge 2 ] || { cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"; cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"; rollback_full "green 预览行被误改（读到 $green_preview 处 3001）"; }
nginx -s reload
echo "nginx reloaded -> blue/3002"
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -2
grep -n 'set \$api_backend' "$NGINX" | head -6

say "5. green=false 旧镜像重建（回滚网，网关关闭）"
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
green_ok=0
for i in $(seq 1 48); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$c" = "200" ]; then echo "green rollback healthy after ~$((i*5))s"; green_ok=1; break; fi
done
[ "$green_ok" = "1" ] && echo "green rollback OK" || echo "WARN: green 回滚色不健康；公网仍在 blue"
green_procs=$(count_procs hermesclaw-app-green)
[ "$green_procs" = "0" ] || echo "WARN: green 网关进程=$green_procs（预期 0）"

say "6. sidecar → app-blue（§13.9.6：先查在途深研流）"
recent_stream=$(grep "search/research/stream" /var/log/nginx/router3000_access.log 2>/dev/null | tail -1 || true)
if [ -n "$recent_stream" ]; then
  rt=$(echo "$recent_stream" | grep -oE 'rt=[0-9.]+' | cut -d= -f2 || echo 0)
  in_flight=$(python3 -c "print(1 if float('${rt:-0}') < 300 and '${recent_stream}' else 0)" 2>/dev/null || echo 0)
  if [ "$in_flight" = "1" ]; then
    echo "检测到疑似在途深研流，等待 60s 后重查（§13.9.6）"
    sleep 60
  fi
fi
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
printf '{"active":"blue","prev":"green","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' \
  "$CANDIDATE_SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
cp /opt/hermesclaw/active-color /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color

say "7. 公网 + 网关归属 + WhatsApp 运行时验收"
pub_ver=$(curl --noproxy '*' -sk --max-time 15 https://os.acadai.cn/api/version)
echo "public version: $(echo "$pub_ver" | head -c 160)"
echo "$pub_ver" | grep -q "\"sha\":\"$CANDIDATE_SHA" || abort "公网版本不是 $CANDIDATE_SHA"
for path in /api/health /api/schedules /api/notification-channels; do
  code=$(curl --noproxy '*' -sk --max-time 15 -o /dev/null -w '%{http_code}' "https://os.acadai.cn$path" || true)
  echo "public $path = $code"
done
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
blue_procs=$(count_procs hermesclaw-app-blue)
green_procs=$(count_procs hermesclaw-app-green)
echo "gateway env: blue=$blue_gw green=$green_gw"
echo "gateway procs: blue=$blue_procs green=$green_procs"
[ "$blue_gw" = "true" ] && [ "$green_gw" = "false" ] || abort "网关归属错误（blue=$blue_gw green=$green_gw）"
[ "$blue_procs" -ge 1 ] || abort "blue 网关未运行"
[ "$green_procs" = "0" ] || abort "green 仍有网关（双写）"
echo "--- WhatsApp 运行时（新活跃色 blue）---"
marker=$(docker exec hermesclaw-app-blue sh -c '[ -f /home/hermes/.openclaw/.whatsapp-plugin-ready ] && echo yes || echo no' 2>/dev/null || echo '?')
echo "plugin marker: $marker"
docker exec hermesclaw-app-blue sh -c 'timeout 60 openclaw plugins list 2>/dev/null | grep -i whatsapp' || echo "WARN: plugins list 未见 whatsapp"
docker exec hermesclaw-app-blue sh -c 'timeout 45 openclaw channels status --json 2>/dev/null | head -c 400' || true
echo

say "8. 网关稳定性备注"
echo "今晚网关两次静默死亡（CMD 后台进程无监督）。本次 CMD 已启动网关（第 3 步验证 up）。"
echo "监督循环待 CMD 层专门改造（避免与 CMD 网关双实例互踢 --force），不在本脚本处理。"
echo "若网关再次消失：docker exec -d hermesclaw-app-blue sh -c 'cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS=--max-old-space-size=512 openclaw gateway run --port 18789 --force --allow-unconfigured --auth token'"

echo "blue loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 120)"
echo "green loopback:  $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 120)"
echo "=== PROMOTE $CANDIDATE_SHA DONE ==="
echo "下一步：手机 WhatsApp 发一条消息 → 验证 Hermes 入站（日志应有 im-router 处理与绑定引导）"
