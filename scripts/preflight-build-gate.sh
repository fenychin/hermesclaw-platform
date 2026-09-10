#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 构建前资源闸门（preflight gate）
#
# 事故背景（2026-09-11 生产 503）：
#   在一台 7.4G 内存 / 78% 磁盘占用的单机上发起 `next build`（NODE_OPTIONS 堆上限 4096MB），
#   当时活跃色 (2.5G) + 回滚色 (2.5G) + postgres (1G) + hermes (0.5G) 已在运行，
#   叠加另一个会话可能同时在构建 → 内存/交换被打穿 → sshd 抢不到资源（TCP 可连但拿不到
#   banner）、应用容器不可达（nginx 503），最终只能靠阿里云控制台重启 ECS 才恢复。
#
# 本闸门在任何构建/部署前执行，任一条件不满足即非零退出，拒绝执行：
#   1) 无并发构建（避免两个 build 叠加）
#   2) 可用内存 ≥ 阈值（默认 4500MB，给 build+sidecar+活跃色留余量）
#   3) 根分区可用空间 ≥ 阈值（默认 20GB，构建层+buildx 缓存会吃掉数十 GB）
#   4) swap 使用率不超过阈值（默认 50%，已经在换页说明已经在悬崖边）
#
# 用法：
#   scripts/preflight-build-gate.sh            # 检查本机（在服务器上执行）
#   MIN_MEM_MB=5500 MIN_DISK_GB=25 scripts/preflight-build-gate.sh
#   SKIP_MEM_CHECK=1 scripts/preflight-build-gate.sh   # 内存项仅提示不判定
#
# SKIP_MEM_CHECK 的存在理由（否则会死锁）：构建前必须「先停候选色与 sidecar 才能腾出内存」，
# 而停容器本身是资源操作。因此 build-prod-image.sh 先用 SKIP_MEM_CHECK=1 做一次
# 磁盘/锁/swap 硬检查（此时内存只提示），停完容器后再用默认模式做全量硬检查。
# 这样既不放过磁盘与并发构建这类「停容器也救不了」的问题，又能在腾出内存后真正卡住内存下限。
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

MIN_MEM_MB="${MIN_MEM_MB:-4500}"
MIN_DISK_GB="${MIN_DISK_GB:-20}"
MAX_SWAP_PCT="${MAX_SWAP_PCT:-50}"
SKIP_MEM_CHECK="${SKIP_MEM_CHECK:-0}"

fail=0
say() { printf '  %s\n' "$*"; }

echo '=== 构建前资源闸门 ==='

# 1) 并发构建
# 注意：`pgrep -c` 无匹配时会同时「打印 0」并「返回非零」，直接 `|| echo 0` 会得到两行 "0"
# → `[: 0\n0: integer expression expected`。统一用 tr 清洗，只保留数字。
BUILDS=$(pgrep -fc 'docker build|buildx build' 2>/dev/null | tr -dc '0-9' | head -c 8)
BUILDS="${BUILDS:-0}"
if [ "${BUILDS:-0}" -gt 0 ]; then
  say "❌ 已有 ${BUILDS} 个构建进程在跑 —— 禁止并发构建（两个 build 叠加必然打穿内存）"
  pgrep -af 'docker build|buildx build' | head -3 | sed 's/^/      /'
  fail=1
else
  say "✅ 无并发构建"
fi

# 2) 可用内存
AVAIL_MB=$(free -m | awk '/^Mem:/{print $7}')
if [ "$SKIP_MEM_CHECK" = '1' ]; then
  say "ℹ️  可用内存 ${AVAIL_MB}MB（本轮跳过判定；停候选色/sidecar 后再硬检查，阈值 ${MIN_MEM_MB}MB）"
elif [ "${AVAIL_MB:-0}" -lt "$MIN_MEM_MB" ]; then
  say "❌ 可用内存 ${AVAIL_MB}MB < 阈值 ${MIN_MEM_MB}MB"
  fail=1
else
  say "✅ 可用内存 ${AVAIL_MB}MB（阈值 ${MIN_MEM_MB}MB）"
fi

# 3) 磁盘
FREE_GB=$(df -BG / | awk 'NR==2{gsub("G","",$4); print $4}')
if [ "${FREE_GB:-0}" -lt "$MIN_DISK_GB" ]; then
  say "❌ 根分区可用 ${FREE_GB}GB < 阈值 ${MIN_DISK_GB}GB（构建层 + buildx 缓存会再吃 10-30GB）"
  fail=1
else
  say "✅ 根分区可用 ${FREE_GB}GB（阈值 ${MIN_DISK_GB}GB）"
fi

# 4) swap 水位
SWAP_TOTAL=$(free -m | awk '/^Swap:/{print $2}')
SWAP_USED=$(free -m | awk '/^Swap:/{print $3}')
if [ "${SWAP_TOTAL:-0}" -gt 0 ]; then
  SWAP_PCT=$(( SWAP_USED * 100 / SWAP_TOTAL ))
  if [ "$SWAP_PCT" -gt "$MAX_SWAP_PCT" ]; then
    say "❌ swap 已用 ${SWAP_USED}MB/${SWAP_TOTAL}MB (${SWAP_PCT}%) > ${MAX_SWAP_PCT}% —— 已在换页，构建会直接触发风暴"
    fail=1
  else
    say "✅ swap 使用 ${SWAP_USED}MB/${SWAP_TOTAL}MB (${SWAP_PCT}%)"
  fi
else
  say "ℹ️  未启用 swap"
fi

# 5) 额外提示：当前应用色数量（两个色都在跑时构建风险最高）
COLORS=$(docker ps --format '{{.Names}}' 2>/dev/null | grep -c '^hermesclaw-app-' || true)
say "ℹ️  运行中的应用色数量: ${COLORS:-0}（建议构建期只保留活跃色）"

if [ "$fail" -ne 0 ]; then
  echo '=== 闸门未通过：拒绝构建。请先停掉回滚色/非核心 sidecar 或换时间窗口 ==='
  exit 1
fi
echo '=== 闸门通过，可以构建 ==='
exit 0
