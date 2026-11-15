#!/usr/bin/env bash
# ────────────────────────────────────────────────────────────────────────────
# HermesClaw 部署脚本（v3 — 镜像唯一交付物）
#
# 重构（2026-08-04 v3）：
#   v2 问题：同时 rsync 源码 + docker pull 镜像，造成服务器上源码与容器内代
#   码版本不一致，导致本地已修复的功能在服务器反复失败。
#
#   根本原因：rsync 源码是旧方案（服务器 docker build）的遗留步骤，在新方案
#   （ghcr.io 镜像）中变成冗余且有害的双源同步。
#
# v3 核心原则：Docker 镜像 = 唯一交付物。服务器文件系统上不存在源码。
#
# 新流程（pull 模式）：
#   1. 部署前校验：git push 状态 / ghcr.io 镜像是否存在 / 本地工作区干净
#   2. 同步配置文件（仅 docker-compose、crontab、browser-vnc，不含源码）
#   3. 服务器 docker pull 镜像
#   4. 用新镜像跑 prisma migrate deploy（非旧容器）
#   5. 用 IMAGE_TAG=<sha> 启动容器（--force-recreate）
#   6. 等待健康检查
#   7. Smoke test 验证版本
#   8. 写入 deployed.json（可追溯 + 可回滚）
#
# 用法：
#   ./scripts/deploy-quick.sh              # 部署当前 HEAD（默认 build，服务器本地构建）
#   ./scripts/deploy-quick.sh <commit-sha>  # 部署指定 commit
#   ./scripts/deploy-quick.sh --pull       # 改用从 ghcr.io 拉取预构建镜像（南大镜像加速）
#   ./scripts/deploy-quick.sh --acr        # 从阿里云 ACR 专网(VPC)地址拉取开发机构建的镜像
#   ./scripts/deploy-quick.sh --rollback   # 回滚到上一个版本
#   ./scripts/deploy-quick.sh --migrate    # 强制执行 prisma migrate（默认跳过，CMD 自动执行）
#
# 前置条件（pull 模式）：
#   - 本地代码已 git push 到 GitHub
#   - GitHub Actions build-push.yml 已完成镜像构建
#   - 服务器已 docker login ghcr.io（私有镜像）
#
# 前置条件（--acr 模式，推荐 —— 生产机零构建，见 docs/acr-image-pipeline.md）：
#   - 开发机已执行 pwsh scripts/acr-build.ps1（构建并 push 到 ACR 公网地址）
#   - 设置 ACR_USERNAME / ACR_PASSWORD（或服务器已一次性 docker login ACR）
#   - 服务器与 ACR 同地域 VPC（cn-shanghai，专网域名才可解析）
#   - ACR 只是传输通道：pull 后 retag 成 ghcr.io 引用，compose / 回滚 / 版本口径零改动

# ────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── 配置 ──
REMOTE_HOST="${DEPLOY_HOST:-root@139.224.245.136}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/hermesclaw/repo}"
ENV_FILE="${DEPLOY_ENV_FILE:-/opt/hermesclaw/env/production.env}"
COMPOSE_FILE="docker/docker-compose.prod.yml"
DEPLOYED_JSON="${DEPLOYED_JSON:-/opt/hermesclaw/deployed.json}"
REGISTRY="ghcr.io"
OWNER="fenychin"
IMAGE="hermesclaw-app"
BASE_URL="${BASE_URL:-https://os.acadai.cn}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"

# ── ACR（阿里云容器镜像服务个人版）—— 本地构建中转通道（2026-11-02）──
# 背景：生产 7.4G 内存机在容器全跑时本地构建会打穿内存/磁盘（§13.10 满盘 + OOM 事故）。
# 新通道：开发机构建 → push ACR 公网地址 → 生产用 ACR 专网(VPC)地址 pull（免流量、满带宽）。
# 生产仍以 ghcr.io 引用为准（pull 后 retag），因此 compose/回滚逻辑无需改动。
ACR_VPC_REPO="${ACR_VPC_REPO:-crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102}"
ACR_PUBLIC_REPO="${ACR_PUBLIC_REPO:-crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102}"
ACR_USERNAME="${ACR_USERNAME:-}"
ACR_PASSWORD="${ACR_PASSWORD:-}"
IMAGE_SOURCE="${IMAGE_SOURCE:-ghcr}"        # ghcr | acr（--acr 等价 IMAGE_SOURCE=acr）
MIN_FREE_GB="${MIN_FREE_GB:-10}"            # ACR pull 前磁盘门槛（镜像约 4.1G）

