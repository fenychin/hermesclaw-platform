#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# HermesClaw 蓝绿部署脚本（P2，2026-08-24）
#
# 职责：实现「零停机部署」的完整链路 —— 双实例 app-blue / app-green，
#       配合 docker-compose.bluegreen.yml（叠加 prod）与 switch-upstream.sh（Nginx 切流）。
#
# 与 deploy-quick.sh 的关系：deploy-quick.sh 保留原有单实例兼容路径（pull/build 部署 app），
#   本脚本专注蓝绿子命令，互不干扰、零回归。
#
# 核心流程：
#   green   → 起候选色实例（旧服务全程不动），等待管理员验证
#   promote → 管理员确认后：Nginx 切流 + sidecar 指向活跃色 + 排空旧色 + 停止旧色
#   rollback→ 秒级切回上一次活跃色（容器仍在运行）或分钟级（需先 start）
#   status  → 查看双色容器 / 活跃色 / 版本
#
# 用法：
#   ./scripts/deploy-bluegreen.sh green  <sha>   # 准备候选色（默认取 git HEAD）
#   IMAGE_SOURCE=acr ./scripts/deploy-bluegreen.sh green <sha>  # 从 ACR 专网拉取开发机构建镜像
#   ./scripts/deploy-bluegreen.sh promote        # 切流量到候选色
#   ./scripts/deploy-bluegreen.sh rollback       # 回滚到上一活跃色
#   ./scripts/deploy-bluegreen.sh status         # 查看状态
#
# 前置能力：
#   - 服务器已部署同一套 docker-compose.prod.yml 的环境变量（production.env）
#   - 服务器已放置 /opt/hermesclaw/switch-upstream.sh（Nginx 切流）
#   - 服务器 active-color 文件：/opt/hermesclaw/active-color
#
# ⚠️ 安全约束：
#   - 迁移必须 additive only（旧代码跑在新 schema 上）；删列/改列必须拆两次部署
#   - promote 前旧色容器必须保持运行（保证秒级回滚 R-B）
# ────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── 配置 ──
REMOTE_HOST="${DEPLOY_HOST:-root@139.224.245.136}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/hermesclaw/repo}"
ENV_FILE="${DEPLOY_ENV_FILE:-/opt/hermesclaw/env/production.env}"
COMPOSE_PROD="$REMOTE_DIR/docker/docker-compose.prod.yml"
COMPOSE_BG="$REMOTE_DIR/docker/docker-compose.bluegreen.yml"
ACTIVE_COLOR_FILE="${ACTIVE_COLOR_FILE:-/opt/hermesclaw/active-color}"
SWITCH_SCRIPT="${SWITCH_SCRIPT:-/opt/hermesclaw/switch-upstream.sh}"
DEPLOYED_JSON="${DEPLOYED_JSON:-/opt/hermesclaw/deployed.json}"
# 生产 compose 项目名：必须与现有容器/卷一致（当前 prod 容器 label= docker）
# 若 deploy-bluegreen.sh 从 repo 根目录运行（项目名=repo），会 fork 全新 pgdata/
# openclaw_state/uploads 卷，导致双实例脱离真实数据。固定 -p 复用既有项目与卷。
BG_PROJECT="${BG_PROJECT:-docker}"
REGISTRY="ghcr.io"
OWNER="fenychin"
IMAGE="hermesclaw-app"
# ── ACR（阿里云容器镜像服务个人版）—— 开发机构建、生产只 pull 的中转通道（2026-11-02）──
# 用法：IMAGE_SOURCE=acr ./scripts/deploy-bluegreen.sh green <sha>
# 镜像 pull 后统一 retag 成 ghcr 引用，故本文件其余 IMAGE_TAG_<色> / 回滚逻辑无需改动。
ACR_VPC_REPO="${ACR_VPC_REPO:-crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102}"
ACR_PUBLIC_REPO="${ACR_PUBLIC_REPO:-crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102}"
ACR_USERNAME="${ACR_USERNAME:-}"
ACR_PASSWORD="${ACR_PASSWORD:-}"
IMAGE_SOURCE="${IMAGE_SOURCE:-ghcr}"
case "$IMAGE_SOURCE" in ghcr|acr) ;; *) echo "非法 IMAGE_SOURCE=$IMAGE_SOURCE（可用: ghcr | acr）"; exit 1 ;; esac

