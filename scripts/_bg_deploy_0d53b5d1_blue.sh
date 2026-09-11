#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 蓝绿升级部署：0d53b5d1（累加式登录态 + 僵尸锁误杀修复）→ 候选色 blue → promote 上线普通用户
#
# 严格遵循 AGENTS.md 第十三章（生产部署与蓝绿运维硬约束）：
#   §13.1/§13.2  拓扑与端口铁律：容器只绑 loopback（blue=3002 / green=3001），
#                公网 3000 由本机 Nginx router-3000.conf 承接；promote = 三切流点全改。
#   §13.3.2      候选色用 stop-then-up（docker stop -t 5 + rm + up），禁用 --force-recreate。
#   §13.3.3      健康检查 + 容器内 /api/version == 目标 SHA + loopback 端口冒烟。
#   §13.3.4      promote：switch-upstream.sh 三切流点 + hermesclaw-upstream.conf +
#                recreate sidecar（cron / research-service / vision-ocr-service）注入
#                ACTIVE_APP_HOST + 写 active-color 与 deployed.json + 公网全链路验证。
#   §13.5        部署前逐条核查（活跃色与 upstream 一致、端口绑定、SHA 一致…）。
#   §13.7.1      单一候选色：候选=blue(新 SHA)，活跃=green(上一稳定 SHA)，两者 SHA 必须不同。
#   §13.7.2      管理员批准：本次由管理员（frankfeny）在会话中显式批准上线普通用户。
#   §13.7.3      验收前置：候选色健康 + 版本正确 + 功能回归（探针）+ 活跃色保留为回滚网。
#
# 刻意不做的事：
#   - 不 recreate browser-vnc：它不依赖 ACTIVE_APP_HOST，且重建会清空共享容器 Cookie
#     并重启 Chromium，等于把"恢复上次页面/登录记忆"的现场抹掉（本次修复的对象）。
#   - 不 stop 旧色 green(8a5c2986)：保留为回滚安全网（§13.3.5）。
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

SHA=0d53b5d1
TARGET_COLOR=blue
TARGET_PORT=3002
OTHER_COLOR=green
OTHER_PORT=3001
ENV_FILE=/opt/hermesclaw/env/production.env
REPO=/opt/hermesclaw/repo
APPROVED_BY=frankfeny
COMPOSE=(docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml --env-file "$ENV_FILE")

log() { echo "[$(date '+%F %T')] $*"; }
hr()  { echo; echo "===== $* ====="; }

hr "§13.5-(1) 前置：无并发构建"
if pgrep -f 'docker [b]uild' >/dev/null 2>&1; then
  echo '❌ 仍有构建在运行，禁止部署'; exit 1
fi
log '无并发构建'

hr "§13.5-(2) 目标镜像存在"
if ! docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1; then
  echo "❌ 镜像 ghcr.io/fenychin/hermesclaw-app:$SHA 不存在"; exit 1
fi
log "镜像存在"

hr "§13.3-1 镜像能力闸门（含「恢复上次页面」4 项断言）"
if ! bash /root/verify-image-features.sh "ghcr.io/fenychin/hermesclaw-app:$SHA"; then
  echo '❌ 镜像能力闸门未通过，禁止部署（活跃色未受影响）'; exit 1
fi

hr "§13.5-(3) 当前活跃色声明 vs Nginx 实际（必须一致）"
ACTIVE_DECL=$(jq -r .active /opt/hermesclaw/active-color)
NGINX_PRIMARY=$(grep -oE 'server 127\.0\.0\.1:300[0-9]' /etc/nginx/conf.d/router-3000.conf | head -1 | grep -oE '300[0-9]')
log "active-color=$ACTIVE_DECL  nginx app_pool primary=$NGINX_PRIMARY"
if [ "$ACTIVE_DECL" = "$OTHER_COLOR" ] && [ "$NGINX_PRIMARY" != "$OTHER_PORT" ]; then
  echo "❌ 声明活跃色为 $OTHER_COLOR 但 nginx 指向 $NGINX_PRIMARY —— 先修正漂移再部署"; exit 1
fi
if [ "$ACTIVE_DECL" = "$TARGET_COLOR" ]; then
  echo "⚠️ 目标色 $TARGET_COLOR 已是活跃色 —— §13.7.1 要求候选色必须是非活跃色，中止"; exit 1
fi