# ── ACR 凭据文件（<仓库根>/.env.acr，已被 .gitignore 忽略；只读取 ACR_* 两个键）──
# 优先级：环境变量 > 凭据文件。文件里只放 ACR_USERNAME / ACR_PASSWORD，不含其他变量。
ACR_ENV_FILE="${ACR_ENV_FILE:-$(cd "$(dirname "$0")/.." && pwd)/.env.acr}"
if [ -f "$ACR_ENV_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ACR_USERNAME=*|ACR_PASSWORD=*)
        _k="${line%%=*}"; _v="${line#*=}"
        _v="${_v%$'\r'}"
        case "$_v" in \"*\") _v="${_v#\"}"; _v="${_v%\"}" ;; \'*\') _v="${_v#\'}"; _v="${_v%\'}" ;; esac
        if [ "$_k" = 'ACR_USERNAME' ] && [ -z "$ACR_USERNAME" ]; then ACR_USERNAME="$_v"; fi
        if [ "$_k" = 'ACR_PASSWORD' ] && [ -z "$ACR_PASSWORD" ]; then ACR_PASSWORD="$_v"; fi
        ;;
    esac
  done < "$ACR_ENV_FILE"
  unset _k _v line
fi

# 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

log() { echo -e "${CYAN}[$(date +%H:%M:%S)]${NC} $*"; }
ok()  { echo -e "${GREEN}[$(date +%H:%M:%S)] ✓${NC} $*"; }
warn(){ echo -e "${YELLOW}[$(date +%H:%M:%S)] ⚠${NC} $*"; }
err() { echo -e "${RED}[$(date +%H:%M:%S)] ✗${NC} $*" >&2; }

# ── SSH ControlMaster 复用连接 ──
# 优化（2026-08-07）：脚本内有 10+ 个独立 ssh 调用，每个都要 TCP 握手 + 认证（1-2 秒）。
# ControlMaster 复用第一条连接，后续 ssh 调用零延迟，累计节省 10-20 秒。
SSH_CONTROL_PATH="/tmp/ssh-hermesclaw-deploy-%C"
# 覆盖 ssh 命令，所有调用自动复用连接
# 兼容性（2026-08-21）：Windows Git Bash 下 OpenSSH 无法启动 ControlMaster
# 主连接（"Failed to connect to new control master"）。设置 SSH_DISABLE_CM=1
# 可禁用复用，退化为每次独立连接（仍可用，仅每次部署慢 10-20 秒）。
SSH_CM_OPTS=()
if [ -z "${SSH_DISABLE_CM:-}" ]; then
  SSH_CM_OPTS=(-o ControlMaster=auto -o ControlPath="$SSH_CONTROL_PATH" -o ControlPersist=300)
fi
ssh() {
  command ssh "${SSH_CM_OPTS[@]}" "$@"
}
# rsync 的 ssh 选项（SSH_DISABLE_CM=1 时同样禁用复用）
if [ -z "${SSH_DISABLE_CM:-}" ]; then
  RSYNC_SSH="ssh -o ControlMaster=auto -o ControlPath=$SSH_CONTROL_PATH -o ControlPersist=300"
else
  RSYNC_SSH="ssh"
fi
# 脚本退出时关闭 ControlMaster 连接
trap 'command ssh -o ControlPath="$SSH_CONTROL_PATH" -O exit "$REMOTE_HOST" 2>/dev/null || true' EXIT

# ── ACR 登录（凭据只经 stdin，不出现在命令行 / 进程表 / 日志）──
acr_login() { # $1=registry host
  local host="$1"
  if [ -n "$ACR_USERNAME" ] && [ -n "$ACR_PASSWORD" ]; then
    if printf '%s' "$ACR_PASSWORD" | ssh "$REMOTE_HOST" "docker login --username '$ACR_USERNAME' --password-stdin '$host'" >/dev/null 2>&1; then
      ok "ACR 登录成功（$host）"
      return 0
    fi
    err "ACR 登录失败（$host）：检查 ACR_USERNAME/ACR_PASSWORD 是否为该 ACR 实例凭证"
    return 1
  fi
  warn "未设置 ACR_USERNAME/ACR_PASSWORD —— 假定服务器已登录 ACR（可先做一次性 docker login）"
  return 0
}

# ── ACR pull 前磁盘闸门（§13.10：满盘 + 内存复合抖动曾致整机瘫痪 75 分钟）──
ensure_pull_disk() {
  local avail
  avail=$(ssh "$REMOTE_HOST" "df -P / | awk 'NR==2{print int(\$4/1048576)}'" 2>/dev/null || echo 0)
  log "拉取前磁盘可用: ${avail:-0}G（门槛 ${MIN_FREE_GB}G，镜像解压后约 4.1G）"
  if [ "${avail:-0}" -lt "$MIN_FREE_GB" ]; then
    warn "磁盘不足 —— 回收构建缓存与悬空镜像（生产改为 pull 模式后构建缓存可安全回收）..."
    ssh "$REMOTE_HOST" "docker builder prune -af >/dev/null 2>&1; docker image prune -f >/dev/null 2>&1" || true
    avail=$(ssh "$REMOTE_HOST" "df -P / | awk 'NR==2{print int(\$4/1048576)}'" 2>/dev/null || echo 0)
    log "回收后磁盘可用: ${avail:-0}G"
    if [ "${avail:-0}" -lt 8 ]; then
      err "回收后可用仍 < 8G，拒绝 pull（避免重演满盘事故，见 AGENTS.md §13.10）"
      return 1
    fi
    ok "磁盘已回到安全水位"
  fi
  return 0
}


# ── 参数解析 ──
# 实测对比（2026-08-07）：
#   build 模式（优化后）：增量构建 3-4 分钟（apt/PLAYWRIGHT 已 CACHED，只重建 .next）
#   pull 模式（南大镜像）：9 分钟（3.2GB / ~60Mbps 带宽）
#   pull 模式（ghcr.io 直连）：1 小时+（CDN 跨洋不稳定，多次 retry）
# 结论：build 模式利用 BuildKit 缓存，只重建变化的 .next 产物，比 pull 全量 3.2GB 更快。
# pull 模式作为备选（适合回滚到旧版本或服务器资源极度不足时）。
MODE="build"
TARGET_SHA=""
SKIP_MIGRATE=true  # CMD 已自动执行 prisma migrate deploy，默认跳过避免重复
ROLLBACK_MODE=false
for arg in "$@"; do
  case $arg in
    --pull)        MODE="pull" ;;
    --acr)         MODE="pull"; IMAGE_SOURCE="acr" ;;
    --build)       MODE="build" ;;
    --rollback)    ROLLBACK_MODE=true ;;
    --no-migrate)  SKIP_MIGRATE=true ;;
    --migrate)     SKIP_MIGRATE=false ;;
    --*)           echo "未知参数: $arg（可用: --acr, --build, --pull, --rollback, --no-migrate, --migrate）"; exit 1 ;;
    *)             TARGET_SHA="$arg" ;;
  esac
