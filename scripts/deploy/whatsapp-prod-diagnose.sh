#!/usr/bin/env bash
# =============================================================================
# WhatsApp 生产链路只读诊断（2026-11-12 用户投诉轮）
#
# 目的：一次性回答四个问题
#   1) 当前活跃色/候选色到底是哪个版本？网关是不是 2026.11.2？
#   2) 网关侧 WhatsApp 是否真的 linked/connected？插件装了吗？
#   3) Hermes 侧有没有收到过 WhatsApp 入站消息？（ImInboundMessage）
#   4) 自动化「海外 IM」到底保存了什么投递目标？项目开关绑的是哪个通道？
#
# 全程只读：不 stop/restart 任何容器，不写数据库，不切流。
# 用法（生产机）：
#   bash scripts/deploy/whatsapp-prod-diagnose.sh
# =============================================================================
set -uo pipefail

ENV_FILE=/opt/hermesclaw/env/production.env
say() { printf '\n=== %s ===\n' "$*"; }

say "0. 活跃色 / 部署记录"
cat /opt/hermesclaw/active-color 2>/dev/null || echo "active-color 不存在"
cat /opt/hermesclaw/deployed.json 2>/dev/null || echo "deployed.json 不存在"

ACTIVE=$(python3 - <<'PY' 2>/dev/null || true
import json
try:
    d=json.load(open('/opt/hermesclaw/active-color'))
    print(d.get('active',''))
except Exception:
    print('')
PY
)
[ -n "$ACTIVE" ] || ACTIVE=green
CAND=$([ "$ACTIVE" = "green" ] && echo blue || echo green)
APORT=$([ "$ACTIVE" = "green" ] && echo 3001 || echo 3002)
CPORT=$([ "$ACTIVE" = "green" ] && echo 3002 || echo 3001)
ACON="hermesclaw-app-$ACTIVE"
CCON="hermesclaw-app-$CAND"
echo "active=$ACTIVE($APORT) candidate=$CAND($CPORT)"

say "1. 版本四点（活跃/候选 loopback + 公网无头/预览头）"
echo "active  loopback: $(curl -s --max-time 8 "http://127.0.0.1:$APORT/api/version" | head -c 200)"
echo "candidate loopback: $(curl -s --max-time 8 "http://127.0.0.1:$CPORT/api/version" | head -c 200)"
echo "public no-head:    $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 200)"
echo "public $CAND-head: $(curl -sk --max-time 10 -H "X-Hermes-Preview: $CAND" https://os.acadai.cn/api/version | head -c 200)"

say "2. 容器运行时（Node / OpenClaw / 网关进程 / 门禁）"
for c in "$ACON" "$CCON"; do
  if docker ps --format '{{.Names}}' | grep -qx "$c"; then
    echo "--- $c ---"
    echo "node:      $(docker exec "$c" node -v 2>/dev/null || echo '?')"
    echo "openclaw:  $(docker exec "$c" sh -c 'openclaw --version 2>/dev/null | head -1' || echo '?')"
    echo "gateway:   $(docker exec "$c" sh -c 'ps -eo comm,args 2>/dev/null | grep "[o]penclaw" | head -1' || echo 'none')"
    echo "gate flag: $(docker exec "$c" printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
    echo "ws flag:   $(docker exec "$c" printenv OPENCLAW_WS_CLIENT_ENABLED 2>/dev/null || echo unset)"
    echo "token set: $(docker exec "$c" sh -c '[ -n "$OPENCLAW_GATEWAY_TOKEN" ] && echo yes || echo no' 2>/dev/null || echo '?')"
    echo "plugin marker: $(docker exec "$c" sh -c '[ -f /home/hermes/.openclaw/.whatsapp-plugin-ready ] && echo yes || echo no' 2>/dev/null || echo '?')"
  else
    echo "--- $c: not running ---"
  fi
done

say "3. 网关侧 WhatsApp 状态（linked/connected/插件）"
if docker ps --format '{{.Names}}' | grep -qx "$ACON"; then
  docker exec "$ACON" sh -c 'timeout 60 openclaw plugins list 2>/dev/null | grep -i whatsapp' || echo "(plugins list 未发现 whatsapp 或超时)"
  echo '--- channels status ---'
  docker exec "$ACON" sh -c 'timeout 45 openclaw channels status --json 2>/dev/null | head -c 1200' || echo "(channels status 失败)"
else
  echo "活跃容器未运行"
fi

say "4. Hermes 侧入站/绑定/自动化目标（PostgreSQL 只读查询）"
DB_URL=$(grep -m1 '^DATABASE_URL=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)
if [ -n "${DB_URL:-}" ]; then
  docker exec docker-postgres-1 psql "$DB_URL" -P pager=off -c \
    'select channel, purpose, enabled, "lastEventAt", "credentialHint", "updatedAt" from "ImChannelAccount" where channel='"'"'whatsapp'"'"' order by "updatedAt" desc;' 2>&1 | head -30
  echo '--- 入站消息（最近 24h 按状态）---'
  docker exec docker-postgres-1 psql "$DB_URL" -P pager=off -c \
    'select channel, status, count(*) as n, max("createdAt") as last_at from "ImInboundMessage" where "createdAt" > now() - interval '"'"'24 hours'"'"' group by 1,2 order by 1,2;' 2>&1 | head -30
  echo '--- WhatsApp 用户绑定（决定 /bind 与项目开关）---'
  docker exec docker-postgres-1 psql "$DB_URL" -P pager=off -c \
    'select channel, status, "activeProjectId", "platformName", "boundAt" from "ImUserBinding" where channel='"'"'whatsapp'"'"' order by "createdAt" desc limit 20;' 2>&1 | head -30
  echo '--- 自动化通知渠道 JSON（openclaw 投递目标）---'
  docker exec docker-postgres-1 psql "$DB_URL" -P pager=off -c \
    'select "notificationChannels" from "WorkspaceSettings" where "notificationChannels" is not null;' 2>&1 | head -20
else
  echo "未读取到 DATABASE_URL"
fi

say "5. 应用日志（入站订阅 / QR / 发送错误）"
if docker ps --format '{{.Names}}' | grep -qx "$ACON"; then
  docker logs "$ACON" --since 2h 2>&1 | grep -iE 'whatsapp|session\.message|web\.login|send.*fail|channels send|unknown command' | tail -40 || echo '(无匹配日志)'
fi

say "6. 诊断结论提示"
cat <<'EOF'
判读规则：
- 版本：active loopback 与公网无头 SHA 一致；与 candidate 不同（§13.7.1）。
- 网关：openclaw=2026.11.2 且 gateway 进程存在；插件 marker=yes。
- 扫码成功但 ImInboundMessage 无 whatsapp 行：
    a) 用户未 /bind（ImUserBinding 无 active 行）→ 只会收到绑定引导；
    b) 或会话订阅失败（日志无 "WhatsApp 会话订阅完成" / 有 sessions.list 失败）；
    c) 或存在多个 enabled WhatsApp 账号行（findAccountForIngress=ambiguous）。
- 自动化：notificationChannels 为 null → 未保存目标；有目标但任务通知未送达
    → 旧版本走 `openclaw channels send`（不存在），需部署 2026-11-12 修复。
- 项目开关：ImUserBinding.activeProjectId 为空 → 项目页开关为关；
    WhatsApp 行不存在 → 需先生成绑定码并 /bind。
EOF
