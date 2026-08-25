#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# P2（2026-08-24）：Nginx 蓝绿切流脚本 —— 服务器部署模板
#
# 作用：把 Nginx upstream 目标端口原子切换为 <3000|3001>，reload 后旧 worker
#       等存量连接结束、新 worker 承接新连接 → 用户无感（Nginx reload 不断连接）。
#
# 部署位置：/opt/hermesclaw/switch-upstream.sh（由 deploy-quick.sh --promote/--rollback 调用）
# 前置条件：
#   - 宝塔 Nginx 的站点配置中 / location 引用 upstream 块 hermesclaw_app
#   - upstream 块只含一个 server（位于 HERMESCLAW_ACTIVE_PORT-BEGIN/END 标记间），
#     该标记块由本脚本 sed 原子替换，禁止手工编辑。
#
# 用法：
#   switch-upstream.sh 3000   # 切到 app-blue
#   switch-upstream.sh 3001   # 切到 app-green
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

PORT="${1:?用法: switch-upstream.sh <3000|3001>}"
# 服务器为标准 nginx（非宝塔），conf.d 通过 /etc/nginx/conf.d/*.conf glob 加载。
# 若服务器目录不同，改这里；务必与 nginx -T 实际的 include 位置一致。
CONF="${HERMESCLAW_NGINX_CONF:-/etc/nginx/conf.d/hermesclaw-upstream.conf}"

[[ "$PORT" == "3000" || "$PORT" == "3001" ]] || {
  echo "非法端口: $PORT（仅允许 3000 / 3001）" >&2
  exit 1
}

[[ -f "$CONF" ]] || {
  echo "upstream 配置文件不存在: $CONF" >&2
  exit 1
}

# 原子替换 BEGIN/END 标记块内的 server 行
sed -i "/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/{
  s/server[[:space:]]*127.0.0.1:300[01];/server 127.0.0.1:${PORT};/
}" "$CONF"

# 校验通过才 reload（未生效则流量仍在原色，安全回退）
if ! nginx -t; then
  echo "nginx -t 校验失败，中止切流（upstream 仍指向原端口）" >&2
  exit 1
fi

nginx -s reload
echo "upstream 已切换 :${PORT}"