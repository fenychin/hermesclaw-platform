#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 部署 ad28ba61（真正实现「重开面板恢复上次页面」）到候选色 blue，验证通过后再切流
#
# 前置：
#   1) 镜像 ghcr.io/fenychin/hermesclaw-app:ad28ba61 已由 scripts/build-prod-image.sh 构建完成
#   2) 活跃色 green(a4d0b879) 全程不动，继续承接公网流量并作为回滚兜底
#
# 与早期部署脚本的关键差异（都是有原因的反直觉点）：
#   a) 切流前必须过两道闸门：镜像能力探针（2026-09-11 新增 4 项 URL 恢复断言）
#      + 容器内功能探针（真实跑一遍"恢复上次页面"往返）。
#      原因：上一个声称修好此问题的提交是空提交，构建成功/健康检查/版本号全部绿灯，
#      症状却丝毫未变。只有对"镜像里到底有没有这个能力"做断言才拦得住。
#   b) 只 recreate 真正依赖 ACTIVE_APP_HOST 的 cron 与 research-service。
#      browser-vnc **不依赖**该变量（无 APP_URL），且重建它会清空共享容器 Cookie 并
#      重启 Chromium —— 恰好把本次要修复的"上次页面"抹掉，等于部署动作自己破坏修复。
#   c) 砍掉早期脚本里"停 browser-vnc 给构建腾内存"的做法由构建包装器统一负责，
#      本脚本只做部署期动作。
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

SHA=ad28ba61
CANDIDATE=blue
CANDIDATE_PORT=3002
ACTIVE_COLOR=green
ENV_FILE=/opt/hermesclaw/env/production.env
REPO=/opt/hermesclaw/repo
COMPOSE_ARGS=(-p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml --env-file "$ENV_FILE")

log() { echo "[$(date +%H:%M:%S)] $*"; }

echo '=== 0. 前置检查 ==='
if pgrep -f 'docker [b]uild' >/dev/null 2>&1; then
  echo '❌ 仍有构建在运行 —— 禁止部署（避免资源叠加与镜像半成品）'
  exit 1
fi
if ! docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1; then
  echo "❌ 镜像 ghcr.io/fenychin/hermesclaw-app:$SHA 不存在"
  exit 1
fi
log '镜像存在，无并发构建'

echo '=== 1. 镜像能力闸门（含「恢复上次页面」4 项断言）==='
if ! bash /root/verify-image-features.sh "ghcr.io/fenychin/hermesclaw-app:$SHA"; then
  echo '❌ 镜像能力闸门未通过 —— 禁止部署（活跃色未受任何影响）'
  exit 1
fi

echo "=== 2. 记录回滚色 tag 并启动候选色 $CANDIDATE($CANDIDATE_PORT) ==="
cd "$REPO" || exit 1
ACTIVE_TAG=$(docker inspect --format '{{.Config.Image}}' "hermesclaw-app-$ACTIVE_COLOR" | sed 's#.*:##')
log "活跃色 $ACTIVE_COLOR 当前镜像 tag = $ACTIVE_TAG（回滚目标）"

IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$ACTIVE_TAG \
  docker compose "${COMPOSE_ARGS[@]}" up -d "app-$CANDIDATE" --no-deps || {
  echo '❌ 候选色启动失败'
  exit 1
}

echo '=== 3. 等候选色健康 ==='
ok=0
for i in $(seq 1 40); do
  code=$(docker exec "hermesclaw-app-$CANDIDATE" curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null || echo 000)
  log "  attempt $i -> $code"
  if [ "$code" = '200' ]; then ok=1; break; fi
  sleep 5
done
if [ "$ok" != '1' ]; then
  echo '❌ 候选色未在预期时间内健康 —— 放弃部署，活跃色未受影响'
  exit 1
fi
log "候选色版本: $(docker exec "hermesclaw-app-$CANDIDATE" curl -s http://localhost:3000/api/version)"

echo '=== 4. 功能探针：在候选色容器内真实跑「恢复上次页面」往返 ==='
docker exec -i "hermesclaw-app-$CANDIDATE" sh -c 'cat > /tmp/vnc-url-restore-probe.js' < /root/vnc-url-restore-probe.js
if docker exec "hermesclaw-app-$CANDIDATE" node /tmp/vnc-url-restore-probe.js; then
  log '✅ 功能探针 ALL PASS'
else
  echo '❌ 功能探针未通过 —— 保留候选色但不切流，请人工排查（活跃色仍在服务）'
  exit 1
fi

echo "=== 5. 切流：nginx 三切流点 → :$CANDIDATE_PORT ==="
if ! /opt/hermesclaw/switch-upstream.sh "$CANDIDATE_PORT"; then
  echo '❌ 切流失败（switch-upstream.sh 自带一致性校验与自动回滚）'
  exit 1
fi

echo '=== 6. sidecar 重指向新活跃色（只 recreate 真正依赖 ACTIVE_APP_HOST 的两个）==='
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$ACTIVE_TAG \
  ACTIVE_APP_HOST="app-$CANDIDATE" ACTIVE_APP_PORT=3000 \
  docker compose "${COMPOSE_ARGS[@]}" up -d cron research-service --no-deps --force-recreate

echo '=== 7. 落盘 active-color ==='
printf '{"active": "%s", "prev": "%s"}\n' "$CANDIDATE" "$ACTIVE_COLOR" > /opt/hermesclaw/active-color
cat /opt/hermesclaw/active-color

echo '=== 8. 终态验证 ==='
sleep 3
PUBLIC_SHA=$(curl -sk --max-time 15 https://os.acadai.cn/api/version)
log "公网 /api/version : $PUBLIC_SHA"
log "公网 /api/health  : $(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 https://os.acadai.cn/api/health)"
log "本机 3001/3002    : $(curl -s --max-time 5 http://127.0.0.1:3001/api/version) | $(curl -s --max-time 5 http://127.0.0.1:3002/api/version)"
docker ps --format '{{.Names}}\t{{.Status}}' | grep -E 'hermesclaw-app|cron|research|browser|postgres|hermes'

if echo "$PUBLIC_SHA" | grep -q "$SHA"; then
  echo "=== DEPLOY $SHA (candidate=$CANDIDATE → active) DONE ==="
  echo "回滚命令: bash /opt/hermesclaw/switch-upstream.sh 3001 && printf '{\"active\": \"green\", \"prev\": \"blue\"}\\n' > /opt/hermesclaw/active-color"
  exit 0
fi
echo "⚠️ 公网版本号未更新为 $SHA —— 切流可能未完全生效，请检查 nginx 与 129 前置代理"
exit 1