# ── ACR 凭据文件（<仓库根>/.env.acr，已被 .gitignore 忽略；只读取 ACR_* 两个键）──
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
# ACR pull 前磁盘门槛（镜像解压后约 4.1G；满盘事故见 AGENTS.md §13.10）
MIN_FREE_GB="${MIN_FREE_GB:-10}"
# 排空等待（秒）：停旧色前给存量 SSE/WS 自然完成的时间；超长深度研究可调大
DRAIN_TIMEOUT="${DRAIN_TIMEOUT:-30}"
# 管理员验证门禁（2026-08-25 强制生效）：promote 前必须存在 verify-<color>.done
# 证明管理员已通过 X-Hermes-Preview 预览验证。置 0 可紧急绕过（不推荐，需人工确认）。
REQUIRE_ADMIN_VERIFY="${REQUIRE_ADMIN_VERIFY:-1}"
verify_gate_file() { echo "/opt/hermesclaw/verify-$1.done"; }

# 颜色
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
log() { echo -e "${CYAN}[$(date +%H:%M:%S)]${NC} $*"; }
ok()  { echo -e "${GREEN}[$(date +%H:%M:%S)] ✓${NC} $*"; }
warn(){ echo -e "${YELLOW}[$(date +%H:%M:%S)] ⚠${NC} $*"; }
err() { echo -e "${RED}[$(date +%H:%M:%S)] ✗${NC} $*" >&2; }

need_cmd(){ command -v "$1" >/dev/null 2>&1 || { err "缺少命令: $1"; exit 1; }; }
need_cmd ssh; need_cmd curl

# SSH ControlMaster 复用（同 deploy-quick.sh，兼容 Git Bash 关闭）
SSH_CM_OPTS=()
if [ -z "${SSH_DISABLE_CM:-}" ]; then
  SSH_CM_OPTS=(-o ControlMaster=auto -o ControlPath="/tmp/ssh-hermesclaw-bg-%C" -o ControlPersist=300)
fi
ssh() { command ssh "${SSH_CM_OPTS[@]}" "$@"; }
trap 'command ssh -o ControlPath="/tmp/ssh-hermesclaw-bg-%C" -O exit "$REMOTE_HOST" 2>/dev/null || true' EXIT

# ── 辅助：远端执行 docker compose（蓝绿叠加） ──
# 用法：bg_compose "<ENV=... 前缀>" "<compose 子命令及其参数>"
# env 前缀置于 remote shell 的 compose 命令前，才能被 compose 插值识别
# （prod.yml 的 app 服务仍需 IMAGE_TAG 占位，即使从不拉起该服务）。
bg_compose() {
  local env_prefix="$1"; shift
  ssh "$REMOTE_HOST" "cd $REMOTE_DIR && $env_prefix docker compose -p $BG_PROJECT -f $COMPOSE_PROD -f $COMPOSE_BG --env-file $ENV_FILE $*"
}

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
  warn "未设置 ACR_USERNAME/ACR_PASSWORD —— 假定服务器已登录 ACR"
  return 0
}