hr "§13.5-(4) 目标色端口绑定（§13.2 红线1：禁止 0.0.0.0:3000）"
OTHER_TAG=$(docker inspect --format '{{.Config.Image}}' "hermesclaw-app-$OTHER_COLOR" | sed 's#.*:##')
log "回滚色 $OTHER_COLOR 镜像 tag = $OTHER_TAG"
if [ "$OTHER_TAG" = "$SHA" ]; then
  echo "❌ §13.7.1 违规：候选色与活跃色将同为一个 SHA，禁止双色同版本"; exit 1
fi

hr "§13.3.2 候选色 stop-then-up（禁用 --force-recreate）"
cd "$REPO" || exit 1
docker stop -t 5 "hermesclaw-app-$TARGET_COLOR" 2>/dev/null || true
docker rm -f "hermesclaw-app-$TARGET_COLOR" 2>/dev/null || true
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OTHER_TAG \
  ACTIVE_APP_HOST="app-$OTHER_COLOR" ACTIVE_APP_PORT=3000 \
  "${COMPOSE[@]}" up -d "app-$TARGET_COLOR" --no-deps || { echo '❌ 候选色启动失败'; exit 1; }
sleep 3
BIND=$(docker inspect "hermesclaw-app-$TARGET_COLOR" --format '{{range $p, $c := .NetworkSettings.Ports}}{{$p}}->{{range $c}}{{.HostIp}}:{{.HostPort}}{{end}}{{end}}')
log "候选色端口绑定: $BIND （必须为 127.0.0.1:$TARGET_PORT，不得含 0.0.0.0:3000）"
case "$BIND" in *0.0.0.0:3000*) echo '❌ §13.2 红线1 违规：候选色绑定了 0.0.0.0:3000'; exit 1;; esac

hr "§13.3.3 候选色健康检查"
ok=0
for i in $(seq 1 40); do
  code=$(docker exec "hermesclaw-app-$TARGET_COLOR" curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null || echo 000)
  log "  attempt $i -> $code"
  [ "$code" = '200' ] && { ok=1; break; }
  sleep 5
done
[ "$ok" = '1' ] || { echo '❌ 候选色未健康，放弃部署（活跃色未受影响）'; exit 1; }

