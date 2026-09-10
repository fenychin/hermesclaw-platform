#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 镜像特性探针 —— 防止"从缺少某项修复的分支构建"导致功能静默丢失
#
# 背景（2026-09-10 真实事故）：
#   动态浏览器修复合并前，并发的另一个会话从自己的分支构建了 72c5b54b 并覆盖了活跃色，
#   该镜像不含 BrowserSession.exportStorageState → 线上"每次打开仍要重新登录"的症状复现，
#   而部署流程全程绿灯（构建成功、健康检查通过、版本号正确）。症状与原因之间没有任何
#   自动信号，"功能静默丢失"因此骗过了一次人工验证。
#
# 本探针在部署前/后对**镜像内容**做能力断言：只要镜像里缺少必需能力就非零退出，
# 可直接被 deploy 脚本或 CI 用作门禁：
#   scripts/verify-image-features.sh ghcr.io/fenychin/hermesclaw-app:<sha>
#   VNC 模式下额外校验隔离锁能力（见 BROWSER_VNC_REQUIRED=1）
#
# 用法：
#   verify-image-features.sh <image:tag>            # 基础能力
#   BROWSER_VNC_REQUIRED=1 verify-image-features.sh <image:tag>   # VNC 模式必查
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

IMAGE="${1:-}"
[ -n "$IMAGE" ] || { echo "用法: $0 <image:tag>"; exit 2; }
BROWSER_VNC_REQUIRED="${BROWSER_VNC_REQUIRED:-1}"
FAILED=0

chk() {
  local name="$1"; shift
  if docker run --rm --entrypoint sh "$IMAGE" -c "$*" >/dev/null 2>&1; then
    echo "  ✅ PASS  $name"
  else
    echo "  ❌ FAIL  $name"
    FAILED=$((FAILED + 1))
  fi
}

echo "=== 镜像特性探针: $IMAGE ==="
chk "web: 会话回收器路由 /api/cron/browser-session-reaper" \
  "grep -rl 'browser-session-reaper' /app/apps/web/.next/server | head -1 | grep -q ."
chk "web: 过期会话回收语义（stopReason=reaper_expired，仅新回收器写入）" \
  "grep -rl 'reaper_expired' /app/apps/web/.next/server | head -1 | grep -q ."
chk "web: 内网/保留地址判定收敛（isPrivateOrReservedHost）" \
  "grep -rl 'isPrivateOrReservedHost' /app/apps/web/.next/server | head -1 | grep -q ."

if [ "$BROWSER_VNC_REQUIRED" = "1" ]; then
  chk "agent-os: BrowserSession.exportStorageState（VNC Cookie 记忆闭环；缺失=回到「每次都要重新登录」）" \
    "grep -rl 'exportStorageState' /app/packages/agent-os/dist | head -1 | grep -q ."
  chk "agent-os: 共享容器独占锁 /session/acquire（账户级 Cookie 隔离）" \
    "grep -rl 'session/acquire' /app/packages/agent-os/dist | head -1 | grep -q ."
  chk "web: 与旧版容器兼容的 /clear 回退路径" \
    "grep -rl '旧版容器' /app/packages/agent-os/dist | head -1 | grep -q ."
else
  echo "  ⏭️  SKIP  VNC 相关能力检查（BROWSER_VNC_REQUIRED=0）"
fi

if [ "$FAILED" -eq 0 ]; then
  echo "=== 结果: ALL PASS ==="
  exit 0
fi
echo "=== 结果: FAIL($FAILED) —— 该镜像缺少必需能力，禁止部署 ==="
exit 1