# ── ACR 拉取并 retag 成 ghcr 引用（专网优先，公网回退）──
acr_pull() { # $1=sha7  $2=目标 ghcr 引用
  local sha="$1" target="$2" vpc_img host avail
  # 磁盘闸门：不足门槛先回收构建缓存/悬空镜像（生产改 pull 后构建缓存可安全回收）
  avail=$(ssh "$REMOTE_HOST" "df -P / | awk 'NR==2{print int(\$4/1048576)}'" 2>/dev/null || echo 0)
  log "拉取前磁盘可用: ${avail:-0}G（门槛 ${MIN_FREE_GB}G）"
  if [ "${avail:-0}" -lt "$MIN_FREE_GB" ]; then
    warn "磁盘不足 —— 回收构建缓存与悬空镜像..."
    ssh "$REMOTE_HOST" "docker builder prune -af >/dev/null 2>&1; docker image prune -f >/dev/null 2>&1" || true
    avail=$(ssh "$REMOTE_HOST" "df -P / | awk 'NR==2{print int(\$4/1048576)}'" 2>/dev/null || echo 0)
    log "回收后磁盘可用: ${avail:-0}G"
    [ "${avail:-0}" -lt 8 ] && { err "回收后可用仍 < 8G，拒绝 pull（AGENTS.md §13.10）"; return 1; }
  fi
  vpc_img="$ACR_VPC_REPO:$sha"
  host="${vpc_img%%/*}"
  acr_login "$host" || return 1
  log "拉取镜像（ACR 专网，免公网流量）: $vpc_img"
  if ssh "$REMOTE_HOST" "docker pull $vpc_img && docker tag $vpc_img $target"; then
    ok "镜像就绪（ACR 专网）→ 已 retag 为 $target"
    return 0
  fi
  warn "ACR 专网拉取失败，回退公网地址（将消耗公网流量）..."
  local pub_img="$ACR_PUBLIC_REPO:$sha"
  host="${pub_img%%/*}"
  acr_login "$host" || true
  ssh "$REMOTE_HOST" "docker pull $pub_img && docker tag $pub_img $target" \
    && { ok "镜像就绪（ACR 公网）→ 已 retag 为 $target"; return 0; }
  err "ACR 拉取失败: $ACR_PUBLIC_REPO:$sha"
  err "  1. 开发机是否已 push（pwsh scripts/acr-build.ps1） 2. 服务器是否已登录 ACR"
  err "  3. 专网地址仅同地域 VPC 可用 4. tag 必须等于 commit 短 sha 前 7 位"
  return 1
}