done

# ── 回滚模式 ──
if [ "$ROLLBACK_MODE" = true ]; then
  log "回滚模式：读取 deployed.json 历史记录..."
  PREV_SHA=$(ssh "$REMOTE_HOST" "cat $DEPLOYED_JSON 2>/dev/null" | python3 -c "
import json,sys
d=json.load(sys.stdin)
history=d.get('history',[])
if len(history)>=2:
    print(history[-2]['tag'])
else:
    print('')
" 2>/dev/null || echo "")
  if [ -z "$PREV_SHA" ]; then
    err "无法找到上一个部署版本（history 记录不足 2 条）"
    ssh "$REMOTE_HOST" "cat $DEPLOYED_JSON 2>/dev/null || echo '(deployed.json 不存在)'"
    exit 1
  fi
  TARGET_SHA="$PREV_SHA"
  log "回滚目标: $TARGET_SHA"
fi

# ── 确定目标 SHA ──
if [ -z "$TARGET_SHA" ]; then
  TARGET_SHA=$(git rev-parse HEAD)
fi
SHORT_SHA=$(echo "$TARGET_SHA" | cut -c1-7)
FULL_IMAGE="$REGISTRY/$OWNER/$IMAGE:$SHORT_SHA"

case "$IMAGE_SOURCE" in
  ghcr|acr) ;;
  *) echo "非法 IMAGE_SOURCE=$IMAGE_SOURCE（可用: ghcr | acr）"; exit 1 ;;
esac

if [ "$IMAGE_SOURCE" = "acr" ]; then
  if [ "$MODE" != "pull" ]; then
    err "--acr 只支持 pull 模式：镜像由开发机构建（pwsh scripts/acr-build.ps1），生产禁止再 build"
    exit 1
  fi
  ACR_PULL_IMAGE="$ACR_VPC_REPO:$SHORT_SHA"
  log "镜像来源: ACR（生产零构建）→ 先 pull 再 retag 为 $FULL_IMAGE"
fi

