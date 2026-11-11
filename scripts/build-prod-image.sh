#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 生产镜像构建包装器 —— 唯一允许的构建入口
#
# 为什么必须存在（2026-09-11 生产 503 事故）：
#   在同一台 7.4G 内存的机器上，于「活跃色 + 回滚色 + postgres + hermes + 4 个 sidecar」
#   全部在跑的情况下发起 `next build`（Dockerfile 默认堆上限 4096MB），叠加并发构建风险，
#   内存与 swap 被打穿 → sshd 拿不到 banner、应用容器不可达（nginx 503）→
#   只能靠阿里云控制台强制重启 ECS 才恢复。
#
# 本包装器把三道保险固化下来，任何构建都必须走它：
#   1) 全局排他锁（flock）—— 结构上不可能出现两个并发构建
#   2) 资源闸门（preflight-build-gate.sh）—— 内存 / 磁盘 / swap 不达标直接拒绝
#   3) 构建期只保留活跃色 —— 候选色与 sidecar 先停，落实 Dockerfile §13.3 的安全配方
#      （Dockerfile 已强制 pnpm build --concurrency=1 串行，避免多包堆内存叠加）
#   进程退出时自动恢复被停掉的 sidecar（构建失败也一样，防重演 sidecar 停机 27 分钟）。
#
# 用法：
#   bash scripts/build-prod-image.sh <sha|ref>          # 完整流程（构建期停 sidecar + 候选色）
#   SKIP_STOP=1 bash scripts/build-prod-image.sh <ref>   # 只构建、不动容器（须自行保证内存余量 ≥4.5G）
#   NO_RESTORE=1 ...                                    # 构建后不自动恢复 sidecar（由部署脚本接管）
#
# 产物：ghcr.io/fenychin/hermesclaw-app:<sha8> 与 hermesclaw-app:<sha8>
# 退出码：0 成功；1 锁被占；2 参数错；3 闸门未过；4 git/构建失败
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

REF="${1:-}"
if [ -z "$REF" ]; then
  echo "用法: $0 <sha|ref>    （环境变量：SKIP_STOP=1 / NO_RESTORE=1 / MIN_MEM_MB=… / MIN_DISK_GB=…）"
  exit 2
fi

REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOCK=/var/lock/hermesclaw-build.lock
SIDECARS='docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1'

# ── 保险 1：全局排他构建锁 ──────────────────────────────────────────────────
mkdir -p "$(dirname "$LOCK")"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo '❌ 已有构建持有排他锁 —— 拒绝并发构建（两个 next build 叠加必然打穿内存与 swap）'
  echo "   锁文件: $LOCK"
  exit 1
fi
printf 'pid=%s ref=%s at=%s\n' "$$" "$REF" "$(date -u +%FT%TZ)" >&9
echo "=== 已获得构建排他锁 ($LOCK, pid=$$) ==="

STOPPED=0
restore() {
  rc=$?
  if [ "$STOPPED" = '1' ] && [ "${NO_RESTORE:-0}" != '1' ]; then
    echo '=== 恢复构建期停掉的 sidecar ==='
    # shellcheck disable=SC2086
    docker start $SIDECARS 2>/dev/null || true
  fi
  echo "=== 构建包装器退出（rc=$rc）==="
  return "$rc"
}
trap restore EXIT

# ── 解析 sha ────────────────────────────────────────────────────────────────
cd "$REPO" || exit 4
git config gc.auto 0 2>/dev/null || true
FULL_SHA=$(git rev-parse --verify "${REF}^{commit}" 2>/dev/null) || { echo "❌ 无法解析 ref: $REF"; exit 4; }
SHA=$(git rev-parse --short=8 "$FULL_SHA")
WT_DIR="/opt/hermesclaw/repo-$SHA"
echo "  ref=$REF  full=$FULL_SHA  tag=$SHA"

# ── 保险 2a：停容器前的硬检查（磁盘/并发构建/swap；内存此时只提示，否则会死锁）──
# shellcheck disable=SC2086
if ! SKIP_MEM_CHECK=1 bash "$(dirname "$0")/preflight-build-gate.sh"; then
  echo '=== 闸门未通过，构建中止（不消耗任何资源、也不停任何容器）==='
  exit 3
fi

# ── 保险 3：构建期只保留活跃色 ──────────────────────────────────────────────
COLORS=$(docker ps --format '{{.Names}}' | grep -c '^hermesclaw-app-' || true)
ACTIVE=$(sed -n 's/.*"active"[[:space:]]*:[[:space:]]*"\([a-z]*\)".*/\1/p' /opt/hermesclaw/active-color 2>/dev/null | head -1)
ACTIVE="${ACTIVE:-green}"
echo "  运行中的应用色: ${COLORS:-0}，当前活跃色: $ACTIVE"