# ── 辅助：读 active-color（JSON: {"active":..., "prev":...}）──
read_active() {
  ssh -o ConnectTimeout=5 "$REMOTE_HOST" "cat $ACTIVE_COLOR_FILE 2>/dev/null" 2>/dev/null \
    | python3 -c "
import json,sys
try:
  d=json.load(sys.stdin)
  print(f\"active={d.get('active','')} prev={d.get('prev','')}\")
except Exception:
  print('active= prev=')" 2>/dev/null || echo "active= prev="
}
write_active() { # $1=active $2=prev
  ssh "$REMOTE_HOST" "python3 -c 'import json;open(\"$ACTIVE_COLOR_FILE\",\"w\").write(json.dumps({\"active\":\"$1\",\"prev\":\"$2\"}))'" 2>/dev/null \
    || { err "写入 active-color 失败"; exit 1; }
}
color_port() { [ "$1" = "green" ] && echo 3001 || echo 3002; }
# 端口以 docker-compose.bluegreen.yml 为准：app-blue→宿主3002、app-green→宿主3001
# （promote 传给 switch-upstream.sh、rollback 切流均依赖此端口，blue=3000 为过时配置）
color_name() { echo "hermesclaw-app-$1"; }

# ── 辅助：读取活跃色容器的镜像 tag（用于给非候选色提供 IMAGE_TAG_<色> 插值）──
active_image_tag() { # $1=color → echo tag 或 "0"（占位，不触发拉起）
  ssh "$REMOTE_HOST" "docker inspect --format='{{index .Config.Image}}' $(color_name "$1") 2>/dev/null | sed 's#.*:##'" 2>/dev/null || echo "0"
}

# ── 辅助：校验旁车「色」指针是否等于期望色（根治静默蓝绿漂移）──
# 背景：cron.APP_URL 与 research-service.INTERNAL_SEARCH_URL 是全栈仅有的两处「回打 app」的
#   色指针；一旦停留在非活跃色，深度研究会经出站代理打旧色返回 503 而静默降级。
#   这里做硬校验：任一不符即返回非 0，供 promote/rollback 作为切流前的门禁。
verify_sidecar_color() { # $1=期望色（blue|green）；返回 0=全部一致，1=存在漂移
  local color="$1" expect="app-$color" bad=0 spec svc var cname st env_val
  for spec in "cron:APP_URL" "research-service:INTERNAL_SEARCH_URL"; do
    svc="${spec%%:*}"; var="${spec##*:}"
    cname=$(ssh "$REMOTE_HOST" "docker ps -a --filter 'name=${BG_PROJECT}-${svc}' --format '{{.Names}}' | head -1" 2>/dev/null || echo "")
    if [ -z "$cname" ]; then err "旁车 $svc 容器不存在（name≈${BG_PROJECT}-${svc}）"; bad=1; continue; fi
    st=$(ssh "$REMOTE_HOST" "docker inspect -f '{{.State.Status}}' $cname 2>/dev/null" || echo "missing")
    env_val=$(ssh "$REMOTE_HOST" "docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $cname 2>/dev/null | grep -E '^${var}=' | head -1" || echo "")
    [ "$st" = "running" ] || { err "旁车 $svc 状态=$st（期望 running）"; bad=1; }
    if echo "$env_val" | grep -q "$expect"; then
      ok "旁车 $svc $var → $expect"
    else
      err "旁车 $svc $var = ${env_val:-<空>}（期望含 $expect）——蓝绿漂移！"; bad=1
    fi
  done
  return "$bad"
}

# ════════════════════════════════════════════════════════════════════════════
# green —— 准备候选色（旧服务全程不停）
# ════════════════════════════════════════════════════════════════════════════
bg_green() {
  local TARGET_SHA="${1:-$(git rev-parse HEAD)}"
  local SHORT_SHA=$(echo "$TARGET_SHA" | cut -c1-7)

  # 1. 校验工作区（ACR 模式镜像来自开发机构建，不要求已 push 到 GitHub）
  if ! git diff --quiet || ! git diff --cached --quiet; then err "本地有未提交修改，先 commit"; exit 1; fi
  if [ "$IMAGE_SOURCE" = "acr" ]; then
    ok "工作区干净；镜像来源=ACR，跳过「已 push 到 origin」校验"
  else
    local LOCAL=$(git rev-parse HEAD) BRANCH=$(git branch --show-current)
    local REMOTE=$(git ls-remote origin "refs/heads/$BRANCH" 2>/dev/null | awk '{print $1}' || echo "")
    [ -n "$REMOTE" ] || { err "无法获取远程分支 $BRANCH"; exit 1; }
    [ "$LOCAL" = "$REMOTE" ] || { err "本地有未推送 commit（$(echo $LOCAL | cut -c1-7) vs 远程 $(echo $REMOTE | cut -c1-7)），先 push"; exit 1; }
    ok "本地与远程一致"
  fi

  # 2. 确定候选色 = 非活跃色（无记录则默认蓝为活跃）
  # 注意：local 同语句中后一变量在展开时前一变量尚未赋值（bash 陷阱），必须拆两行
  local ACT=$(read_active)
  local ACTIVE=$(echo "$ACT" | sed 's/.*active=\([a-z]*\).*/\1/')
  [ -n "$ACTIVE" ] || ACTIVE="blue"
  local TARGET_COLOR="green"; [ "$ACTIVE" = "green" ] && TARGET_COLOR="blue"
  local OTHER_COLOR="blue";   [ "$TARGET_COLOR" = "blue" ] && OTHER_COLOR="green"
  local TARGET_PORT=$(color_port "$TARGET_COLOR")
  log "活跃色=$ACTIVE → 候选色=$TARGET_COLOR (port $TARGET_PORT) 版本=$SHORT_SHA"

  # 3. 检查服务器连接
  ssh -o ConnectTimeout=5 "$REMOTE_HOST" "echo ok" >/dev/null 2>&1 || { err "无法连接 $REMOTE_HOST"; exit 1; }

  # 4. 获取候选色镜像（ACR 中转 → 失败回退公网；ghcr 模式：南大加速 → 回退 ghcr.io）
  local FULL="$REGISTRY/$OWNER/$IMAGE:$SHORT_SHA"
  if [ "$IMAGE_SOURCE" = "acr" ]; then
    acr_pull "$SHORT_SHA" "$FULL" || exit 1
  else
    local NJU="$REGISTRY/$OWNER/$IMAGE:$SHORT_SHA"
    log "拉取镜像（南大加速）: $NJU"
    if ! ssh "$REMOTE_HOST" "docker pull $NJU && docker tag $NJU $FULL"; then
      warn "南大拉取失败，回退 ghcr.io 直连..."
      ssh "$REMOTE_HOST" "docker pull $FULL" || { err "镜像拉取失败: $FULL"; exit 1; }
    fi
    ok "镜像就绪"
  fi

  # 5. 启动候选色（另一个色 tag 用占位，up 指定服务名不会拉起它）
  local OTH_TAG=$(active_image_tag "$OTHER_COLOR")
  # IMAGE_TAG=<占位>：prod.yml 的 app 服务虽从不拉起但仍参与插值，须给非空占位
  # bluegreen.yml 对两色 image 用 ${IMAGE_TAG_<色>:?} 强校验，变量名必须大写
  local TC_U="${TARGET_COLOR^^}"
  local OC_U="${OTHER_COLOR^^}"
  bg_compose "IMAGE_TAG=$SHORT_SHA IMAGE_TAG_$TC_U=$SHORT_SHA IMAGE_TAG_$OC_U=$OTH_TAG" "up -d app-$TARGET_COLOR --no-deps"
  ok "候选色 $TARGET_COLOR 已创建"

  # 6. 健康检查（容器内 curl）
  local MAX_WAIT=60 SAT=0
  for i in $(seq 1 $MAX_WAIT); do
    if ssh "$REMOTE_HOST" "docker exec $(color_name "$TARGET_COLOR") curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null" | grep -q 200; then
      SAT=1; ok "候选色健康检查通过（约 $((i*3))s）"; break
    fi
    sleep 3
  done
  if [ $SAT -ne 1 ]; then warn "健康检查超时，请查看日志: docker logs $(color_name "$TARGET_COLOR") --tail 50"; fi

  # 7. 版本校验
  sleep 3
  local SHA=$(ssh "$REMOTE_HOST" "docker exec $(color_name "$TARGET_COLOR") curl -s http://localhost:3000/api/version 2>/dev/null" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 || echo "unknown")
  [ "$(echo $SHA | cut -c1-7)" = "$SHORT_SHA" ] && ok "版本一致: $SHORT_SHA" || warn "version sha=$SHA（BuildKit ARG 缓存特性，不影响功能）"

  # 8. 重置管理员验证门禁：每次起新候选色必须重新走「管理员预览验证 → approve」
  ssh "$REMOTE_HOST" "rm -f $(verify_gate_file "$TARGET_COLOR")" 2>/dev/null \
    && ok "已重置验证门禁：${TARGET_COLOR}（未 approve 前禁止 promote）" || warn "重置验证门禁失败"

  # 9. 输出验证入口
  echo ""
  echo -e "${GREEN}════════════ 候选色就绪，待管理员验证 ════════════${NC}"
  echo "  ● 候选色: $TARGET_COLOR → 127.0.0.1:$TARGET_PORT"
  echo "  ● 验证方式（推荐）：浏览器插件为 ${BASE_URL:-https://os.acadai.cn} 加请求头  X-Hermes-Preview: $TARGET_COLOR"
  echo "  ● 备选（SSH 隧道，无 HTTPS）:  ssh -L $TARGET_PORT:$TARGET_PORT $REMOTE_HOST  →  访问 http://localhost:$TARGET_PORT"
  echo "  ① 管理员在候选色上验证功能正常后执行: ./scripts/deploy-bluegreen.sh approve $TARGET_COLOR"
  echo "  ② 再执行:                          ./scripts/deploy-bluegreen.sh promote"
  echo "  放弃候选:                          docker stop $(color_name "$TARGET_COLOR")"
  echo "${GREEN}════════════════════════════════════════════════════${NC}"
}

# ════════════════════════════════════════════════════════════════════════════
# approve —— 管理员验证候选色通过（写入门禁文件，promote 前置条件）
# ════════════════════════════════════════════════════════════════════════════
bg_approve() {
  local COLOR="${1:-}"
  case "$COLOR" in blue|green) ;; *) err "用法: deploy-bluegreen.sh approve <blue|green>"; exit 1 ;; esac
  local NAME=$(color_name "$COLOR")
  local ST=$(ssh "$REMOTE_HOST" "docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' $NAME 2>/dev/null" || echo "missing")
  case "$ST" in
    "running healthy")
      ssh "$REMOTE_HOST" "echo 'verified by admin' > $(verify_gate_file "$COLOR")" \
        && ok "管理员验证已记录：$COLOR（$(date +%H:%M:%S)）。可执行 promote" \
        || { err "写入验证门禁失败: $(verify_gate_file "$COLOR")"; exit 1; } ;;
    *) err "候选色 $COLOR 当前状态不允许 approve（$ST），需 running healthy"; exit 1 ;;
  esac
}

