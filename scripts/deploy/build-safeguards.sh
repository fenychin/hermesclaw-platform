#!/usr/bin/env bash
# 构建安全护栏（2026-10-28 两次 §13.10 同型事故后的结构性修复）
# 由 per-SHA 构建脚本在进入 docker build 之前 source 调用：
#   source /tmp/build-safeguards.sh <SHA>
#
# 三道防线：
#   1. 磁盘预清理：删除未被任何容器引用的旧候选镜像（保留活跃色 + 目标 SHA）
#   2. cgroup 资源隔离：构建容器限 2 核 / 6G 内存（cgroup v1 cpu/memory controller，
#      docker build --cgroup-parent=buildlimit）——编译期 load 贡献上限 ~2，超内存
#      先 OOM 构建自身，绝不波及活跃服务（结构性消除饥饿根因，非事后看门狗）
#   3. 看门狗预挂：systemd-run 瞬时单元，服务影响导向触发（绿色健康/公网自测连续
#      失败/load>120），触发即杀构建并自动拉回容器；触发一次即退出，存活 30 分钟
#
# 依赖：目标 SHA 参数；/tmp/build-watchdog.sh 已上传；cgroup v1（cpu/memory controller）

set -euo pipefail
SHA="${1:?usage: build-safeguards.sh <target-sha>}"
ACTIVE_COLOR="$(cat /opt/hermesclaw/active-color 2>/dev/null || echo green)"

echo '=== safeguards 1/3: disk pre-clean (retire superseded candidate images) ==='
active_image="$(docker inspect --format '{{.Image}}' "hermesclaw-app-$ACTIVE_COLOR" 2>/dev/null || echo '')"
for tag in $(docker images --format '{{.Tag}}' hermesclaw-app 2>/dev/null); do
  [ "$tag" = "$SHA" ] && continue
  image_id="$(docker images --format '{{.ID}}' "hermesclaw-app:$tag")"
  [ "$image_id" = "$active_image" ] && continue
  if ! docker ps -q --filter "ancestor=hermesclaw-app:$tag" 2>/dev/null | grep -q .; then
    echo "  rmi hermesclaw-app:$tag (not in use, not active)"
    docker rmi "hermesclaw-app:$tag" "ghcr.io/fenychin/hermesclaw-app:$tag" >/dev/null 2>&1 || true
  fi
done
docker image prune -f >/dev/null 2>&1 || true
avail=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
echo "  disk avail after pre-clean: ${avail}G"
if [ "$avail" -lt 10 ]; then
  echo '  ABORT: disk < 10G even after pre-clean (§13.3)'
  exit 1
fi

echo '=== safeguards 2/3: cgroup v1 resource isolation (2 cores / 6G) ==='
# 幂等创建；cgroupfs 重启即失，故每次构建前重建
mkdir -p /sys/fs/cgroup/cpu/buildlimit 2>/dev/null || true
if [ -w /sys/fs/cgroup/cpu/buildlimit/cpu.cfs_quota_us ]; then
  echo 200000 > /sys/fs/cgroup/cpu/buildlimit/cpu.cfs_quota_us    # 2.0 core
  echo 100000 > /sys/fs/cgroup/cpu/buildlimit/cpu.cfs_period_us
  mkdir -p /sys/fs/cgroup/memory/buildlimit 2>/dev/null || true
  echo 6442450944 > /sys/fs/cgroup/memory/buildlimit/memory.limit_in_bytes  # 6G
  CGROUP_ARGS=(--cgroup-parent buildlimit)
  echo '  buildlimit ready: cpu=2 cores, mem=6G (--cgroup-parent will apply)'
else
  CGROUP_ARGS=()
  echo '  WARN: cgroup cpu controller not writable — falling back to watchdog-only'
fi

echo '=== safeguards 3/3: arm service-protection watchdog (systemd transient unit) ==='
if command -v systemd-run >/dev/null 2>&1; then
  systemctl reset-failed "build-watchdog-$SHA" 2>/dev/null || true
  rm -f "/tmp/watchdog-fired-$SHA"
  systemd-run --unit="build-watchdog-$SHA" --setenv=HOME=/root \
    /tmp/build-watchdog.sh "$SHA" >/dev/null && \
    echo "  watchdog armed: build-watchdog-$SHA"
else
  setsid nohup /tmp/build-watchdog.sh "$SHA" >"/tmp/watchdog-$SHA.log" 2>&1 &
  echo '  watchdog armed: setsid fallback'
fi

# 导出给调用方：docker build 追加参数
export BUILD_SAFEGUARD_CGROUP_ARGS="${CGROUP_ARGS[*]:-}"
echo "=== safeguards ready (cgroup args: ${BUILD_SAFEGUARD_CGROUP_ARGS:-none}) ==="