if [ "${SKIP_STOP:-0}" != '1' ]; then
  CANDIDATE=$([ "$ACTIVE" = 'green' ] && echo blue || echo green)
  echo "=== 停候选色 $CANDIDATE 与非核心 sidecar（活跃色 $ACTIVE 全程不动，继续承接公网流量）==="
  docker stop -t 5 "hermesclaw-app-$CANDIDATE" 2>/dev/null || true
  # shellcheck disable=SC2086
  docker stop -t 5 $SIDECARS 2>/dev/null || true
  STOPPED=1
  free -m | head -2
fi

# ── 保险 2b：腾出内存后的全量硬检查（内存下限在这里才真正生效）────────────────
# shellcheck disable=SC2086
if ! bash "$(dirname "$0")/preflight-build-gate.sh"; then
  echo '=== 停容器后仍不达标，构建中止（避免重演 OOM）==='
  exit 3
fi

# ── 构建 ────────────────────────────────────────────────────────────────────
echo '=== 准备 worktree（禁止污染 /opt/hermesclaw/repo 共享工作区）==='
if [ -d "$WT_DIR" ]; then git worktree remove --force "$WT_DIR" >/dev/null 2>&1 || true; fi
git worktree add --detach "$WT_DIR" "$FULL_SHA" || exit 4
cd "$WT_DIR" || exit 4
git log --oneline -1

get() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
VNC_PASSWORD="$(get VNC_PASSWORD)"
TURNSTILE_KEY="$(get NEXT_PUBLIC_TURNSTILE_SITE_KEY)"
GOOGLE_OAUTH_ENABLED="$(get NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED)"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "=== 开始构建（IMAGE_TAG=$SHA, BUILD_TIME=$BUILD_TIME）==="
date
docker build --progress=plain \
  --build-arg GIT_SHA="$SHA" \
  --build-arg BUILD_TIME="$BUILD_TIME" \
  --build-arg NEXT_PUBLIC_APP_URL="https://os.acadai.cn" \
  --build-arg NEXT_PUBLIC_GIT_SHA="$SHA" \
  --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY="$TURNSTILE_KEY" \
  --build-arg NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED="${GOOGLE_OAUTH_ENABLED:-false}" \
  --build-arg VNC_PASSWORD="$VNC_PASSWORD" \
  -t "ghcr.io/fenychin/hermesclaw-app:$SHA" \
  -t "hermesclaw-app:$SHA" \
  -f docker/Dockerfile . 2>&1 | tail -25
rc=${PIPESTATUS[0]}
date
df -h / | tail -1
if [ "$rc" -ne 0 ]; then
  echo "❌ 构建失败（docker build rc=$rc）"
  exit 4
fi

echo "=== 构建成功: hermesclaw-app:$SHA ==="

# ── 构建后卫生：回收 BuildKit 缓存 ────────────────────────────────────────────
# 2026-09-11 实测（不是猜测）：一次构建把 build cache 堆到 17.68GB 后，
#   dockerd 自身 RSS 达到 4618MB（构建缓存元数据被 dockerd 进程持有），
#   宿主机 available 只剩 954MB、swap 已用 1110MB，看起来就像内存被吃光；
#   执行 `docker builder prune -af` 后 dockerd 立刻回落到 1191MB、
#   available 回到 4308MB、swap 降到 186MB，同时磁盘 20GB → 29GB。
#   这正是"构建后主机变得脆弱、再来一次操作就 503"的隐藏成因之一。
# 代价：下一次构建失去增量缓存、更慢（本次实测冷/半冷构建约 13 分钟，仍可接受）。
# 可用 POST_BUILD_PRUNE=0 显式跳过（例如紧接着还要连build第二个镜像）。
if [ "${POST_BUILD_PRUNE:-1}" = '1' ]; then
  echo '=== 构建后卫生：回收 BuildKit 缓存（释放 dockerd 持有的内存 + 磁盘）==='
  KEEP="${POST_BUILD_PRUNE_KEEP:-2GB}"
  docker builder prune -f --keep-storage "$KEEP" 2>&1 | tail -2
  echo "  dockerd 内存: $(grep VmRSS /proc/$(pgrep -x dockerd | head -1)/status 2>/dev/null | tr -s ' ')"
  echo "  可用内存: $(free -m | awk '/^Mem:/{print $7}')MB  磁盘可用: $(df -h / | awk 'NR==2{print $4}')"
fi

echo "下一步（不在本脚本内）：verify-image-features.sh 验镜像能力 → 起候选色 → 冒烟 → 切换"
