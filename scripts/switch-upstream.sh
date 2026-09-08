#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# P2（2026-08-24 初版；v2 2026-08-27）：Nginx 蓝绿切流脚本 —— 服务器部署模板
#
# v2 变更（router-3000.conf 三切流点时代，支持常态化 blue 活跃）：
#   - 端口白名单改为 3001(green) / 3002(blue)；3000 是公网路由入口自身，
#     指向它会造成回环，禁止出现在白名单
#   - 除 hermesclaw-upstream.conf 标记块外，同步原子切换 router-3000.conf
#     三切流点（v0.8 事故教训：只改 upstream 块会漏掉/漏配后端）：
#       ① upstream app_pool primary/backup 互换
#       ② /api/notification-channels 默认 $api_backend
#       ③ /api/schedules 默认 $api_backend
#   - 切换后强校验三切流点一致性；任一不符 → 回滚备份文件并中止
#     （sed 后未 reload，线上流量不受影响）
#   - nginx -t 失败自动回滚备份文件
#   - 支持 --dry-run：只预览替换结果，不落盘、不 reload
#
# 部署位置：/opt/hermesclaw/switch-upstream.sh
# 前置条件：
#   - router-3000.conf 含三切流点（app_pool primary + backup + 两处 set $api_backend 默认行）
#   - hermesclaw-upstream.conf 的 upstream 块只含一个 server（位于
#     HERMESCLAW_ACTIVE_PORT-BEGIN/END 标记间），该标记块禁止手工编辑
#
# v3（2026-09-08）：router-3000.conf 升级为「变量式后端」模型——默认后端由
#   `set $api_backend "127.0.0.1:<端口>";`（整行独立 set 声明）决定，proxy_pass
#   一律 `http://$api_backend`；同时 location / 用 `set $app_backend "app_pool"`
#   + X-Hermes-Preview 头路由到候选/活跃色。因此原「两处硬编码 proxy_pass」切流点
#   已不存在，改为翻转两处「独立 set $api_backend 默认行」+ app_pool primary/backup。
#   若 if ($http_x_hermes_preview = ...) 行内的 set 必须保持不动（预览路由常量）。
#
# 用法：
#   switch-upstream.sh 3002            # 切到 app-blue（常态化 blue 活跃）
#   switch-upstream.sh 3001            # 切到 app-green
#   switch-upstream.sh --dry-run 3001  # 预演，不改动任何文件
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

usage() { echo "用法: switch-upstream.sh [--dry-run] <3001|3002>" >&2; exit 1; }

DRY_RUN=0; PORT=""
for a in "$@"; do
  case "$a" in
    --dry-run) DRY_RUN=1 ;;
    3001|3002) PORT="$a" ;;
    *) usage ;;
  esac
done
[ -n "$PORT" ] || usage

# 服务器为标准 nginx（非宝塔），conf.d 通过 /etc/nginx/conf.d/*.conf glob 加载。
# 若服务器目录不同，改这里；务必与 nginx -T 实际的 include 位置一致。
CONF="${HERMESCLAW_NGINX_CONF:-/etc/nginx/conf.d/hermesclaw-upstream.conf}"
ROUTER_CONF="${HERMESCLAW_ROUTER_CONF:-/etc/nginx/conf.d/router-3000.conf}"

if [ "$PORT" = "3001" ]; then OTHER=3002; else OTHER=3001; fi   # 目标色的对侧色

[[ -f "$CONF" ]] || { echo "upstream 配置文件不存在: $CONF" >&2; exit 1; }
HAVE_ROUTER=0
[[ -f "$ROUTER_CONF" ]] && HAVE_ROUTER=1

# ── sed 脚本（dry-run 与实切共用同一段逻辑）──
# hermesclaw-upstream.conf：BEGIN/END 标记块内 server 行 → 目标端口
SED_UPSTREAM="/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/{
  s/server[[:space:]]*127.0.0.1:300[012];/server 127.0.0.1:${PORT};/
}"
# router-3000.conf 三切流点（v3 变量式后端模型）：
#   ① app_pool primary → 目标色；② app_pool backup → 对侧色
#   ③ 两处「独立 set $api_backend 默认行」（/api/notification-channels、/api/schedules）
#      → 目标色；若 if ($http_x_hermes_preview = ...) 行内的 set 保持不动，仅翻转整行独立 set
SED_ROUTER="s/server 127\\.0\\.0\\.1:${OTHER} max_fails=2 fail_timeout=10s;/server 127.0.0.1:${PORT} max_fails=2 fail_timeout=10s;/
s/server 127\\.0\\.0\\.1:${PORT} backup;/server 127.0.0.1:${OTHER} backup;/
/^[[:space:]]*set \\\$api_backend \"127\\.0\\.0\\.1:${OTHER}\";[[:space:]]*\$/s/127\\.0\\.0\\.1:${OTHER}/127.0.0.1:${PORT}/"

