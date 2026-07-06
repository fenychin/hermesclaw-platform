#!/usr/bin/env bash
#
# HermesClaw ECS 生产环境一键安装脚本
# 目标：Alibaba Cloud ECS (4 vCPU / 8GiB / 70GiB / 200Mbps)
# 系统：Ubuntu 22.04 LTS / Debian 12
# 用法：chmod +x scripts/ecs-setup.sh && sudo ./scripts/ecs-setup.sh
#
set -euo pipefail

# ─── 颜色定义 ───
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[✓]${NC} $1"; }
warn() { echo -e "${YELLOW}[!]${NC} $1"; }
err()  { echo -e "${RED}[✗]${NC} $1"; exit 1; }

# ─── 磁盘容量规划 ───
# 70GiB 系统盘分配：
#   OS + 基础工具:     ~15 GiB
#   Docker 镜像:        ~5 GiB  (可增长)
#   PostgreSQL 数据卷:  ~20 GiB (默认, /var/lib/docker/volumes/hermesclaw_pgdata)
#   应用日志:           ~5 GiB  (/var/lib/docker/volumes/hermesclaw_openclaw_state + stdout)
#   备份暂存:           ~10 GiB (/var/backups/hermesclaw, 保留最近7天)
#   余量:               ~15 GiB (buffer)
DISK_WARN_PCT=70
DISK_CRIT_PCT=85

check_disk() {
  local pct=$(df / | awk 'NR==2 {print $5}' | sed 's/%//')
  if [ "$pct" -ge "$DISK_CRIT_PCT" ]; then
    err "磁盘使用率 ${pct}% >= 临界值 ${DISK_CRIT_PCT}%，请清理后再执行安装"
  elif [ "$pct" -ge "$DISK_WARN_PCT" ]; then
    warn "磁盘使用率 ${pct}% >= 警戒线 ${DISK_WARN_PCT}%，建议清理后再安装"
  fi
  log "当前磁盘使用率: ${pct}% (警戒线: ${DISK_WARN_PCT}%, 临界: ${DISK_CRIT_PCT}%)"
}

# ─── 步骤 1: 系统更新 ───
echo "============================================"
echo " HermesClaw ECS 生产环境安装"
echo "============================================"
check_disk

log "更新系统包..."
apt-get update && apt-get upgrade -y
apt-get install -y \
  ca-certificates curl gnupg lsb-release \
  htop iotop nethogs \
  ufw fail2ban \
  postgresql-client-15 \
  unzip lzop pv

# ─── 步骤 2: 安装 Docker ───
if ! command -v docker &>/dev/null; then
  log "安装 Docker..."
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update && apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
  systemctl enable docker && systemctl start docker
  log "Docker $(docker --version)"
else
  warn "Docker 已安装，跳过"
fi

# ─── 步骤 3: Docker Compose v2 ───
if ! command -v docker compose &>/dev/null; then
  log "安装 Docker Compose v2..."
  DOCKER_CONFIG=${DOCKER_CONFIG:-$HOME/.docker}
  mkdir -p "$DOCKER_CONFIG/cli-plugins"
  curl -SL "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" \
    -o "$DOCKER_CONFIG/cli-plugins/docker-compose"
  chmod +x "$DOCKER_CONFIG/cli-plugins/docker-compose"
fi
log "Docker Compose: $(docker compose version)"

# ─── 步骤 4: 创建项目目录结构 ───
PROJECT_DIR="/opt/hermesclaw"
mkdir -p "$PROJECT_DIR"/{data,logs,backups,env}
log "项目目录: $PROJECT_DIR"

# ─── 步骤 5: 备份目录 ───
mkdir -p /var/backups/hermesclaw/{daily,weekly,monthly}
log "备份目录: /var/backups/hermesclaw/"

# ─── 步骤 6: 克隆项目代码（或从本地发布包复制）──
if [ ! -d "$PROJECT_DIR/repo" ]; then
  warn "项目代码未就绪。请将代码部署到 $PROJECT_DIR/repo"
  warn "方式 A: git clone <repo-url> $PROJECT_DIR/repo"
  warn "方式 B: scp -r ./hermesclaw-v3 user@host:$PROJECT_DIR/repo"
else
  log "项目代码已就绪: $PROJECT_DIR/repo"
fi

# ─── 步骤 7: 安装 pnpm ───
if ! command -v pnpm &>/dev/null; then
  log "安装 pnpm..."
  corepack enable && corepack prepare pnpm@11.5.2 --activate
fi
log "pnpm: $(pnpm --version)"

# ─── 步骤 8: 配置 UFW 防火墙 ───
log "配置 UFW..."
ufw default deny incoming
ufw default allow outgoing
ufw allow ssh
ufw allow 3000/tcp   # HermesClaw Web
ufw allow 18789/tcp  # OpenClaw Gateway WS
ufw --force enable
log "UFW 已启用（端口: 22, 3000, 18789）"

# ─── 步骤 9: 配置 fail2ban ───
if [ -f /etc/fail2ban/jail.conf ]; then
  cp /etc/fail2ban/jail.conf /etc/fail2ban/jail.local
  systemctl enable fail2ban && systemctl restart fail2ban
  log "fail2ban 已启用"
fi

# ─── 完成提示 ───
echo ""
log "============================================"
log " ECS 基础环境安装完成"
log "============================================"
echo ""
echo "下一步操作:"
echo "  1. 编辑 $PROJECT_DIR/env/production.env 填入生产凭据"
echo "  2. cd $PROJECT_DIR/repo && docker compose -f docker/docker-compose.prod.yml up -d"
echo "  3. 运行 prisma migrate deploy + verify"
echo ""
echo "磁盘监控: 请配置 Prometheus Node Exporter 或 crontab 定期检查"
echo "  建议: echo \"*/30 * * * * root [ \\\$(df / | awk 'NR==2 {print \\\$5}' | sed 's/%//') -ge 70 ] && logger -p warn 'HermesClaw 磁盘使用率超过 70%'\" > /etc/cron.d/hermesclaw-disk-warn"
echo ""