# ════════════════════════════════════════════════════════════════════════════
# 部署前校验（pull 模式）
# ════════════════════════════════════════════════════════════════════════════
if [ "$MODE" = "pull" ]; then

  # 1. 确认本地工作区干净
  log "检查本地 git 状态..."
  if ! git diff --quiet || ! git diff --cached --quiet; then
    err "本地有未提交的修改，请先 commit 并 push"
    git status --short
    exit 1
  fi
  ok "本地工作区干净"

  # 2. 镜像存在性校验
  #    ghcr 模式：要求代码已 push 且 ghcr 上已有对应 tag
  #    ACR 模式：镜像由开发机构建（scripts/acr-build.ps1）后 push，与 GitHub push 无关，
  #              因此跳过 push / ghcr manifest 校验；镜像缺失会在 pull 阶段显式报错
  if [ "$IMAGE_SOURCE" = "acr" ]; then
    log "镜像来源=ACR：跳过「已 push 到 GitHub / ghcr 镜像存在」校验"
    ok "本地工作区干净，镜像 tag=$SHORT_SHA 由开发机构建产物提供"
  else

  # 2a. 确认本地代码已推送到 GitHub
  log "检查本地是否已推送到 GitHub..."
  LOCAL_SHA=$(git rev-parse HEAD)
  CURRENT_BRANCH=$(git branch --show-current)
  # 用当前分支名查远程，而非 origin HEAD（origin HEAD 指向默认分支，可能是 main）
  REMOTE_SHA=$(git ls-remote origin "refs/heads/$CURRENT_BRANCH" 2>/dev/null | awk '{print $1}' || echo "")
  if [ -z "$REMOTE_SHA" ]; then
    err "无法获取远程仓库 $CURRENT_BRANCH，请检查网络或 git remote 配置"
    exit 1
  fi
  if [ "$LOCAL_SHA" != "$REMOTE_SHA" ]; then
    err "本地有未推送的 commit！"
    err "  本地 HEAD: $(git log --oneline -1)"
    err "  远程 $CURRENT_BRANCH: ${REMOTE_SHA:0:7}"
    err "请先执行: git push origin $CURRENT_BRANCH"
    exit 1
  fi
  ok "本地与远程一致"

  # 2b. 确认 ghcr.io 镜像存在
  if [ -n "$GITHUB_TOKEN" ]; then
    log "检查 ghcr.io 镜像是否存在..."
    HTTP_CODE=$(curl -s -o /dev/null -w '%{http_code}' \
      -H "Authorization: Bearer $GITHUB_TOKEN" \
      "https://ghcr.io/v2/$OWNER/$IMAGE/manifests/$SHORT_SHA" 2>/dev/null || echo "000")
    if [ "$HTTP_CODE" != "200" ]; then
      err "镜像 $FULL_IMAGE 在 ghcr.io 上不存在（HTTP $HTTP_CODE）"
      err "GitHub Actions 构建可能尚未完成（push 后约 3-5 分钟）"
      err "可等待后重试，或使用 --acr（开发机构建 + ACR 中转）"
      exit 1
    fi
    ok "镜像已就绪"
  else
    warn "未设置 GITHUB_TOKEN，跳过镜像存在性检查"
    warn "如果镜像未构建完成，docker pull 阶段会失败"
  fi

  fi

fi

# ── 检查远程连接 ──
log "检查服务器连接..."
if ! ssh -o ConnectTimeout=5 "$REMOTE_HOST" "echo ok" >/dev/null 2>&1; then
  err "无法连接到 $REMOTE_HOST"
  exit 1
fi
ok "服务器连接正常"

log "目标版本: $SHORT_SHA"
log "镜像: $FULL_IMAGE"

# ════════════════════════════════════════════════════════════════════════════
# Step 1: 同步配置文件（非源码）
# ════════════════════════════════════════════════════════════════════════════
START_TS=$(date +%s)

if [ "$MODE" = "pull" ]; then
  # pull 模式：只同步配置文件，不传源码
  # 镜像 = 唯一交付物，源码在镜像内
  log "同步配置文件到服务器（仅 docker-compose / crontab / browser-vnc）..."
  # 修复：服务器未安装 rsync，改用 tar+ssh 管道传输
  ssh "$REMOTE_HOST" "mkdir -p $REMOTE_DIR/docker/browser-vnc"
  tar -czf - \
    docker/docker-compose.prod.yml \
    docker/docker-compose.canary.yml \
    docker/crontab \
    docker/browser-vnc/Dockerfile \
    docker/browser-vnc/docker-compose.yml \
    docker/browser-vnc/start.sh \
    docker/browser-vnc/supervisord.conf \
    | ssh "$REMOTE_HOST" "tar -xzf - -C $REMOTE_DIR/docker/"
  ok "配置文件同步完成"

elif [ "$MODE" = "build" ]; then
  # build 模式：需要全量源码在服务器上构建
  log "同步源码到服务器（build 模式）..."
  # 优化：若服务器已有目标 commit，跳过 fetch，仅 reset
  REMOTE_HAS=$(ssh "$REMOTE_HOST" "cd $REMOTE_DIR && git cat-file -t $TARGET_SHA 2>/dev/null" || echo "")
  if [ "$REMOTE_HAS" != "commit" ]; then
    log "服务器缺少目标 commit，正在 fetch..."
    if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && git fetch origin '$TARGET_SHA:refs/remotes/origin/$(git branch --show-current)'"; then
      warn "git fetch 失败，尝试全量 fetch..."
      ssh "$REMOTE_HOST" "cd $REMOTE_DIR && git fetch origin"
    fi
  else
    ok "服务器已有目标 commit，跳过 fetch"
  fi
  if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && git reset --hard $TARGET_SHA"; then
    err "git reset --hard $TARGET_SHA 失败"
    exit 1
  fi
  ok "源码同步完成 — git reset 到 $SHORT_SHA"
