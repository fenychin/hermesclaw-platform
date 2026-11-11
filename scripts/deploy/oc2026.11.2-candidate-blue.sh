#!/usr/bin/env bash
# =============================================================================
# WhatsApp / OpenClaw 2026.11.2 升级轮 —— 候选色部署（blue）
#
# 目标构建：Node 24.22.1 + openclaw 2026.11.2 + @openclaw/whatsapp@2026.11.2
# 当前拓扑：green = 活跃色（旧稳定版，持网关），blue = 候选色（本脚本目标）
#
# 严格遵循 AGENTS.md：
#   §13.2  候选色只绑 127.0.0.1:3002，禁止绑 0.0.0.0:3000
#   §13.3  候选色准备用 stop-then-up，禁止 --force-recreate
#   §13.7.1 单一候选色原则：只动非活跃色 blue，活跃 green 全程不动
#   §13.7.2 本脚本只到「候选色健康 + 验收证据」为止，绝不 promote
#   §13.12.1 生产禁止本地构建：镜像必须来自 ACR / GHCR，缺失即中止
#   §13.12.5 候选色 START_OPENCLAW_GATEWAY=false（单 Baileys 写者）
#
# 用法：
#   bash scripts/deploy/oc2026.11.2-candidate-blue.sh <sha7>
#   IMAGE_SOURCE=ghcr bash scripts/deploy/oc2026.11.2-candidate-blue.sh <sha7>
#
# 前置：新镜像已由 ACR 管线（或 GitHub Actions → GHCR）构建完成。
# =============================================================================
set -euo pipefail

SHA="${1:-}"
if [ -z "$SHA" ]; then
  echo "ABORT: usage: $0 <sha7>（候选镜像短 SHA，7 位）"
  exit 1
fi
IMAGE_SOURCE="${IMAGE_SOURCE:-acr}"
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
NGINX=/etc/nginx/conf.d/router-3000.conf
GW_BLUE=/opt/hermesclaw/env/gateway-active.env   # blue 绑定文件（按色命名，历史沿革）
GW_GREEN=/opt/hermesclaw/env/gateway-standby.env # green 绑定文件（按色命名，历史沿革）
IMG="ghcr.io/fenychin/hermesclaw-app:$SHA"
ACR="${ACR_REGISTRY:-crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com}"
ACR_REPO="${ACR_REPO:-orrix-os/orrix-os1102}"

say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say "0. 前置检查（§13.5）"
[ -d "$REPO" ] || abort "未找到 $REPO（本脚本必须在生产机执行）"
[ -f "$ENV_FILE" ] || abort "未找到 $ENV_FILE"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘可用 <10G（$(df -h / | tail -1)），禁止部署/构建（§13.10）"
if ps aux | grep -E "pkill -9 -f|while.*ssh" | grep -v grep >/dev/null 2>&1; then
  echo "WARN: 检出疑似事故恢复后台循环，请先清点（§13.9.1）"
  ps aux | grep -E "pkill -9 -f|while.*ssh" | grep -v grep || true
fi

active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
echo "active-color: ${active:-unknown}"
case "$active" in
  *'"active":"green"'*|*'"active": "green"'*) ;;
  *) abort "本脚本假设当前活跃色=green；读到 active-color=$active。若拓扑已变化，请先改脚本再执行" ;;
esac

OLD_SHA=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ -n "$OLD_SHA" ] || abort "无法读取活跃色 green 的 /api/version SHA"
[ "$OLD_SHA" != "$SHA" ] || abort "候选 SHA 与活跃 SHA 相同（$SHA）；§13.7.1 禁止双色同版本"
echo "candidate=$SHA  rollback(green)=$OLD_SHA  image_source=$IMAGE_SOURCE"

say "1. 候选镜像到位（§13.12.1：禁止生产本地构建）"
if ! docker image inspect "$IMG" >/dev/null 2>&1; then
  case "$IMAGE_SOURCE" in
    acr)
      echo "本地无镜像，从 ACR 拉取 $ACR/$ACR_REPO:$SHA"
      [ -n "${ACR_USERNAME:-}" ] && [ -n "${ACR_PASSWORD:-}" ] || abort "IMAGE_SOURCE=acr 需要 ACR_USERNAME / ACR_PASSWORD"
      echo "$ACR_PASSWORD" | docker login --username="$ACR_USERNAME" --password-stdin "$ACR"
      docker pull "$ACR/$ACR_REPO:$SHA"
      docker tag "$ACR/$ACR_REPO:$SHA" "$IMG"
      ;;
    ghcr)
      echo "本地无镜像，从 GHCR 逐层拉取（§13.12.3）"
      python3 "$REPO/scripts/ghcr_fetch_load.py" fenychin/hermesclaw-app "$SHA" \
        --proxy "${GHCR_PROXY:-http://127.0.0.1:10809}" --workdir "/opt/hermesclaw/img-$SHA"
      # §13.12.3 磁盘闸门：download+组装峰值约 3G，load 后立即清理
      rm -rf "/opt/hermesclaw/img-$SHA"
      ;;
    local)
      abort "IMAGE_SOURCE=local 被禁止：生产机本地构建会复演 §13.10 整机饥饿"
      ;;
    *)
      abort "未知 IMAGE_SOURCE=$IMAGE_SOURCE（acr|ghcr）"
      ;;
  esac