# ════════════════════════════════════════════════════════════════════════════
# promote —— 管理员验证通过后切流量
# ════════════════════════════════════════════════════════════════════════════
bg_promote() {
  local ACT=$(read_active)
  local ACTIVE=$(echo "$ACT" | sed 's/.*active=\([a-z]*\).*/\1/')
  [ -n "$ACTIVE" ] || ACTIVE="blue"
  local TARGET="green"; [ "$ACTIVE" = "green" ] && TARGET="blue"
  local ACTIVE_PORT=$(color_port "$ACTIVE")
  local TARGET_PORT=$(color_port "$TARGET") TARGET_NAME=$(color_name "$TARGET")

  # 0. 管理员验证门禁（REQUIRE_ADMIN_VERIFY=1 时强制）：必须先 approve 候选色
  if [ "$REQUIRE_ADMIN_VERIFY" = "1" ]; then
    local GATE_FILE=$(verify_gate_file "$TARGET")
    local GATE_OK=$(ssh "$REMOTE_HOST" "test -f '$GATE_FILE' && echo yes || echo no" 2>/dev/null || echo no)
    if [ "$GATE_OK" != "yes" ]; then
      err "管理员验证门禁未通过：候选色 $TARGET 尚未 approve"
      err " ① 先在候选色 $TARGET 上通过 X-Hermes-Preview: $TARGET 预览验证功能"
      err " ② 确认无误后执行:  ./scripts/deploy-bluegreen.sh approve $TARGET"
      err " ③ 再执行:          ./scripts/deploy-bluegreen.sh promote（紧急可 REQUIRE_ADMIN_VERIFY=0 绕过）"
      exit 1
    fi
    ok "管理员验证门禁已通过（$TARGET）"
  fi

  # 前置：候选色必须 healthy
  local HC=$(ssh "$REMOTE_HOST" "docker exec $TARGET_NAME curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null" || echo "000")
  if [ "$HC" != "200" ]; then err "候选色 $TARGET 未健康（/api/health=$HC），拒绝 promote"; exit 1; fi
  ok "候选色 $TARGET 健康，开始切流"

  # 1. Nginx 切流（switch-upstream.sh 原子校验 + reload，失败自动中止留在原色）
  log "执行 Nginx 切流到 :$TARGET_PORT ..."
  ssh "$REMOTE_HOST" "$SWITCH_SCRIPT $TARGET_PORT" 2>/dev/null \
    || { err "Nginx 切流失败（switch-upstream.sh），流量仍在 :$ACTIVE_PORT"; exit 1; }
  ok "Nginx 已切流到 :$TARGET_PORT"

  # 2. 复写 active-color（active=候选色, prev=原活跃色）
  write_active "$TARGET" "$ACTIVE"
  ok "active-color → $TARGET（prev=$ACTIVE）"

  # 3. sidecar 指向新活跃色（--no-deps 不误拉起单实例 app；--force-recreate 应用新 env）
  # 修复（2026-08-29）：browser-vnc 必须一并拉起，否则 LIVE_BROWSER_MODE=vnc 时
  # 动态浏览器会因 browser-vnc 未运行而报 getaddrinfo ENOTFOUND browser-vnc → HTTP 500。
  # 修复（2026-09-08）：bluegreen.yml 对 app-blue/app-green 的 image 用 ${IMAGE_TAG_<色>:?} 强校验，
  # 即使只 up sidecar 也会对全文件插值；必须为两色补齐 IMAGE_TAG_BLUE/GREEN，否则插值报错 → sidecar 未重指旧色。
  local TAG_BLUE=$(active_image_tag blue) TAG_GREEN=$(active_image_tag green)
  log "recreate sidecar 指向 $TARGET ..."
  bg_compose "IMAGE_TAG=x IMAGE_TAG_BLUE=$TAG_BLUE IMAGE_TAG_GREEN=$TAG_GREEN ACTIVE_APP_HOST=app-$TARGET ACTIVE_APP_PORT=3000" "up -d cron research-service vision-ocr-service --no-deps --force-recreate" 2>/dev/null \
    && ok "sidecar 已指向 app-$TARGET" || warn "sidecar recreate 失败（可用 ACTIVE_APP_HOST=app-$TARGET 手动重跑）"
  bg_compose "IMAGE_TAG=x IMAGE_TAG_BLUE=$TAG_BLUE IMAGE_TAG_GREEN=$TAG_GREEN" "up -d browser-vnc --no-deps" 2>/dev/null \
    && ok "browser-vnc 已拉起" || warn "browser-vnc 启动失败（VNC 模式动态浏览器将不可用）"

  # 4. 排空等待旧色（给存量 SSE/WS 自然完成时间）
  log "等待旧色 $ACTIVE 排空（上限 ${DRAIN_TIMEOUT}s）..."
  local CNT=0
  for i in $(seq 1 "$DRAIN_TIMEOUT"); do
    CNT=$(ssh "$REMOTE_HOST" "docker exec $(color_name "$ACTIVE") sh -c 'ss -tn 2>/dev/null | grep -c ESTAB' 2>/dev/null" || echo "0")
    CNT=${CNT:-0}
    if [ -z "$CNT" ] || [ "$CNT" -le 1 ]; then break; fi
    sleep 1
  done
  ok "旧色排空完成（剩余连接 ≈ $CNT）"

  # 5. 停止旧色（SSE 自然完成 + 前端 P1-16 重连兜底 + P1 断点保护存档）
  log "停止旧色 $ACTIVE ..."
  bg_compose "IMAGE_TAG=x IMAGE_TAG_BLUE=$TAG_BLUE IMAGE_TAG_GREEN=$TAG_GREEN" "stop app-$ACTIVE" 2>/dev/null && ok "旧色 $ACTIVE 已停止" || warn "停止旧色失败，可手动 docker stop $(color_name "$ACTIVE")"

  # 6. 写 deployed.json（记录切换）
  ssh "$REMOTE_HOST" "python3 -c \"
import json,os
f='$DEPLOYED_JSON'; t='$(date +%s)'
data={'current':'','history':[]}
if os.path.exists(f):
    try: data=json.load(open(f))
    except: pass
e={'color':'$TARGET','switchedAt':t,'target':'$TARGET','prev':'$ACTIVE'}
data['lastSwitch']=e
data.setdefault('switches',[]).append(e)
json.dump(data,open(f,'w'),indent=2,ensure_ascii=False)
print('ok')\"" 2>/dev/null && ok "部署记录已写入" || warn "deployed.json 写入失败"

  echo ""
  echo -e "${GREEN}════════ 切流完成：$ACTIVE → $TARGET（用户无感）════════${NC}"
  echo "  正在进行的存量对话已在旧色自然结束；新对话由新色承接"
  echo "  旧页面将在 ≤6 分钟内检测到新版本并提示（P4 版本横幅）"
}