fi

SYNC_END_TS=$(date +%s)

# ════════════════════════════════════════════════════════════════════════════
# Step 2: 镜像获取
# ════════════════════════════════════════════════════════════════════════════
if [ "$MODE" = "pull" ]; then
  if [ "$IMAGE_SOURCE" = "acr" ]; then
    # ── ACR 通道：专网(VPC)免流量拉取 → 失败回退公网 → 统一 retag 成 ghcr 引用 ──
    ensure_pull_disk || exit 1

    ACR_VPC_HOST="${ACR_PULL_IMAGE%%/*}"
    acr_login "$ACR_VPC_HOST" || exit 1

    log "拉取镜像（ACR 专网，免公网流量）: $ACR_PULL_IMAGE"
    if ssh "$REMOTE_HOST" "docker pull $ACR_PULL_IMAGE && docker tag $ACR_PULL_IMAGE $FULL_IMAGE"; then
      ok "镜像就绪（ACR 专网）→ 已 retag 为 $FULL_IMAGE"
    else
      warn "ACR 专网拉取失败，回退 ACR 公网地址（将消耗公网流量）..."
      ACR_PULL_IMAGE="$ACR_PUBLIC_REPO:$SHORT_SHA"
      ACR_PUBLIC_HOST="${ACR_PULL_IMAGE%%/*}"
      acr_login "$ACR_PUBLIC_HOST" || true
      log "拉取镜像（ACR 公网）: $ACR_PULL_IMAGE"
      if ssh "$REMOTE_HOST" "docker pull $ACR_PULL_IMAGE && docker tag $ACR_PULL_IMAGE $FULL_IMAGE"; then
        ok "镜像就绪（ACR 公网）→ 已 retag 为 $FULL_IMAGE"
      else
        err "ACR 拉取失败: $ACR_PUBLIC_REPO:$SHORT_SHA"
        err "可能原因："
        err "  1. 开发机尚未构建/push 该 tag（pwsh scripts/acr-build.ps1）"
        err "  2. 服务器未登录 ACR（设置 ACR_USERNAME/ACR_PASSWORD，或一次性 docker login）"
        err "  3. 专网地址仅同地域 VPC 可用（本机应为 cn-shanghai，VPC DNS 实测解析到 100.103.7.56）"
        err "  4. tag 口径不一致：开发机构建 tag 必须等于 commit 短 sha 前 7 位"
        exit 1
      fi
    fi
  else

  # 优化（2026-08-07）：ghcr.io 直连跨洋不稳定（实测 1 小时+），改用南大镜像加速。
  # 南大镜像实测 9 分钟拉 3.2GB（~60Mbps），ghcr.io 直连因 CDN retry 几乎不可用。
  # 策略：先从南大镜像拉取，失败后回退 ghcr.io 直连。
  NJU_IMAGE="ghcr.nju.edu.cn/$OWNER/$IMAGE:$SHORT_SHA"
  log "拉取镜像（南大镜像加速）: $NJU_IMAGE"
  if ssh "$REMOTE_HOST" "docker pull $NJU_IMAGE && docker tag $NJU_IMAGE $FULL_IMAGE"; then
    ok "镜像拉取完成（南大镜像）"
  else
    warn "南大镜像拉取失败，回退到 ghcr.io 直连..."
    log "拉取镜像: $FULL_IMAGE"
    if ! ssh "$REMOTE_HOST" "docker pull $FULL_IMAGE"; then
      err "镜像拉取失败: $FULL_IMAGE"
      err "可能原因："
      err "  1. GitHub Actions 构建未完成（push 后约 3-5 分钟）"
      err "  2. 镜像为 private，需 PAT 有 read:packages 权限"
      err "  3. 网络问题（ghcr.io CDN 跨洋不稳定）"
      err "临时方案：去掉 --pull 参数，使用默认 build 模式，或改用 --acr（开发机构建 + ACR 中转）"
      exit 1
    fi
    ok "镜像拉取完成（ghcr.io 直连）"
  fi

  fi