fi
docker image inspect "$IMG" >/dev/null 2>&1 || abort "镜像 $IMG 仍不可用"

say "2. 镜像内冒烟（§13.12.5：Node 24 + openclaw 2026.11.2）"
node_ver=$(docker run --rm --entrypoint node "$IMG" -v 2>/dev/null || true)
echo "image node: $node_ver"
case "$node_ver" in v24.22.*) ;; *) abort "镜像 Node 不是 v24.22.x（$node_ver）；升级 Dockerfile 后未重新构建？" ;; esac
oc_ver=$(docker run --rm --entrypoint openclaw "$IMG" --version 2>/dev/null | head -1 || true)
echo "image openclaw: $oc_ver"
case "$oc_ver" in *"2026.11.2"*) ;; *) abort "镜像 openclaw 不是 2026.11.2（$oc_ver）" ;; esac

say "3. 网关归属闸门（候选 blue 必须关闭，活跃 green 必须持有）"
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "true" ] || abort "活跃 green 的 START_OPENCLAW_GATEWAY=$green_gw（应为 true）；拓扑与预期不符"
printf 'START_OPENCLAW_GATEWAY=false\n' > "$GW_BLUE"
echo "blue(候选) 网关门禁: $(cat "$GW_BLUE")"
echo "green(活跃) 网关门禁: $green_gw（保持不变）"

say "4. 停-删-起 部署候选 blue（§13.3 step2，禁止 --force-recreate）"
cd "$REPO"
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -3

say "5. 候选 blue health 轮询（3002，最多 300s；含 prisma migrate deploy）"
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
if [ "$ok" != "1" ]; then
  echo 'BLUE_HEALTH_FAIL'; docker logs hermesclaw-app-blue --tail 80 2>&1 || true
  exit 1
fi

say "6. 版本四点校验（§13.8.3）"
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
pub_nohead=$(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 160)
pub_blue=$(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 160)
echo "blue  loopback: $blue_ver"
echo "green loopback: $green_ver"
echo "public no-head: $pub_nohead"
echo "public blue-head: $pub_blue"
case "$blue_ver" in *"$SHA"*) ;; *) abort "blue /api/version 未包含候选 SHA $SHA" ;; esac
case "$green_ver" in *"$OLD_SHA"*) ;; *) abort "green /api/version 未包含旧 SHA $OLD_SHA" ;; esac
case "$pub_nohead" in *"$OLD_SHA"*) ;; *) abort "公网无头未命中活跃 green（$OLD_SHA）" ;; esac
case "$pub_blue" in *"$SHA"*) ;; *) abort "公网 X-Hermes-Preview: blue 未命中候选（$SHA）" ;; esac

say "7. 端口绑定审计（§13.2 红线 1）"
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-blue
if docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-blue | grep -q '0.0.0.0:3000'; then
  abort "blue 绑定了 0.0.0.0:3000（§13.2 红线1）"
fi
echo 'binding OK: loopback only'

say "8. 本轮专项证据（新代码确实进入候选镜像）"
echo "blue START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)"
[ "$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY)" = "false" ] || abort "候选 blue 必须关闭网关"

# 8.1 扫码面板文案进入前端产物（字符串级证据）
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '已链接的设备' apps/web/.next/static/chunks 2>/dev/null | head -1" || true)
[ -n "$hit" ] || abort "候选镜像未包含 WhatsApp 扫码面板文案（'已链接的设备'）"
echo "OK: QR panel chunk -> $hit"

# 8.2 扫码 API 路由存在（未登录应 401/403，404=路由未进构建）
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/im/channels/whatsapp/status || true)
echo "/api/im/channels/whatsapp/status -> HTTP $code"
case "$code" in 200|307|308|401|403) ;; *) abort "WhatsApp status 路由返回 $code（404=路由未进入候选构建）" ;; esac

# 8.3 运行时组件版本（容器内真实 gateway 二进制）
in_oc=$(docker exec hermesclaw-app-blue sh -c 'openclaw --version 2>/dev/null | head -1' || true)
echo "container openclaw: $in_oc"
case "$in_oc" in *"2026.11.2"*) ;; *) abort "容器内 openclaw 不是 2026.11.2（$in_oc）" ;; esac

say "9. 重置候选验收门禁（未批准禁止 promote，§13.7.2）"
rm -f /opt/hermesclaw/verify-blue.done
echo 'verify-blue.done 已重置'

cat <<EOF

=============================================================================
CANDIDATE $SHA (blue) DEPLOY DONE — 已停在候选色，未切流。
=============================================================================
候选入口：
  loopback            http://127.0.0.1:3002
  公网预览（管理员）  https://os.acadai.cn  + Header  X-Hermes-Preview: blue

验收前请确认：
  1) 候选色 START_OPENCLAW_GATEWAY=false（单 Baileys 写者；本脚本已断言）
  2) 候选色的 WhatsApp 扫码面板会显示「网关未连接」，这是预期：
     网关只在活跃色运行。扫码真机验证在 promote 之后、新活跃色上完成。
  3) 候选验收覆盖非 WhatsApp 核心链路：登录 / chat 流式 / 通知渠道 / 定时任务。

promote 硬门禁（§13.7.2）：必须先由管理员对具体 SHA 显式批准，再执行：
  CONFIRM_PROMOTE=yes bash scripts/deploy/oc2026.11.2-promote-blue.sh '<approvedBy>' $SHA
=============================================================================
EOF