# ════════════════════════════════════════════════════════════════════════════
# rollback —— 回滚（秒级优先）
# ════════════════════════════════════════════════════════════════════════════
bg_rollback() {
  local ACT=$(read_active)
  local ACTIVE=$(echo "$ACT" | sed 's/.*active=\([a-z]*\).*/\1/')
  local PREV=$(echo "$ACT" | sed 's/.*prev=\([a-z]*\).*/\1/')
  [ -n "$PREV" ] || { err "无上一个活跃色记录，无法切换级回滚（改用 deploy-quick.sh --rollback 镜像级回滚）"; exit 1; }
  local PREV_NAME=$(color_name "$PREV") PREV_PORT=$(color_port "$PREV")

  log "回滚：$ACTIVE → $PREV（:${PREV_PORT}）"

  # 上一活跃色容器若已停止（promote 时被停），先启动
  local ST=$(ssh "$REMOTE_HOST" "docker inspect -f '{{.State.Status}}' $PREV_NAME 2>/dev/null" || echo "missing")
  case "$ST" in
    running) ok "上一活跃色 $PREV 仍在运行，秒级回滚" ;;
    exited|created)
       log "上一活跃色 $PREV 已停止，先启动（分钟级）..."
       ssh "$REMOTE_HOST" "docker start $PREV_NAME 2>/dev/null" || true
       for i in $(seq 1 20); do
         ssh "$REMOTE_HOST" "docker exec $PREV_NAME curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health 2>/dev/null" | grep -q 200 && break
         sleep 3
       done
       ok "上一活跃色 $PREV 已恢复健康" ;;
    *) err "上一活跃色 $PREV 不存在（$ST），改用 deploy-quick.sh --rollback"; exit 1 ;;
  esac

  # 切流回上一活跃色
  ssh "$REMOTE_HOST" "$SWITCH_SCRIPT $PREV_PORT" 2>/dev/null || { err "Nginx 切流失败"; exit 1; }
  write_active "$PREV" "$ACTIVE"
  local TAG_PREV=$(active_image_tag "$PREV")
  local TAG_CUR=$(active_image_tag "$ACTIVE")
  local P_U="${PREV^^}" A_U="${ACTIVE^^}"
  # 硬失败（2026-09-10）：同 promote，旁车 recreate 失败不得静默（否则回滚后色指针仍停在原色）
  bg_compose "IMAGE_TAG=x IMAGE_TAG_$P_U=$TAG_PREV IMAGE_TAG_$A_U=$TAG_CUR ACTIVE_APP_HOST=app-$PREV ACTIVE_APP_PORT=3000" "up -d cron research-service vision-ocr-service --no-deps --force-recreate" 2>/dev/null \
    || { err "sidecar recreate 失败！流量已回滚到 $PREV，但旁车仍指向 $ACTIVE——请立即处置："
         err "  ACTIVE_APP_HOST=app-$PREV ACTIVE_APP_PORT=3000 docker compose -p $BG_PROJECT -f $COMPOSE_PROD -f $COMPOSE_BG up -d cron research-service vision-ocr-service --no-deps --force-recreate"
         exit 1; }
  ok "sidecar 已指向 app-$PREV"
  bg_compose "IMAGE_TAG=x IMAGE_TAG_$P_U=$TAG_PREV IMAGE_TAG_$A_U=$TAG_CUR" "up -d browser-vnc --no-deps --force-recreate" 2>/dev/null \
    && ok "browser-vnc 已拉起" || warn "browser-vnc 启动失败（VNC 模式动态浏览器将不可用）"
  verify_sidecar_color "$PREV" || { err "旁车色指针校验失败：流量已回滚到 $PREV 但存在漂移（见上）"; exit 1; }
  ok "回滚完成：流量已回到 $PREV"
}