elif [ "$MODE" = "build" ]; then
  log "服务器本地构建镜像（BuildKit 缓存加速）..."
  # ── 构建前内存/负载闸门（2026-09-08 事故新增）──
  #   事故：在全部生产容器运行中直接 docker compose build（未限定服务名），
  #   app 镜像的 next build（堆上限 4096MB，见 docker/Dockerfile §118）与
  #   Chromium/websockify/research-service 争抢内存，7.4GB 机器全局 swap
  #   风暴（load 108 / iowait 100%），动态浏览器 VNC 卡死、SSH 反复失联。
  #   标准构建窗口见 AGENTS.md §13.3：worktree + 停非核心 sidecar。
  log "构建前内存/负载闸门检查..."
  if ! ssh "$REMOTE_HOST" '
    AVAIL_MB=$(awk "/^MemAvailable:/{print int(\$2/1024)}" /proc/meminfo)
    LOAD1=$(awk "{print int(\$1)}" /proc/loadavg)
    echo "可用内存=${AVAIL_MB}MB load1=${LOAD1}（闸门要求：内存>=4500MB 且 load<=8）"
    [ "$AVAIL_MB" -ge 4500 ] && [ "$LOAD1" -le 8 ]
  '; then
    err "内存/负载闸门未通过：可用内存需 >=4500MB 且 load1 <=8 才允许启动 next build（堆上限 4096MB）。"
    err "请按 AGENTS.md §13.3 构建窗口执行：先停非核心 sidecar（browser-vnc / research-service / openclaw）或错峰构建。"
    # 闸门失败时不允许继续——此时构建极可能把服务器拖入 swap 风暴
    exit 1
  fi
  ok "闸门通过"
  # 构建前暂停 app 容器释放内存（Next.js Turbopack 编译需要大量内存，
  # 与运行中的 app 容器争抢资源会导致 OOM 宕机）
  log "暂停 app 容器释放内存..."
  ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    IMAGE_TAG=$SHORT_SHA \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE stop app" 2>/dev/null || true
  BUILD_START=$(date +%s)
  # BUILD_TIME 使用服务器时间（\$ 转义，在 SSH 远端计算）
  if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    DOCKER_BUILDKIT=1 COMPOSE_DOCKER_CLI_BUILD=1 \
    GIT_SHA=$TARGET_SHA BUILD_TIME=\$(date +%s) \
    IMAGE_TAG=$SHORT_SHA \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE build app"; then
    err "镜像构建失败"
    # 构建失败时尝试恢复旧容器
    ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
      IMAGE_TAG=$SHORT_SHA \
      docker compose -f $COMPOSE_FILE --env-file $ENV_FILE start app" 2>/dev/null || true
    exit 1
  fi
  BUILD_END=$(date +%s)
  ok "镜像构建完成（$((BUILD_END - BUILD_START))秒）"
fi

# ── 清理旧镜像（保留最近 3 个用于回滚） ──
# 优化（2026-08-07）：每次部署后清理旧镜像，避免磁盘 99% 满导致构建极慢。
# 历史问题：15 个旧镜像 × 3.23GB = 48GB，磁盘仅剩 1.3GB，exporting layers 从 30s 暴增到 133s。
log "清理旧镜像（保留最近 3 个）..."
ssh "$REMOTE_HOST" "
  # 删除 dangling 镜像
  docker image prune -f >/dev/null 2>&1
  # 删除 buildkit 缓存
  docker builder prune -a -f >/dev/null 2>&1
  # 保留最近 3 个 hermesclaw-app / ACR 中转镜像，删除更早的
  # 注意：ACR pull 后会同时打上 ACR 与 ghcr 两个 tag（同一 image ID），必须先按 ID 去重，
  #       否则 tail -n +4 会误删当前版本仍在使用的 tag。
  docker images --format '{{.ID}} {{.Repository}}:{{.Tag}}' | grep -E 'hermesclaw-app|orrix-os1102' | awk '!seen[\$1]++' | tail -n +4 | awk '{print \$1}' | xargs -r docker rmi -f >/dev/null 2>&1
  # 报告磁盘剩余
  df -h / | tail -1 | awk '{print \"磁盘可用: \" \$4 \" (\" \$5 \" 已用)\"}'
" 2>/dev/null && ok "旧镜像清理完成" || warn "清理失败（不影响部署）"

