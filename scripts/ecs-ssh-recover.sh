#!/usr/bin/env bash
#
# HermesClaw ECS SSH 恢复脚本
# 场景：系统重置后 authorized_keys 丢失 / sshd 配置还原
# 用法：阿里云 VNC 终端以 root 登录后，整段粘贴执行
#        bash ecs-ssh-recover.sh
#
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[✓]${NC} $1"; }
warn() { echo -e "${YELLOW}[!]${NC} $1"; }
err()  { echo -e "${RED}[✗]${NC} $1"; }

# ─── 您的本地公钥（aliyun_rsa.pub，已硬编码避免复制遗漏）───
PUBKEY='ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQC6QwtxHCn129XxS8XlyTwiHiofyEdD1Vm+MMHP+lQH9GitcQiZVIYR7UqYDwn83SiCYLjnV3pjKjBGCgbD1K1DVY/faoSCnkACzW3RNzl2SuBJn8NO/p1CMhmWHfw3+ey4TUBYGTcTa9LYDZ/FbHVl0zM7RpoYw2jjwurdmUCXiAdta7EpQVM9mwDmABPGlHTWK4lx3ONHjAM55g33KQwfg5Bi47RuF1LUvPS5J+Q4Ur0+ZPOysRrYTx3/DafRWaCB6J35iCt2fY13TsDVjo6eKuQUSNhGscS2imorJW9IK9hPHx2k5zLuIwVE1oABDdc7rwLml35qUjae++XWUlT/t1VSqNaKlend1sY4mSln6iIN4v0somJEH9xwgbVkZRV4azb2dXF9Hov8DE/hmkXjJ/ckIJiJU8zdxvVoanIswVw27POOmr0mU285+aSw+DetrBrf+y63GawwYYkrKji+vRxP/xM+aUnGFrI2EwI4sMuoKnTYApv2fas/e3zpGEuJlUj3MoAhKFj0D+JomFhGhn/eZuwfxAP5tIFaAQ8w6zYajrCuRPYy8zPSpsslJK/8K3SI1Uqpz6wKnRXrBPLYMmzsQzcwutzHiTbkvSh8Xtv0uuKnsjhXFUAmLjTxM7tGw11RbnzNWqzmTH2bc9/vUfTM8XkXBg/PcI0WsRyDOQ== feng-aliyun-client'

echo "============================================"
echo " HermesClaw ECS SSH 恢复"
echo "============================================"

# ─── 步骤 1: 恢复 root 公钥 ───
log "恢复 root 公钥..."
mkdir -p /root/.ssh
chmod 700 /root/.ssh
echo "$PUBKEY" > /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
log "root authorized_keys 已写入 ($(wc -l < /root/.ssh/authorized_keys) 行)"

# ─── 步骤 2: 恢复 admin 公钥（如 admin 用户存在）───
if id admin &>/dev/null; then
  log "检测到 admin 用户，恢复其公钥..."
  mkdir -p /home/admin/.ssh
  chmod 700 /home/admin/.ssh
  echo "$PUBKEY" > /home/admin/.ssh/authorized_keys
  chmod 600 /home/admin/.ssh/authorized_keys
  chown -R admin:admin /home/admin/.ssh
  log "admin authorized_keys 已写入"
else
  warn "admin 用户不存在，跳过"
fi

# ─── 步骤 3: 配置 sshd（同时监听 22 与 2222）───
log "配置 sshd..."
SSHD_CONFIG=/etc/ssh/sshd_config
CP="$SSHD_CONFIG.bak.$(date +%Y%m%d%H%M%S)"
cp -a "$SSHD_CONFIG" "$CP"
warn "原 sshd_config 已备份至 $CP"

# 注释掉原有 Port 行，统一在文件头追加
sed -i -E 's/^[[:space:]]*Port[[:space:]]+/#Port /' "$SSHD_CONFIG"
sed -i -E 's/^[[:space:]]*#Port[[:space:]]+22/#Port 22/' "$SSHD_CONFIG"

# 在文件最前面插入 Port 配置（去重）
if ! grep -qE "^Port 22\b" "$SSHD_CONFIG"; then
  sed -i '1i Port 22' "$SSHD_CONFIG"
fi
if ! grep -qE "^Port 2222\b" "$SSHD_CONFIG"; then
  sed -i '2i Port 2222' "$SSHD_CONFIG"
fi

# 确保公钥认证开启
if grep -qE "^[[:space:]]*PubkeyAuthentication" "$SSHD_CONFIG"; then
  sed -i -E 's/^[[:space:]]*PubkeyAuthentication.*/PubkeyAuthentication yes/' "$SSHD_CONFIG"
else
  echo "PubkeyAuthentication yes" >> "$SSHD_CONFIG"
fi

# 验证配置语法
if sshd -t 2>&1 | tee /tmp/sshd_test.log | grep -q "error\|Bad"; then
  err "sshd 配置语法错误："
  cat /tmp/sshd_test.log
  err "请检查 $SSHD_CONFIG，已备份在 $CP"
  exit 1
else
  log "sshd 配置语法校验通过"
fi

# ─── 步骤 4: 重启 sshd ───
log "重启 sshd..."
# 兼容 Ubuntu/Debian 的 ssh 与 sshd 服务名
if systemctl list-unit-files | grep -q '^ssh\.service'; then
  systemctl restart ssh && log "ssh 服务已重启"
else
  systemctl restart sshd && log "sshd 服务已重启"
fi
sleep 1

# ─── 步骤 5: 防火墙放行 22 与 2222 ───
log "配置防火墙..."
if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 22/tcp 2>&1 | grep -v "Rules updated" || true
  ufw allow 2222/tcp 2>&1 | grep -v "Rules updated" || true
  log "UFW 已放行 22/2222"
elif command -v firewall-cmd &>/dev/null; then
  firewall-cmd --permanent --add-port=22/tcp 2>&1 || true
  firewall-cmd --permanent --add-port=2222/tcp 2>&1 || true
  firewall-cmd --reload 2>&1 || true
  log "firewalld 已放行 22/2222"
else
  warn "未检测到 UFW/firewalld，跳过防火墙配置（依赖阿里云安全组即可）"
fi

# ─── 步骤 6: 验证监听状态 ───
echo ""
log "=== sshd 监听端口 ==="
ss -tlnp | grep -E ':22\b|:2222\b' || warn "未检测到 22/2222 监听！请检查 sshd 状态"

echo ""
log "=== authorized_keys 校验 ==="
echo "root: $(wc -l < /root/.ssh/authorized_keys 2>/dev/null || echo '缺失') 行, 权限 $(stat -c '%a' /root/.ssh/authorized_keys 2>/dev/null || echo 'N/A')"
if id admin &>/dev/null; then
  echo "admin: $(wc -l < /home/admin/.ssh/authorized_keys 2>/dev/null || echo '缺失') 行, 权限 $(stat -c '%a' /home/admin/.ssh/authorized_keys 2>/dev/null || echo 'N/A')"
fi

echo ""
echo "============================================"
log " SSH 恢复完成"
echo "============================================"
echo ""
echo "下一步：从您的 Mac 执行以下命令验证："
echo "  ssh -i ~/.ssh/aliyun_rsa root@139.224.245.136   # 应能免密登录"
echo "  ssh aliyun                                       # 走 ~/.ssh/config 别名"
echo ""
echo "如果仍失败，请把以下命令输出贴给我："
echo "  ssh -vvv -i ~/.ssh/aliyun_rsa root@139.224.245.136 'echo OK' 2>&1 | tail -30"
echo ""
