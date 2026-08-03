#!/usr/bin/env bash
#
# HermesClaw 生产环境密钥一键生成脚本
# ----------------------------------------------------------------------------
# 用法：bash scripts/gen-prod-secrets.sh
#
# 输出：所有需要随机生成的密钥，可直接粘贴到 production.env
# ----------------------------------------------------------------------------
set -euo pipefail

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'

echo -e "${YELLOW}============================================${NC}"
echo -e "${YELLOW} HermesClaw 生产密钥生成${NC}"
echo -e "${YELLOW}============================================${NC}"
echo ""
echo -e "${GREEN}[必填] 数据库与认证${NC}"
echo "POSTGRES_PASSWORD=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)"
echo "DATABASE_URL=postgresql://postgres:$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)@postgres:5432/hermesclaw"
echo "AUTH_SECRET=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)"
echo "CRON_SECRET=$(openssl rand -hex 32)"
echo "AUDIT_HMAC_SECRET=$(openssl rand -hex 32)"
echo "ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=' | head -c 24)"
echo ""
echo -e "${GREEN}[必填] OpenClaw Gateway${NC}"
echo "OPENCLAW_GATEWAY_TOKEN=$(openssl rand -hex 32)"
echo ""
echo -e "${GREEN}[必填] VNC 浏览器面板${NC}"
echo "NEXT_PUBLIC_VNC_PASSWORD=$(openssl rand -base64 16 | tr -d '/+=' | head -c 16)"
echo ""
echo -e "${GREEN}[必填] 邀约系统${NC}"
echo "INVITE_DEFAULT_PASSWORD=$(openssl rand -base64 12 | tr -d '/+=' | head -c 12)"
echo "INVITE_RECIPIENT_KEY=$(openssl rand -hex 32)"
echo ""
echo -e "${YELLOW}============================================${NC}"
echo -e "${YELLOW} 以上密钥已生成，请复制到 production.env${NC}"
echo -e "${YELLOW} 以下变量需手动填入（非随机生成）${NC}"
echo -e "${YELLOW}============================================${NC}"
echo ""
echo "# 需手动填入的变量："
echo "DEEPSEEK_API_KEY=sk-<从 https://platform.deepseek.com/api_keys 获取>"
echo "ANTHROPIC_API_KEY=sk-ant-<从 https://console.anthropic.com/ 获取>"
echo "GOOGLE_CLIENT_ID=<从 Google Cloud Console 获取>.apps.googleusercontent.com"
echo "GOOGLE_CLIENT_SECRET=<从 Google Cloud Console 获取>"
echo "TURNSTILE_SECRET_KEY=<0x开头，从 Cloudflare Dashboard 获取>"
echo "NEXT_PUBLIC_TURNSTILE_SITE_KEY=<0x开头，从 Cloudflare Dashboard 获取>"
echo ""
echo "# 域名相关（替换为您的域名）"
echo "NEXT_PUBLIC_APP_URL=https://<您的域名>"
echo "AUTH_URL=https://<您的域名>/api/auth"
echo "NEXTAUTH_URL=https://<您的域名>/api/auth"
echo ""