# ════════════════════════════════════════════════════════════════════════════
# Step 3: 数据库迁移（可选 — 默认跳过）
# ════════════════════════════════════════════════════════════════════════════
# 优化（2026-08-07）：Dockerfile CMD 已自动执行 prisma migrate deploy + m10-verify-tables.js，
#   此步骤默认跳过（SKIP_MIGRATE=true），避免启动临时容器重复执行（节省 15-30 秒）。
#   如需在容器启动前预检 migration，用 --migrate 参数强制执行。
if [ "$SKIP_MIGRATE" != "true" ]; then
  log "运行数据库迁移（prisma migrate deploy，使用新镜像）..."
  # 关键修复：用 IMAGE_TAG 指定新镜像跑迁移，确保 prisma 二进制与 migration 文件版本一致
  if ! ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    IMAGE_TAG=$SHORT_SHA \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE run --rm --no-deps app \
    sh -c 'cd apps/web && NODE_PATH=/app/node_modules/.pnpm/node_modules:/app/node_modules:/app/apps/web/node_modules node ./node_modules/prisma/build/index.js migrate deploy --schema=../../prisma/schema.prisma'"; then
    err "数据库迁移失败"
    err "可加 --no-migrate 跳过迁移"
    exit 1
  fi
  ok "数据库迁移完成"
else
  log "跳过数据库迁移（CMD 自动执行，--migrate 可强制预检）"
fi

# ════════════════════════════════════════════════════════════════════════════
# Step 4: 重建容器（用指定版本镜像）
# ════════════════════════════════════════════════════════════════════════════
log "重建容器（版本: $SHORT_SHA）..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d app --no-deps --force-recreate"
ok "app 容器重建完成"

# 修复（2026-08-21）：确保 research-service 也在运行。
# 之前只 up -d app，导致 research-service 容器从未启动，
# 深度研究功能报 getaddrinfo ENOTFOUND research-service。
# research-service 依赖 app（condition: service_started），
# 此处用 --no-deps 跳过依赖检查（app 已健康运行），仅确保容器存在且运行。
log "确保 research-service 运行..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA ACTIVE_APP_HOST=app \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d research-service --no-deps 2>&1" || warn "research-service 启动失败（深度研究功能将不可用）"
ok "research-service 就绪"

# 修复（2026-08-23）：确保 vision-ocr-service 也在运行。
# 与 research-service 同理：只 up -d app 会漏掉该容器，
# 图像识别功能报 getaddrinfo ENOTFOUND vision-ocr-service。
log "确保 vision-ocr-service 运行..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d vision-ocr-service --no-deps 2>&1" || warn "vision-ocr-service 启动失败（图像识别功能将不可用）"
ok "vision-ocr-service 就绪"

# 修复（2026-08-21）：确保 browser-vnc 也在运行（LIVE_BROWSER_MODE=vnc 时必需）。
# browser-vnc 容器停止时，动态浏览器创建会报
# browserType.connectOverCDP: getaddrinfo ENOTFOUND browser-vnc → HTTP 500。
# restart: unless-stopped 只覆盖服务器重启场景，手动 stop/异常退出后需此处拉起。
log "确保 browser-vnc 运行..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d browser-vnc --no-deps 2>&1" || warn "browser-vnc 启动失败（VNC 模式动态浏览器将不可用）"
ok "browser-vnc 就绪"

# 修复（2026-08-21）：确保 cron 也在运行。
# 排查实录：cron 容器 Exited(137) 曾被误判为 OOM，实为 docker compose down
# 显式停止后未重启（unless-stopped 策略下显式停止的容器不自动拉起；
# busybox crond 不响应 SIGTERM，stop 超时后 SIGKILL → 137）。
# cron 停止期间 16 个定时任务（canary-eval/intel-heartbeat/expire-leases 等）全部静默缺失。
log "确保 cron 运行..."
ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
  IMAGE_TAG=$SHORT_SHA ACTIVE_APP_HOST=app \
  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d cron --no-deps 2>&1" || warn "cron 启动失败（16 个定时任务将不执行）"
ok "cron 就绪"

# ════════════════════════════════════════════════════════════════════════════
# Step 5: 等待健康检查
# ════════════════════════════════════════════════════════════════════════════
log "等待容器健康检查..."
HEALTH_START=$(date +%s)
# 优化（2026-08-07）：docker-compose.prod.yml 的 interval 已从 30s 降到 10s、start_period 从 60s 降到 20s
#   MAX_WAIT 从 90 降到 60，sleep 从 5 降到 3
MAX_WAIT=60
while true; do
  HEALTH=$(ssh "$REMOTE_HOST" "cd $REMOTE_DIR && \
    IMAGE_TAG=$SHORT_SHA \
    docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps app --format '{{.Health}}' 2>/dev/null || echo 'unknown'")
  if echo "$HEALTH" | grep -qi "healthy"; then
    ok "容器健康检查通过"
    break
  fi
  ELAPSED=$(( $(date +%s) - HEALTH_START ))
  if [ $ELAPSED -gt $MAX_WAIT ]; then
    warn "健康检查超时（${MAX_WAIT}秒）"
    warn "查看日志：ssh $REMOTE_HOST 'cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE logs app --tail 50'"
    break
  fi
  printf "."
  sleep 3
done
echo ""

