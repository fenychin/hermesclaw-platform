#!/bin/sh
# =============================================================================
# 服务端视口初始化 + x11vnc 启动器（2026-09-16 卡顿根治）
#
# 背景：Xvfb 以 4096x4096 启动以撑大 RandR maximum（orchestrator 的 resize
# 校验上限是 4096，必须保证大屏面板 enlarge 不被 maximum 卡死）。但初始
# 画面不能停在 4096x4096（带宽/内存浪费 16 倍），所以本脚本在 x11vnc 启动
# 前把 RandR mode 切回配置的目标分辨率（SCREEN_WIDTH x SCREEN_HEIGHT）。
#
# 为什么用 mode 切换而不是 xrandr --fb：实测（Xvfb + xrandr 0.9.16）--fb 在
# 缩小方向必然失败（X 拒绝把 fb 缩到 CRTC 当前 mode 之下，RRSetCrtcConfig
# BadValue）；mode 切换原子重建帧缓冲并发出标准 RandR 事件，缩放双向可用。
#
# 时序保证：mode 切换完成后才 exec x11vnc，x11vnc 以目标分辨率初始化，
# 后续 resize 由 orchestrator 经 docker exec 完成（与 T 前缀 mode 命名一致）。
# =============================================================================
set -u
export HOME=/root
D=${DISPLAY:-:99}
W=${SCREEN_WIDTH:-1280}
H=${SCREEN_HEIGHT:-800}

i=0
until /usr/bin/xrandr --display "$D" --current >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 40 ]; then
    echo "[vnc-setup] X 未就绪（等待超时 20s），跳过分辨率切换" >&2
    break
  fi
  sleep 0.5
done

M="T${W}x${H}"
# Xvfb 不渲染真实时序，modeline 用简化公式（blanking 单调合法 + 固定 60Hz 时钟）
# 即可；同名 newmode 重复注册报 BadName，吞掉（容器重启后 mode 表是干净的，一般不会重名）
/usr/bin/xrandr --display "$D" --newmode "$M" 60.00 "$W" $((W + 40)) $((W + 100)) $((W + 160)) "$H" $((H + 3)) $((H + 10)) $((H + 40)) -hsync +vsync 2>/dev/null || true
/usr/bin/xrandr --display "$D" --addmode screen "$M" 2>/dev/null || true
if /usr/bin/xrandr --display "$D" --output screen --mode "$M" 2>/dev/null; then
  echo "[vnc-setup] 屏幕已切换到 ${W}x${H}（mode=$M，RandR maximum 保持 4096x4096）"
else
  echo "[vnc-setup] 分辨率切换失败，保持 Xvfb 初始尺寸（不影响功能，仅多耗带宽）" >&2
fi

# x11vnc 参数与原 supervisord.conf 中的配置基本一致（去掉了 -threads）。
# 注意 1：绝不能加 -randr —— 本镜像 x11vnc 0.9.16-9（bookworm）不认该选项，
#   传入即 exit 1，supervisord 重试 10 次后 FATAL（2026-09-16 生产已踩坑）。
#   0.9.16 的 RandR 事件监听（check_xrandr_event）是默认内建行为，无需开关。
# 注意 2：绝不能用 -threads —— RandR 切换触发 rfbNewFramebuffer 重建 fb 时，
#   线程模式不稳定（x11vnc 自带警告），重建后更新扫描彻底死亡，VNC 画面永久
#   冻结（2026-09-16 实测：切换后 bench 帧率归零）；单线程吞吐损失约 6%，
#   可忽略。原 supervisord.conf 的 -threads 同步移除。
# 2026-10-20 带宽适配（生产上行仅 ~5Mbps 实测）：滚动 = 整个视口连续变化，
# DAMAGE 增量在滚动场景下仍输出全屏矩形；wait=10/defer=30 的批次节奏需要
# 2~4MB/s，管道只有 ~0.6MB/s → 4~7 倍超载（用户反馈滚动卡顿严重）。
#   -wait 40         更新处理节奏放宽（限帧 ~7fps，滚动从幻灯片级恢复可看）
#   -deferupdate 150 批次窗口拉大：150ms 内的多次变化合并为一次推送
# ⚠️ 禁止加 -quality/-q：本镜像 Debian x11vnc 0.9.16 构建不认该选项
#   （libvncserver 拒收 → "unrecognized option(s)" 直接退出 → supervisord
#   3 次快速重试后 FATAL → VNC 黑屏，2026-10-20 生产已踩坑并回退）。
# 根治手段是提升服务器公网带宽（≥20Mbps 后可回调本参数），见 §13.4 复盘。
exec /usr/bin/x11vnc -display "$D" -forever -shared ${X11VNC_AUTH_ARGS:-} -rfbport 5900 -cursor arrow -wait 40 -deferupdate 150 -wireframe -nodpms -rfbwait 120000
