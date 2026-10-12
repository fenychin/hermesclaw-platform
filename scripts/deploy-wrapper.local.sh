#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Windows 本地蓝绿部署 wrapper（仅本地兼容层；服务器上直接跑 deploy-bluegreen.sh）
#
# 解决 Windows(Git Bash) 直跑 scripts/deploy-bluegreen.sh 的两个坑：
#   1) Windows 无 python3 命令（或为 Microsoft Store 占位 stub）→
#      在 .tmp-shim/ 生成 python3 shim 转发到 python
#      （deploy-bluegreen.sh 本地管道会调用 python3 解析 deployed.json）
#   2) Windows OpenSSH 不支持 ControlMaster → SSH_DISABLE_CM=1 关闭连接复用
#
# 用法（参数原样转发给 deploy-bluegreen.sh）：
#   ./scripts/deploy-wrapper.local.sh status
#   ./scripts/deploy-wrapper.local.sh green <sha>
#   ./scripts/deploy-wrapper.local.sh promote
#   ./scripts/deploy-wrapper.local.sh rollback
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# ── 1) python3 shim：Windows 只有 python（或 python3 是 Store stub）──
if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import sys' >/dev/null 2>&1; then
  SHIM_DIR="$ROOT/.tmp-shim"
  mkdir -p "$SHIM_DIR"
  cat > "$SHIM_DIR/python3" <<'EOF'
#!/bin/sh
exec python "$@"
EOF
  chmod +x "$SHIM_DIR/python3"
  export PATH="$SHIM_DIR:$PATH"
fi
command -v python >/dev/null 2>&1 || { echo "✗ 缺少 python：请安装 Python 并加入 PATH" >&2; exit 1; }

# ── 2) 关闭 SSH ControlMaster（Windows OpenSSH 不支持）──
export SSH_DISABLE_CM=1

exec bash "$ROOT/scripts/deploy-bluegreen.sh" "$@"
