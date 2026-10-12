#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 通用蓝绿升级部署（严格遵循 AGENTS.md 第十三章）
#
#   bash deploy-bluegreen-generic.sh <sha> [--skip-vnc-recreate]
#
# 与一次性 runbook 的区别：候选色由 /opt/hermesclaw/active-color **动态推导**
#   （候选色 = 非活跃色），不再写死 blue/green —— 写死过一次就会在"活跃色已经换边"
#   之后把新版本部署到活跃色上（§13.7.1 明确禁止双色同版本 / 覆盖活跃色）。
#
# 步骤（§13.3 / §13.5 / §13.7）：
#   1 前置：无并发构建、镜像存在、活跃色声明与 nginx 一致、候选色非活跃、两色 SHA 不同
#   2 镜像能力闸门（verify-image-features.sh）
#   3 候选色 stop-then-up（禁 --force-recreate），并校验端口只绑 loopback
#   4 健康检查 + 容器内/loopback 版本冒烟
#   5 功能验收：URL 恢复探针 + Cookie 闭环探针 + 关键修复是否在镜像内
#   6 promote：switch-upstream.sh 三切流点 + recreate cron/research/vision-ocr
#   7 写 active-color + deployed.json（保留 switches 历史 + approvedBy）
#   8 公网全链路验证；旧色保留为回滚安全网
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

SHA="${1:-}"
[ -n "$SHA" ] || { echo "用法: $0 <sha> [--skip-vnc-recreate]"; exit 2; }
SKIP_VNC=0
for a in "$@"; do [ "$a" = "--skip-vnc-recreate" ] && SKIP_VNC=1; done

ENV_FILE=/opt/hermesclaw/env/production.env
REPO=/opt/hermesclaw/repo
APPROVED_BY="${APPROVED_BY:-frankfeny}"
COMPOSE=(docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml --env-file "$ENV_FILE")

log() { echo "[$(date '+%F %T')] $*"; }
hr()  { echo; echo "===== $* ====="; }

# ── 候选色推导 ──────────────────────────────────────────────────────────────
ACTIVE=$(jq -r .active /opt/hermesclaw/active-color)
if [ "$ACTIVE" = "blue" ]; then CAND=green; CAND_PORT=3001; else CAND=blue; CAND_PORT=3002; fi
OTHER_PORT=$([ "$CAND_PORT" = "3001" ] && echo 3002 || echo 3001)

hr "0. 参数与前置（§13.5）"
log "目标 SHA=$SHA  活跃色=$ACTIVE  候选色=$CAND(:$CAND_PORT)"
if pgrep -f 'docker [b]uild' >/dev/null 2>&1; then echo '❌ 仍有构建在运行，禁止部署'; exit 1; fi
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || { echo "❌ 镜像不存在: $SHA"; exit 1; }
NGINX_PRIMARY=$(grep -oE 'server 127\.0\.0\.1:300[0-9]' /etc/nginx/conf.d/router-3000.conf | head -1 | grep -oE '300[0-9]')
log "nginx app_pool primary = $NGINX_PRIMARY"
if [ "$ACTIVE" = "blue" ] && [ "$NGINX_PRIMARY" != "3002" ]; then echo '❌ 活跃色声明 blue 但 nginx 指向 '$NGINX_PRIMARY'，先修漂移'; exit 1; fi
if [ "$ACTIVE" = "green" ] && [ "$NGINX_PRIMARY" != "3001" ]; then echo '❌ 活跃色声明 green 但 nginx 指向 '$NGINX_PRIMARY'，先修漂移'; exit 1; fi
ACTIVE_TAG=$(docker inspect --format '{{.Config.Image}}' "hermesclaw-app-$ACTIVE" | sed 's#.*:##')
log "回滚色 $ACTIVE 当前 tag = $ACTIVE_TAG"
[ "$ACTIVE_TAG" = "$SHA" ] && { echo '❌ §13.7.1：候选与活跃将同 SHA，禁止'; exit 1; }