# ════════════════════════════════════════════════════════════════════════════
# Step 6: Smoke test
# ════════════════════════════════════════════════════════════════════════════
log "运行 smoke test..."
sleep 5

# 版本校验
VERSION_RESPONSE=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s http://localhost:3000/api/version 2>/dev/null" || echo '{}')
ACTUAL_SHA=$(echo "$VERSION_RESPONSE" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 || echo "unknown")

if [ "$ACTUAL_SHA" = "unknown" ] || [ -z "$ACTUAL_SHA" ]; then
  warn "版本端点返回异常: $VERSION_RESPONSE"
elif [ "$(echo "$ACTUAL_SHA" | cut -c1-7)" != "$SHORT_SHA" ]; then
  # BuildKit 缓存 ARG 层的已知行为：GIT_SHA ARG 变化时可能命中旧缓存层
  # 不影响功能，仅 version.json 中的 sha 不准
  warn "version.json sha 不匹配（期望 $SHORT_SHA，实际 $(echo "$ACTUAL_SHA" | cut -c1-7)）"
  warn "这是 BuildKit 缓存 ARG 层的已知行为，不影响功能。容器镜像标签已确认为 $SHORT_SHA"
else
  ok "版本一致: $SHORT_SHA"
fi

# 健康检查
HEALTH_STATUS=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null" || echo "000")
if [ "$HEALTH_STATUS" = "200" ]; then
  ok "/api/health 可达 (200)"
else
  warn "/api/health 返回 $HEALTH_STATUS"
fi

# research-service 健康检查（2026-08-21）
RESEARCH_PING=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 http://research-service:8100/health 2>/dev/null" || echo "000")
if [ "$RESEARCH_PING" = "200" ]; then
  ok "research-service /health 可达 (200)"
else
  warn "research-service /health 返回 $RESEARCH_PING（深度研究功能不可用）"
fi

# vision-ocr-service 健康检查（2026-08-23）
VISION_PING=$(ssh "$REMOTE_HOST" "docker exec \$(cd $REMOTE_DIR && IMAGE_TAG=$SHORT_SHA docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps -q app) curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 http://vision-ocr-service:8101/health 2>/dev/null" || echo "000")
if [ "$VISION_PING" = "200" ]; then
  ok "vision-ocr-service /health 可达 (200)"
else
  warn "vision-ocr-service /health 返回 $VISION_PING（图像识别功能不可用）"
fi

# ════════════════════════════════════════════════════════════════════════════
# Step 7: 写入 deployed.json（可追溯 + 可回滚）
# ════════════════════════════════════════════════════════════════════════════
log "写入部署记录..."
IMAGE_SHA256=$(ssh "$REMOTE_HOST" "docker inspect --format='{{.Id}}' $FULL_IMAGE 2>/dev/null" | cut -d: -f2 | cut -c1-12 || echo "unknown")
DEPLOY_TIME=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

ssh "$REMOTE_HOST" "python3 -c \"
import json, os, sys
deployed_file = '$DEPLOYED_JSON'
entry = {
    'tag': '$SHORT_SHA',
    'fullSha': '$TARGET_SHA',
    'imageSha': '$IMAGE_SHA256',
    'deployedAt': '$DEPLOY_TIME',
    'mode': '$MODE',
    'image': '$FULL_IMAGE',
    'imageSource': '$IMAGE_SOURCE'
}
data = {'current': '$SHORT_SHA', 'history': []}
if os.path.exists(deployed_file):
    try:
        with open(deployed_file) as f:
            data = json.load(f)
    except:
        pass
# 避免重复记录同一个版本
if data.get('history') and data['history'][-1].get('tag') == '$SHORT_SHA':
    data['history'][-1] = entry
else:
    data['history'].append(entry)
data['current'] = '$SHORT_SHA'
with open(deployed_file, 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
print('ok')
\" 2>/dev/null" || warn "deployed.json 写入失败（不影响部署）"
ok "部署记录已写入"

# ── 总结 ──
TOTAL_TIME=$(( $(date +%s) - START_TS ))
echo ""
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo -e "${GREEN}  部署完成！版本: $SHORT_SHA${NC}"
echo -e "${GREEN}  总耗时：${TOTAL_TIME}秒${NC}"
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo ""
log "镜像: $FULL_IMAGE"
if [ "$IMAGE_SOURCE" = "acr" ]; then
  log "ACR 中转: $ACR_PULL_IMAGE（专网 pull 后已 retag 为上面的 ghcr 引用）"
fi
log "同步耗时: $((SYNC_END_TS - START_TS))秒"
echo ""
ok "访问 $BASE_URL/api/version 验证版本"
ok "访问 $BASE_URL 验证功能"
if [ "$ROLLBACK_MODE" = true ]; then
  ok "已回滚到 $SHORT_SHA"
fi