if [ "$DRY_RUN" = "1" ]; then
  echo "== dry-run：目标端口 :$PORT（对侧 :$OTHER），以下为替换后的生效行（未落盘） =="
  echo "--- $CONF ---"
  sed "$SED_UPSTREAM" "$CONF" | grep -nE 'HERMESCLAW_ACTIVE_PORT|server 127' || true
  if [ "$HAVE_ROUTER" = "1" ]; then
    echo "--- $ROUTER_CONF ---"
    sed "$SED_ROUTER" "$ROUTER_CONF" | grep -nE 'server 127|set \$api_backend' || true
  else
    echo "--- $ROUTER_CONF 不存在，跳过三切流点 ---"
  fi
  echo "== dry-run 结束，未修改任何文件 =="
  exit 0
fi

TS=$(date +%Y%m%d%H%M%S)

# ── 备份（校验失败 / nginx -t 失败时回滚）──
cp -a "$CONF" "$CONF.bak.$TS"
[ "$HAVE_ROUTER" = "1" ] && cp -a "$ROUTER_CONF" "$ROUTER_CONF.bak.$TS"

rollback() {
  echo "回滚配置文件到切换前状态..." >&2
  cp -a "$CONF.bak.$TS" "$CONF"
  [ "$HAVE_ROUTER" = "1" ] && cp -a "$ROUTER_CONF.bak.$TS" "$ROUTER_CONF"
  nginx -t >/dev/null 2>&1 || true
  echo "已回滚（未 reload，线上流量不受影响）" >&2
  exit 1
}

# ── 原子替换 ──
sed -i "$SED_UPSTREAM" "$CONF"
[ "$HAVE_ROUTER" = "1" ] && sed -i "$SED_ROUTER" "$ROUTER_CONF"

# ── 切换后强校验：三切流点必须全部指向目标色 ──
FAIL=0
sed -n "/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/p" "$CONF" \
  | grep -q "server 127.0.0.1:${PORT};" \
  || { echo "校验失败: $CONF 未指向 :$PORT" >&2; FAIL=1; }
if [ "$HAVE_ROUTER" = "1" ]; then
  grep -q "server 127\.0\.0\.1:${PORT} max_fails=2 fail_timeout=10s;" "$ROUTER_CONF" \
    || { echo "校验失败: app_pool primary 未指向 :$PORT" >&2; FAIL=1; }
  grep -q "server 127\.0\.0\.1:${OTHER} backup;" "$ROUTER_CONF" \
    || { echo "校验失败: app_pool backup 未指向 :$OTHER" >&2; FAIL=1; }
  [ "$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:'"${PORT}"'";[[:space:]]*$' "$ROUTER_CONF" || true)" = "2" ] \
    || { echo "校验失败: 独立 set \$api_backend 默认行未全部指向 :$PORT（应为 2 处）" >&2; FAIL=1; }
  [ "$(grep -cE '^[[:space:]]*set \$api_backend "127\.0\.0\.1:'"${OTHER}"'";[[:space:]]*$' "$ROUTER_CONF" || true)" = "0" ] \
    || { echo "校验失败: 仍残留指向 :$OTHER 的独立 set \$api_backend 默认行" >&2; FAIL=1; }
fi
[ "$FAIL" = "0" ] || { echo "三切流点一致性校验失败" >&2; rollback; }

# ── 校验通过才 reload（nginx -t 失败自动回滚；未 reload 前流量仍在原色，安全）──
if ! nginx -t; then
  echo "nginx -t 校验失败，中止切流（自动回滚）" >&2
  rollback
fi

nginx -s reload
echo "upstream 已切换 :${PORT}（三切流点一致，reload 完成）"