hr "1. 镜像能力闸门（§13.3.1）"
bash /root/verify-image-features.sh "ghcr.io/fenychin/hermesclaw-app:$SHA" || { echo '❌ 闸门未通过，禁止部署'; exit 1; }

hr "2. 候选色 $CAND 启动（stop-then-up，§13.3.2）"
cd "$REPO" || exit 1
docker stop -t 5 "hermesclaw-app-$CAND" 2>/dev/null || true
docker rm -f "hermesclaw-app-$CAND" 2>/dev/null || true
IMAGE_TAG=x IMAGE_TAG_BLUE="$([ "$CAND" = blue ] && echo "$SHA" || echo "$ACTIVE_TAG")" \
  IMAGE_TAG_GREEN="$([ "$CAND" = green ] && echo "$SHA" || echo "$ACTIVE_TAG")" \
  ACTIVE_APP_HOST="app-$ACTIVE" ACTIVE_APP_PORT=3000 \
  "${COMPOSE[@]}" up -d "app-$CAND" --no-deps || { echo '❌ 候选色启动失败'; exit 1; }
sleep 3
BIND=$(docker inspect "hermesclaw-app-$CAND" --format '{{range $p, $c := .NetworkSettings.Ports}}{{$p}}->{{range $c}}{{.HostIp}}:{{.HostPort}}{{end}}{{end}}')
log "候选色端口绑定: $BIND"
case "$BIND" in *0.0.0.0:3000*) echo '❌ §13.2 红线1：绑了 0.0.0.0:3000'; exit 1;; esac

hr "3. 健康检查与版本冒烟（§13.3.3）"
ok=0
for i in $(seq 1 40); do
  code=$(docker exec "hermesclaw-app-$CAND" curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null || echo 000)
  log "  attempt $i -> $code"
  [ "$code" = '200' ] && { ok=1; break; }
  sleep 5
