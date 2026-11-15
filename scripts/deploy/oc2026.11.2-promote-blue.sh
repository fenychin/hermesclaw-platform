#!/usr/bin/env bash
# =============================================================================
# WhatsApp / OpenClaw 2026.11.2 升级轮 —— promote（blue 候选 → 活跃）
#
# ⚠️ 硬门禁（AGENTS.md §13.7.2）：
#   - 必须由管理员对「具体 SHA」显式批准；会话内概括性部署指令不构成批准。
#   - 必须显式传 CONFIRM_PROMOTE=yes，否则脚本拒绝执行。
#   - 本脚本会把 approvedBy + SHA 写入 /opt/hermesclaw/deployed.json 留痕。
#
# 用法：
#   CONFIRM_PROMOTE=yes bash scripts/deploy/oc2026.11.2-promote-blue.sh '<approvedBy>' <approvedSha7>
#
# 关键动作（顺序不可换）：
#   0) 预检候选/回滚色 SHA 不同、候选健康
#   1) openclaw_state 一致性备份（2026.11.2 会前向迁移 SQLite schema）
#   2) 网关归属切换：blue=true / green=false
#   3) 停旧 green 网关 → 用旧镜像重建 green（回滚网，网关关闭）
#   4) 用新镜像重建 blue（网关开启）→ 等 health + 网关进程 + 插件安装
#   5) router-3000 三切流点 → blue(3002)
#   6) sidecar / active-color / deployed.json / 公网全链路
#   7) 打印 WhatsApp 扫码验收步骤
#
# 失败策略：第 4 步（网关起不来）在切流前中止并回滚到 green；切流后失败按
# 文档的人工回滚步骤处理（恢复备份 + 三切流点切回）。
# =============================================================================
set -euo pipefail

APPROVED_BY="${1:-}"
APPROVED_SHA="${2:-}"
if [ "${CONFIRM_PROMOTE:-}" != "yes" ]; then
  echo "ABORT: 必须显式 CONFIRM_PROMOTE=yes（§13.7.2 逐版本批准门禁）"
  echo "usage: CONFIRM_PROMOTE=yes $0 '<approvedBy>' <approvedSha7>"
  exit 1
fi
if [ -z "$APPROVED_BY" ] || [ -z "$APPROVED_SHA" ]; then
  echo "ABORT: 缺少 approvedBy 或 approvedSha7（需与候选版本逐字一致）"
  exit 1
fi

REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
GW_BLUE=/opt/hermesclaw/env/gateway-active.env
GW_GREEN=/opt/hermesclaw/env/gateway-standby.env
BACKUP_DIR=/opt/hermesclaw/backups
TS=$(date -u +%Y%m%dT%H%M%SZ)
VOLUME=docker_openclaw_state

say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say "0. 预检（候选健康 + 逐版本批准一致 + 回滚网不同 SHA）"
# 构建进行中禁止切流：构建/部署叠加会触发整机饥饿并误杀活跃色（§13.10）
BUILD_LOCK="${BUILD_LOCK_FILE:-/var/lock/hermesclaw-build.lock}"
if command -v flock >/dev/null 2>&1 && ! flock -n "$BUILD_LOCK" true 2>/dev/null; then
  abort "检测到进行中的镜像构建（lock=$BUILD_LOCK）；等待构建结束后再 promote（§13.10）"
fi
CANDIDATE_SHA=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
OLD_SHA=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ -n "$CANDIDATE_SHA" ] || abort "无法读取候选 blue 的 SHA"
[ "$CANDIDATE_SHA" = "$APPROVED_SHA" ] || abort "批准 SHA=$APPROVED_SHA 与候选 SHA=$CANDIDATE_SHA 不一致（§13.7.2 必须逐字一致）"
[ -n "$OLD_SHA" ] || abort "无法读取回滚色 green 的 SHA"
[ "$OLD_SHA" != "$CANDIDATE_SHA" ] || abort "双色同 SHA（§13.7.1 禁止）"
for port in 3001 3002; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$port/api/health" || true)
  [ "$code" = "200" ] || abort "端口 $port /api/health=$code（双色必须都健康）"
done
echo "approved=$APPROVED_SHA candidate=$CANDIDATE_SHA rollback=$OLD_SHA approvedBy=$APPROVED_BY"

say "1. openclaw_state 一致性备份（Node 24 VACUUM INTO；迁移前唯一回滚依据）"
mkdir -p "$BACKUP_DIR"
cat > /tmp/oc-state-backup.js <<'JS'
const { DatabaseSync } = require("node:sqlite");
const src = "/home/hermes/.openclaw/state/openclaw.sqlite";
const dest = process.argv[2];
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${dest}'`);
db.close();
console.log("BACKUP_OK " + dest);
JS
docker cp /tmp/oc-state-backup.js hermesclaw-app-blue:/tmp/oc-state-backup.js
BACKUP_IN_VOLUME="/home/hermes/.openclaw/state/openclaw-pre-2026.11.2-$TS.sqlite"
docker exec hermesclaw-app-blue node /tmp/oc-state-backup.js "$BACKUP_IN_VOLUME"
BACKUP_HOST="$BACKUP_DIR/openclaw-pre-2026.11.2-$TS.sqlite"
docker cp "hermesclaw-app-blue:$BACKUP_IN_VOLUME" "$BACKUP_HOST"
docker cp hermesclaw-app-blue:/home/hermes/.openclaw/openclaw.json "$BACKUP_DIR/openclaw-pre-2026.11.2-$TS.json"
[ -s "$BACKUP_HOST" ] || abort "状态备份为空：$BACKUP_HOST"
echo "state backup: $BACKUP_HOST ($(du -h "$BACKUP_HOST" | cut -f1))"
echo "config backup: $BACKUP_DIR/openclaw-pre-2026.11.2-$TS.json"

