#!/usr/bin/env bash
# 构建期服务保护看门狗（§13.9.1 合规：声明退出条件与最大时长，触发一次即退出）
#
# 触发条件（服务影响导向，非 load 数字——编译期 load 60 属常态）：
#   A. 活跃色 loopback /api/health 连续 2 次失败（间隔 15s）
#   B. 公网自测（本机经 129 反代回环）连续 3 次失败
#   C. load1 > 120（绝对兜底）
# 触发动作：pkill docker build → 拉起全部 sidecar + 双色容器 → 写标记文件退出
# 退出条件：构建进程消失（正常结束或已被杀）→ 立即退出；最长存活 30 分钟
#
# 用法：systemd-run 瞬时单元托管（须与 SSH 会话解耦，构建脚本启动后立即执行）

SHA="${1:-unknown}"
MARKER="/tmp/watchdog-fired-${SHA}"
# 活跃色可能是 blue(3002) 或 green(3001)：写死 green 会在 blue 活跃时把正常
# 构建误判为「活跃色健康失败」并杀掉（2026-11-11 切色后修正）。
ACTIVE_COLOR="$(cat /opt/hermesclaw/active-color 2>/dev/null || echo green)"
case "$ACTIVE_COLOR" in
  *'"active": "blue"'*|*'"active":"blue"'*) ACTIVE_PORT=3002 ;;
  *) ACTIVE_PORT=3001 ;;
esac
ACTIVE="http://127.0.0.1:${ACTIVE_PORT}/api/health"
PUBLIC="https://os.acadai.cn/api/health"
DEADLINE=$(( $(date +%s) + 1800 ))   # 最长 30 分钟
GRACE_DEADLINE=$(( $(date +%s) + 180 ))  # 宽限 3 分钟等构建进程出现
greenFail=0; pubFail=0; buildSeen=0

echo "[watchdog] armed for build $SHA at $(date +%H:%M:%S)"

while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  # 退出条件：构建进程已消失（宽限期内尚未出现则继续等，超宽限期仍未出现才退出）
  if ! pgrep -f "docker build" >/dev/null 2>&1; then
    if [ "$buildSeen" = "0" ] && [ "$(date +%s)" -lt "$GRACE_DEADLINE" ]; then
      sleep 15; continue
    fi
    echo "[watchdog] build process gone — exit $(date +%H:%M:%S)"
    exit 0
  fi
  buildSeen=1

  # C. load 绝对兜底
  load1=$(awk '{print int($1)}' /proc/loadavg)
  if [ "$load1" -gt 120 ]; then
    echo "[watchdog] TRIGGER C: load1=$load1 — killing build $(date +%H:%M:%S)"
    pkill -f "docker build" 2>/dev/null
    break
  fi

  # A. 活跃色健康
  code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$ACTIVE" 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then greenFail=0; else greenFail=$((greenFail+1)); fi
  if [ "$greenFail" -ge 2 ]; then
    echo "[watchdog] TRIGGER A: active($ACTIVE_PORT) health fail x2 (last=$code) — killing build $(date +%H:%M:%S)"
    pkill -f "docker build" 2>/dev/null
    break
  fi

  # B. 公网自测（经 129 反代全链路）
  pcode=$(curl -sk -o /dev/null -m 6 -w '%{http_code}' "$PUBLIC" 2>/dev/null || echo 000)
  if [ "$pcode" = "200" ]; then pubFail=0; else pubFail=$((pubFail+1)); fi
  if [ "$pubFail" -ge 3 ]; then
    echo "[watchdog] TRIGGER B: public self-test fail x3 (last=$pcode) — killing build $(date +%H:%M:%S)"
    pkill -f "docker build" 2>/dev/null
    break
  fi

  sleep 15
done

# 触发后恢复动作：拉起 sidecar 与双色容器（构建脚本停了 sidecar）
sleep 3
docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 >/dev/null 2>&1
docker start hermesclaw-app-green hermesclaw-app-blue >/dev/null 2>&1
date > "$MARKER"
echo "[watchdog] fired for build $SHA — sidecars+apps restarted, marker written $(date +%H:%M:%S)"
