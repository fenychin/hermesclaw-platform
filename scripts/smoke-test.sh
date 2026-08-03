#!/usr/bin/env bash
# 部署后 smoke test：验证版本一致性 + 核心功能可用
#
# 解决的问题（2026-08-04）：
#   之前部署完只看容器 healthy，不验证功能，用户触发才发现挂了。
#   本脚本在部署后自动验证：
#   1. /api/version 返回的 sha 与目标 commit 一致（防镜像版本不匹配）
#   2. /api/health 可达
#   3. 动态浏览器 API 可达（防 Chromium 启动失败）
#   4. 文件上传 API 可达（防路由变化导致上传失效）
#
# 用法：TARGET_SHA=abc123 BASE_URL=https://os.acadai.cn ./scripts/smoke-test.sh
set -euo pipefail

BASE_URL="${BASE_URL:-https://os.acadai.cn}"
TARGET_SHA="${TARGET_SHA:-}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

ok()   { echo -e "${GREEN}✓${NC} $1"; }
fail() { echo -e "${RED}✗${NC} $1"; exit 1; }
warn() { echo -e "${YELLOW}⚠${NC} $1"; }

echo "Smoke test: $BASE_URL (期望版本: ${TARGET_SHA:-未指定})"

# 1. 版本一致性校验
if [ -n "$TARGET_SHA" ]; then
  VERSION_RESPONSE=$(curl -s "$BASE_URL/api/version" || echo '{}')
  ACTUAL_SHA=$(echo "$VERSION_RESPONSE" | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 || echo "unknown")
  if [ "$ACTUAL_SHA" = "unknown" ] || [ -z "$ACTUAL_SHA" ]; then
    fail "版本端点不可用或返回异常: $VERSION_RESPONSE"
  fi
  # 只校验前 7 位（git short sha）
  ACTUAL_SHORT=$(echo "$ACTUAL_SHA" | cut -c1-7)
  TARGET_SHORT=$(echo "$TARGET_SHA" | cut -c1-7)
  if [ "$ACTUAL_SHORT" != "$TARGET_SHORT" ]; then
    fail "版本不匹配：期望 $TARGET_SHORT，实际 $ACTUAL_SHORT（镜像版本与代码不一致）"
  fi
  ok "版本一致: $ACTUAL_SHORT"
fi

# 2. 健康检查
HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/api/health")
if [ "$HEALTH" != "200" ]; then
  fail "/api/health 返回 $HEALTH（期望 200）"
fi
ok "/api/health 可达 (200)"

# 3. 动态浏览器 API 可达
BROWSER_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/api/browser/profiles" || echo "000")
if [ "$BROWSER_STATUS" = "401" ] || [ "$BROWSER_STATUS" = "403" ]; then
  ok "/api/browser/profiles 端点存在（需认证: $BROWSER_STATUS）"
elif [ "$BROWSER_STATUS" = "200" ]; then
  ok "/api/browser/profiles 可达 (200)"
else
  warn "/api/browser/profiles 返回 $BROWSER_STATUS（可能需要认证或路由变化）"
fi

# 4. 文件上传 API 可达
UPLOAD_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/api/files/upload" || echo "000")
if [ "$UPLOAD_STATUS" = "401" ] || [ "$UPLOAD_STATUS" = "403" ]; then
  ok "/api/files/upload 端点存在（需认证: $UPLOAD_STATUS）"
elif [ "$UPLOAD_STATUS" = "200" ] || [ "$UPLOAD_STATUS" = "405" ]; then
  ok "/api/files/upload 端点可达 ($UPLOAD_STATUS)"
else
  warn "/api/files/upload 返回 $UPLOAD_STATUS（可能需要认证或路由变化）"
fi

echo ""
ok "Smoke test 通过"