done
[ "$ok" = '1' ] || { echo '❌ 候选色未健康，放弃部署（活跃色未受影响）'; exit 1; }
IN_CAND=$(docker exec "hermesclaw-app-$CAND" curl -s http://localhost:3000/api/version)
LOOP_CAND=$(curl -s --max-time 8 "http://127.0.0.1:$CAND_PORT/api/version")
log "容器内 /api/version  : $IN_CAND"
log "候选 loopback :$CAND_PORT : $LOOP_CAND"
log "公网入口 :3000（此刻应仍为旧色）: $(curl -s --max-time 8 http://127.0.0.1:3000/api/version)"
echo "$IN_CAND" | grep -q "$SHA" || { echo '❌ 候选容器版本号不符'; exit 1; }
echo "$LOOP_CAND" | grep -q "$SHA" || { echo '❌ 候选 loopback 版本号不符'; exit 1; }

hr "4. 功能验收（§13.7.3）"
echo "--- A. 恢复上次页面探针 ---"
docker exec -i "hermesclaw-app-$CAND" sh -c 'cat > /tmp/vnc-url-restore-probe.js' < /root/vnc-url-restore-probe.js
docker exec "hermesclaw-app-$CAND" node /tmp/vnc-url-restore-probe.js 2>&1 | tail -10 || { echo '❌ URL 恢复探针失败'; exit 1; }
echo "--- B. Cookie 闭环探针 ---"
docker exec -i "hermesclaw-app-$CAND" sh -c 'cat > /tmp/vnc-cookie-probe.js' < /root/vnc-cookie-probe.js
docker exec "hermesclaw-app-$CAND" node /tmp/vnc-cookie-probe.js 2>&1 | tail -6 || { echo '❌ Cookie 闭环探针失败'; exit 1; }
echo "--- C. 本轮修复必须都在镜像内 ---"
for pat in mergeStorageStates persistLastUrl isRestorableUrl; do
  docker exec "hermesclaw-app-$CAND" sh -c "grep -rl '$pat' /app/apps/web/.next/server /app/packages/agent-os/dist 2>/dev/null | head -1 | grep -q ." \
    && log "  ✅ $pat" || { echo "  ❌ 镜像缺少 $pat"; exit 1; }
done
# 心跳可见性修复：确认新 bundle 里不再有"非可见即跳过心跳"的写法
if docker exec "hermesclaw-app-$CAND" sh -c "grep -rl 'visibilityState' /app/apps/web/.next/static/chunks 2>/dev/null | head -1 | grep -q ."; then
  log "  ℹ️ 前端 bundle 存在 visibilityState 引用（需人工确认是补心跳而非跳过）"
fi

hr "5. promote：三切流点 + sidecar（§13.3.4）"
/opt/hermesclaw/switch-upstream.sh "$CAND_PORT" || { echo '❌ 切流失败（自带回滚），活跃色未变'; exit 1; }
IMAGE_TAG=x IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$SHA" \
  ACTIVE_APP_HOST="app-$CAND" ACTIVE_APP_PORT=3000 \
  "${COMPOSE[@]}" up -d cron research-service vision-ocr-service --no-deps --force-recreate

hr "6. 写 active-color / deployed.json（§13.3.4）"
NOW=$(date +%s)
printf '{"active": "%s", "prev": "%s"}\n' "$CAND" "$ACTIVE" > /opt/hermesclaw/active-color
if [ -f /opt/hermesclaw/deployed.json ]; then
  jq --arg sha "$SHA" --argjson now "$NOW" --arg color "$CAND" --arg prev "$ACTIVE" --arg by "$APPROVED_BY" \
    '{sha:$sha, time:$now, active:$color, image:("hermesclaw-app:"+$sha),
      lastSwitch:{color:$color, switchedAt:$now, target:$color, prev:$prev},
      switches:((.switches // []) + [{color:$color, switchedAt:$now, target:$color, prev:$prev}]),
      approvedBy:$by}' /opt/hermesclaw/deployed.json > /tmp/dj && mv /tmp/dj /opt/hermesclaw/deployed.json
fi
log "active-color: $(cat /opt/hermesclaw/active-color)"

hr "7. browser-vnc 容器侧变更（去 --incognito + 全量清理）"
if [ "$SKIP_VNC" = '1' ]; then
  log "  已按参数跳过"
else
  docker stop -t 5 docker-browser-vnc-1 2>/dev/null || true
  IMAGE_TAG=x IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$SHA" \
    ACTIVE_APP_HOST="app-$CAND" ACTIVE_APP_PORT=3000 \
    "${COMPOSE[@]}" up -d browser-vnc --no-deps
  sleep 8
  log "  --incognito 是否仍存在: $(docker exec docker-browser-vnc-1 sh -c "ps -eo args | grep '[c]hromium --show-component' | head -1" | grep -c -- '--incognito') （期望 0）"
  log "  WIPE_MODE: $(docker exec docker-browser-vnc-1 sh -c 'echo \$BROWSER_VNC_WIPE_MODE')"
fi

hr "8. 公网全链路验证"
sleep 4
PUB=$(curl -sk --max-time 15 https://os.acadai.cn/api/version)
log "公网 /api/version : $PUB"
log "公网 /api/health  : $(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 https://os.acadai.cn/api/health)"
log "preview($CAND)    : $(curl -sk --max-time 12 -H "X-Hermes-Preview: $CAND" https://os.acadai.cn/api/version)"
log "preview($ACTIVE)  : $(curl -sk --max-time 12 -H "X-Hermes-Preview: $ACTIVE" https://os.acadai.cn/api/version)"
grep -nE 'server 127|set \$api_backend "' /etc/nginx/conf.d/router-3000.conf | sed 's/^/  /'
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -E 'hermesclaw-app|browser-vnc' | sed 's/^/  /'

if echo "$PUB" | grep -q "$SHA"; then
  echo "=== DEPLOY $SHA 完成（候选色 $CAND 已成为活跃色）==="
  echo "回滚: bash /opt/hermesclaw/switch-upstream.sh $OTHER_PORT && printf '{\"active\": \"$ACTIVE\", \"prev\": \"$CAND\"}\\n' > /opt/hermesclaw/active-color"
  exit 0
fi
echo "⚠️ 公网版本号未变为 $SHA"
exit 1
