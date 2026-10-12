#!/bin/sh
# =============================================================================
# Chromium 启动器（2026-09-16 卡顿根治）
#
# 等待 vnc-setup.sh 把 RandR mode 切到目标分辨率（SCREEN_WIDTH x SCREEN_HEIGHT）
# 后再启动 Chromium。--start-maximized 依赖真实屏幕尺寸：Xvfb 现在以
# 4096x4096 启动，若不等切换完成就启动，窗口会在 4096 宽度下最大化，
# mode 切换后窗口几何残留（可视区只见左上角一块）。
# =============================================================================
set -u
export HOME=/root
D=${DISPLAY:-:99}
W=${SCREEN_WIDTH:-1280}
H=${SCREEN_HEIGHT:-800}

i=0
while ! /usr/bin/xrandr --display "$D" --current 2>/dev/null | grep -q "current ${W} x ${H}"; do
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then
    echo "[chromium-start] 未等到目标分辨率（超时 30s），按当前屏幕启动" >&2
    break
  fi
  sleep 0.5
done

# 参数与原 supervisord.conf 中的配置逐字一致
exec /usr/bin/chromium ${CHROMIUM_ARGS:-} --no-first-run --no-default-browser-check --remote-debugging-port=9223 --remote-allow-origins=* --user-data-dir=/root/.chromium-profile