# 切流前失败：恢复状态备份 + 回滚 green 网关
rollback_before_cut() {
  local reason="$1"
  echo "ROLLBACK_BEFORE_CUT: $reason" >&2
  echo "--- blue 日志尾部 ---" >&2
  docker logs hermesclaw-app-blue --tail 40 2>&1 >&2 || true
  echo "--- 恢复状态备份 ---" >&2
  docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
  docker run --rm \
    -v "$VOLUME":/data \
    -v "$BACKUP_DIR":/backup:ro \
    --entrypoint sh "ghcr.io/fenychin/hermesclaw-app:$OLD_SHA" \
    -c "cp /backup/openclaw-pre-2026.11.2-$TS.sqlite /data/state/openclaw.sqlite"
  printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_GREEN"
  printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE"
  cd "$REPO"
  docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
  docker rm hermesclaw-app-green >/dev/null 2>&1 || true
  IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" \
    docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
    --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
  echo "已恢复 green(旧版) 持网关；公网流量未切换，仍指向 green。" >&2
  exit 1
}

say "2. 网关归属切换（blue 持网关，green 释放；单 Baileys 写者）"
printf 'START_OPENCLAW_GATEWAY=true\n'  > "$GW_BLUE"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_GREEN"
echo "blue:  $(cat "$GW_BLUE")"
echo "green: $(cat "$GW_GREEN")"

say "3. 停旧 green 网关 → 旧镜像重建 green（回滚网，网关关闭）"
docker exec hermesclaw-app-green sh -c 'pkill -x openclaw-gateway 2>/dev/null || pkill -x openclaw 2>/dev/null || true'
sleep 3
cd "$REPO"
docker stop -t 8 hermesclaw-app-green >/dev/null 2>&1 || true
docker rm hermesclaw-app-green >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2
for i in $(seq 1 48); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  [ "$c" = "200" ] && { echo "green rollback healthy after ~$((i*5))s"; break; }
  [ "$i" = "48" ] && abort "green 回滚色重建后不健康"
done

say "4. 新镜像重建 blue（网关开启；触发 state schema 迁移 + 插件安装）"
docker stop -t 8 hermesclaw-app-blue >/dev/null 2>&1 || true
docker rm hermesclaw-app-blue >/dev/null 2>&1 || true
IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2
blue_ok=0
for i in $(seq 1 60); do
  sleep 5
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  [ "$c" = "200" ] && { echo "blue healthy after ~$((i*5))s"; blue_ok=1; break; }
done
[ "$blue_ok" = "1" ] || rollback_before_cut "blue health 未通过"

echo "--- 等待新网关进程（最多 180s）---"
gw_ok=0
for i in $(seq 1 36); do
  sleep 5
  n=$(docker exec hermesclaw-app-blue sh -c 'ps aux 2>/dev/null | grep -c "[o]penclaw"' 2>/dev/null || echo 0)
  if [ "${n:-0}" -ge 1 ]; then echo "gateway process up after ~$((i*5))s (procs=$n)"; gw_ok=1; break; fi
done
if [ "$gw_ok" != "1" ]; then
  docker logs hermesclaw-app-blue --tail 60 2>&1 || true
  rollback_before_cut "新网关进程未启动（疑似 state 迁移失败）"
fi

echo "--- 等待 WhatsApp 插件安装 marker（最多 300s；失败只告警不阻断）---"
plugin_ok=0
for i in $(seq 1 60); do
  if docker exec hermesclaw-app-blue test -f /home/hermes/.openclaw/.whatsapp-plugin-ready 2>/dev/null; then
    echo "plugin marker ready after ~$((i*5))s"; plugin_ok=1; break
  fi
  sleep 5
done
if [ "$plugin_ok" != "1" ]; then
  echo "WARN: WhatsApp 插件 marker 未出现（网络/ClawHub 可能不可达）。"
  echo "      应用仍可服务；稍后手动执行："
  echo "      docker exec hermesclaw-app-blue sh -c 'NPM_CONFIG_REGISTRY=https://registry.npmmirror.com timeout 300 openclaw plugins install @openclaw/whatsapp@2026.11.2 && touch /home/hermes/.openclaw/.whatsapp-plugin-ready'"
fi
echo "blue START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "blue version: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version | head -c 140)"