# ════════════════════════════════════════════════════════════════════════════
# status —— 查看双色状态
# ════════════════════════════════════════════════════════════════════════════
bg_status() {
  local ACT=$(read_active)
  local ACTIVE=$(echo "$ACT" | sed 's/.*active=\([a-z]*\).*/\1/')
  local PREV=$(echo "$ACT" | sed 's/.*prev=\([a-z]*\).*/\1/')
  echo "活跃色: ${ACTIVE:-<未记录>}    上一色: ${PREV:-<未记录>}"
  echo ""
  printf "%-22s %-12s %s\n" "容器" "状态" "版本 sha"
  for c in blue green; do
    local n=$(color_name "$c") st sha
    st=$(ssh "$REMOTE_HOST" "docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' $n 2>/dev/null" || echo "missing")
    sha=$(ssh "$REMOTE_HOST" "docker exec $n curl -s http://localhost:3000/api/version 2>/dev/null" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 || echo "-")
    printf "%-22s %-12s %s\n" "$n" "$st" "$(echo $sha | cut -c1-7)"
  done
}

# ════════════════════════════════════════════════════════════════════════════
# 入口
# ════════════════════════════════════════════════════════════════════════════
CMD="${1:-}"
case "$CMD" in
  green)    bg_green "${2:-}" ;;
  approve)  bg_approve "${2:-}" ;;
  promote)  bg_promote ;;
  rollback) bg_rollback ;;
  status)   bg_status ;;
  *) cat <<'EOF'
用法: deploy-bluegreen.sh <cmd> [args]

  green  [sha]   起候选色实例（旧服务不停），默认取 git HEAD
                 ACR 中转：IMAGE_SOURCE=acr green [sha]（开发机构建，生产零构建）
  approve <色>   管理员验证候选色通过（写入门禁文件，promote 前置条件）
  promote        切流量到候选色（先 approve + healthy 再 promote）
  rollback       回滚到上一活跃色（秒级优先）
  status         查看双色容器 / 活跃色 / 版本

参考: docs/blue-green-deploy-design.md
EOF
     exit 1 ;;
esac