IN_CAND=$(docker exec "hermesclaw-app-$TARGET_COLOR" curl -s http://localhost:3000/api/version)
LOOP_CAND=$(curl -s --max-time 8 "http://127.0.0.1:$TARGET_PORT/api/version")
LOOP_LIVE=$(curl -s --max-time 8 "http://127.0.0.1:3000/api/version")
log "候选容器内 /api/version : $IN_CAND"
log "候选 loopback :$TARGET_PORT : $LOOP_CAND"
log "公网入口 127.0.0.1:3000 : $LOOP_LIVE （此刻应仍为旧色 $OTHER_TAG）"
echo "$IN_CAND" | grep -q "$SHA" || { echo '❌ 候选色版本号不是目标 SHA'; exit 1; }
echo "$LOOP_CAND" | grep -q "$SHA" || { echo '❌ 候选色 loopback 版本号不是目标 SHA'; exit 1; }

hr "§13.7.3 功能验收（管理员已在会话中批准；此处跑自动回归）"
echo "--- A. 恢复上次页面 + Cookie 记忆闭环探针 ---"
docker exec -i "hermesclaw-app-$TARGET_COLOR" sh -c 'cat > /tmp/vnc-url-restore-probe.js' < /root/vnc-url-restore-probe.js
if docker exec "hermesclaw-app-$TARGET_COLOR" node /tmp/vnc-url-restore-probe.js 2>&1 | tail -12; then
  log '✅ URL 恢复探针通过'
else
  echo '❌ URL 恢复探针失败 —— 保留候选色但不切流'; exit 1
fi
echo "--- B. 会话 Cookie 注入/导出闭环探针 ---"
docker exec -i "hermesclaw-app-$TARGET_COLOR" sh -c 'cat > /tmp/vnc-cookie-probe.js' < /root/vnc-cookie-probe.js
if docker exec "hermesclaw-app-$TARGET_COLOR" node /tmp/vnc-cookie-probe.js 2>&1 | tail -8; then
  log '✅ Cookie 闭环探针通过'
else
  echo '❌ Cookie 闭环探针失败 —— 保留候选色但不切流'; exit 1
fi
echo '--- C. 累加式合并已进镜像（防止「登出快照覆盖登录态」回归）---'
if docker exec "hermesclaw-app-$TARGET_COLOR" sh -c "grep -rl 'mergeStorageStates' /app/apps/web/.next/server | head -1 | grep -q ."; then
  log '✅ mergeStorageStates 已在镜像内'
else
  echo '❌ 镜像缺少 mergeStorageStates（累加式登录态修复未生效）—— 不切流'; exit 1
fi

hr "§13.3.4 promote：三切流点 + upstream 块"
if ! /opt/hermesclaw/switch-upstream.sh "$TARGET_PORT"; then
  echo '❌ 切流失败（switch-upstream.sh 自带一致性校验与自动回滚），活跃色未变'; exit 1
fi

hr "§13.3.4 promote：sidecar 重指向新活跃色（cron / research-service / vision-ocr-service）"
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OTHER_TAG \
  ACTIVE_APP_HOST="app-$TARGET_COLOR" ACTIVE_APP_PORT=3000 \
  "${COMPOSE[@]}" up -d cron research-service vision-ocr-service --no-deps --force-recreate

hr "§13.3.4 promote：写 active-color 与 deployed.json"
NOW=$(date +%s)
printf '{"active": "%s", "prev": "%s"}\n' "$TARGET_COLOR" "$OTHER_COLOR" > /opt/hermesclaw/active-color
if [ -f /opt/hermesclaw/deployed.json ]; then
  jq --arg sha "$SHA" --argjson now "$NOW" --arg color "$TARGET_COLOR" --arg prev "$OTHER_COLOR" --arg by "$APPROVED_BY" \
    '{sha:$sha, time:$now, active:$color, image:("hermesclaw-app:"+$sha),
      lastSwitch:{color:$color, switchedAt:$now, target:$color, prev:$prev},
      switches:((.switches // []) + [{color:$color, switchedAt:$now, target:$color, prev:$prev}]),
      approvedBy:$by}' \
    /opt/hermesclaw/deployed.json > /tmp/deployed.json && mv /tmp/deployed.json /opt/hermesclaw/deployed.json
else
  jq -n --arg sha "$SHA" --argjson now "$NOW" --arg color "$TARGET_COLOR" --arg prev "$OTHER_COLOR" --arg by "$APPROVED_BY" \
    '{sha:$sha, time:$now, active:$color, image:("hermesclaw-app:"+$sha),
      lastSwitch:{color:$color, switchedAt:$now, target:$color, prev:$prev},
      switches:[{color:$color, switchedAt:$now, target:$color, prev:$prev}], approvedBy:$by}' \
    > /opt/hermesclaw/deployed.json
fi
log "active-color: $(cat /opt/hermesclaw/active-color)"
log "deployed.json: $(jq -c '{sha,active,approvedBy}' /opt/hermesclaw/deployed.json)"

hr "§13.3.4 公网全链路验证"
sleep 4
PUB_SHA=$(curl -sk --max-time 15 https://os.acadai.cn/api/version)
log "公网 /api/version      : $PUB_SHA"
log "公网 /api/health       : $(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 https://os.acadai.cn/api/health)"
log "公网 preview(blue)     : $(curl -sk --max-time 15 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version)"
log "公网 preview(green)    : $(curl -sk --max-time 15 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version)"
log "两个硬编码 location 路由抽查（401=需鉴权，说明端点存在且被代理）:"
for p in /api/schedules/templates /api/notification-channels; do
  log "  $p -> $(curl -sk -o /dev/null -w '%{http_code}' --max-time 12 "https://os.acadai.cn$p")"
done

hr "§13.3.4 切流点一致性复核（三处必须全部指向 $TARGET_PORT）"
grep -nE 'upstream app_pool|server 127|set \$api_backend "' /etc/nginx/conf.d/router-3000.conf
sed -n '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/p' /etc/nginx/conf.d/hermesclaw-upstream.conf | grep 'server 127'

hr "§13.3.5 终态（旧色保留为回滚安全网）"
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -E 'hermesclaw-app|cron|research|vision|browser|postgres|hermes'
echo
if echo "$PUB_SHA" | grep -q "$SHA"; then
  echo "=== DEPLOY $SHA (candidate=blue → ACTIVE 上线普通用户) DONE ==="
  echo "回滚命令: bash /opt/hermesclaw/switch-upstream.sh $OTHER_PORT && printf '{\"active\": \"$OTHER_COLOR\", \"prev\": \"$TARGET_COLOR\"}\\n' > /opt/hermesclaw/active-color"
  exit 0
fi
echo "⚠️ 公网版本号未变成 $SHA —— 切流可能未完全生效，请检查 129 反代与源站 nginx"
exit 1