say "5. router-3000 三切流点 → blue(3002)"
cp "$NGINX" "$NGINX.bak-$CANDIDATE_SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$CANDIDATE_SHA"
grep -q 'server 127.0.0.1:3001 max_fails=0;' "$NGINX" || abort "未找到 green primary(3001) 切流点，拓扑与预期不符"
grep -q 'server 127.0.0.1:3002 backup;' "$NGINX" || abort "未找到 blue backup(3002) 切流点，拓扑与预期不符"
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|; s|server 127.0.0.1:3002 backup;|server 127.0.0.1:3001 backup;|' "$NGINX"
# 只改每个 /api/ 块内的第一条默认 set（预览 if 块保持不变）
# Python 3.6 不支持零宽 lookahead 的 re.split；改用按行 sed：
# 只改「非 preview」的默认 set 行（preview if 行保留旧色回退端口）。
sed -i '/set \$api_backend "127.0.0.1:3001";/{/preview/!s/3001/3002/}' "$NGINX"
changed=$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:3002";$' "$NGINX" || true)
echo "api_backend default switched in ${changed:-0} location block(s)"
if [ "${changed:-0}" -lt 2 ]; then
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"
  cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"
  abort "router 的 api 默认块切换不足 2 处，已回滚配置且未 reload；公网仍走 green"
fi
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
if ! nginx -t; then
  echo 'nginx -t FAILED，回滚配置'
  cp "$NGINX.bak-$CANDIDATE_SHA" "$NGINX"
  cp "$UPSTREAM.bak-$CANDIDATE_SHA" "$UPSTREAM"
  nginx -t
  abort "nginx 配置校验失败，未 reload；公网仍走 green"
fi
nginx -s reload
echo 'nginx reloaded（app_pool + 两个 /api 默认 location → blue/3002）'
grep -n 'server 127.0.0.1:300[12]' "$NGINX" | head -2
grep -n 'set \$api_backend' "$NGINX" | head -6

say "6. sidecar → app-blue + active-color / deployed.json"
OUTBOUND_PROXY='' ACTIVE_APP_HOST=app-blue IMAGE_TAG="$CANDIDATE_SHA" IMAGE_TAG_BLUE="$CANDIDATE_SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
printf '{"active":"blue","prev":"green","sha":"%s","approvedBy":"%s","promotedAt":"%s"}\n' \
  "$CANDIDATE_SHA" "$APPROVED_BY" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/active-color
cp /opt/hermesclaw/active-color /opt/hermesclaw/deployed.json
cat /opt/hermesclaw/active-color

say "7. 公网全链路（§13.3 step4 + §13.8.6 预览头残留）"
echo "public /api/version:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 160)"
echo "public /api/health:    $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/health)"
echo "public /api/schedules: $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/schedules)"
echo "public /api/notification-channels: $(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "green loopback (rollback): $(curl -s --max-time 8 http://127.0.0.1:3001/api/version | head -c 120)"
echo "--- 预览头残留检查 ---"
tail -50 /var/log/nginx/router3000_access.log 2>/dev/null | grep -oE 'preview=\[[a-z]*\]' | sort | uniq -c || echo '无预览头流量'

say "8. WhatsApp 运行时就绪检查（扫码前）"
docker exec hermesclaw-app-blue sh -c 'timeout 60 openclaw plugins list 2>/dev/null | grep -i whatsapp || true' || true
docker exec hermesclaw-app-blue sh -c 'timeout 30 openclaw channels status --json 2>/dev/null | head -c 500 || true' || true

cat <<EOF

=============================================================================
PROMOTE $CANDIDATE_SHA -> blue DONE（approvedBy=$APPROVED_BY）
=============================================================================
下一步（管理员，新活跃色）：
  1) 打开 https://os.acadai.cn/settings/im-channels
  2) 点 WhatsApp → 手机扫码（WhatsApp → 设置 → 已链接的设备 → 链接设备）
  3) 页面应显示「WhatsApp 已连接 (+86…)」
  4) 用另一台手机给该号发一条私聊，确认入站回复；再解绑一次验证可重新扫码

回滚（任一步失败）：
  - 停止 blue：docker stop -t 8 hermesclaw-app-blue
  - 恢复状态：docker run --rm -v $VOLUME:/data -v $BACKUP_DIR:/backup:ro \\
      --entrypoint sh ghcr.io/fenychin/hermesclaw-app:$OLD_SHA \\
      -c 'cp /backup/openclaw-pre-2026.11.2-$TS.sqlite /data/state/openclaw.sqlite'
  - 网关归属：printf 'START_OPENCLAW_GATEWAY=true\\n' > $GW_GREEN;
              printf 'START_OPENCLAW_GATEWAY=false\\n' > $GW_BLUE
  - 重建 green(旧镜像) + blue(新镜像，网关关闭)
  - 三切流点切回 green(3001)：cp $NGINX.bak-$CANDIDATE_SHA $NGINX && nginx -t && nginx -s reload
  - sidecar ACTIVE_APP_HOST=app-green；active-color 切回 green
=============================================================================
EOF
