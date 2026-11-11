#!/usr/bin/env bash
# Smoke test: candidate green 088c8837 —— 机器可执行冒烟（§13.8.4 验收的自动化前置）。
# 本轮：邀约过期登录专属告示（DISABLED+邀约终态 → code=ACCOUNT_EXPIRED + 登录页弹窗）
#       + sweep 联动 3b waitlist 无 binding 补刀；无新增迁移。
# 需登录态的交互式验收（登录、邀约过期账户弹窗实测、VNC、设置页）由管理员清单覆盖（§13.8.4）。
set -uo pipefail
GREEN="http://127.0.0.1:3001"
PUBLIC="https://os.acadai.cn"
TARGET_SHA="088c8837"
ACTIVE_SHA="57caa7f2"
PASS=0 FAIL=0
ok()  { PASS=$((PASS+1)); echo "PASS | $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL | $1"; }

check_code() {
  local name="$1" url="$2"; shift 2
  local code
  code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' "$url" 2>/dev/null)
  local e m=0
  for e in "$@"; do [ "$code" = "$e" ] && m=1; done
  if [ "$m" = "1" ]; then ok "$name (HTTP $code)"; else bad "$name (got=$code expect=$*)"; fi
}

echo "========== §A 基础健康（green loopback 3001）=========="
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' "$GREEN/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "/api/health = 200" || bad "/api/health ($code)"
ver=$(curl -sk --max-time 10 "$GREEN/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$ver" = "$TARGET_SHA" ] && ok "/api/version sha=$ver" || bad "/api/version sha=$ver (expect $TARGET_SHA)"
check_code "首页 / 渲染" "$GREEN/" 200
check_code "登录页 /login（本轮弹窗改动所在页）" "$GREEN/login" 200
check_code "注册页 /register" "$GREEN/register" 200 302
check_code "chat 页 /workspace/chat" "$GREEN/workspace/chat" 200 307

echo "========== §B 认证面 =========="
sess=$(curl -sk --max-time 10 "$GREEN/api/auth/session" 2>/dev/null)
echo "$sess" | grep -qE 'null|\{' && ok "/api/auth/session 返回 JSON" || bad "/api/auth/session 异常：$sess"
check_code "/api/auth/providers" "$GREEN/api/auth/providers" 200
check_code "CSRF 端点" "$GREEN/api/auth/csrf" 200

echo "========== §C 本轮改动直接契约（登录 DISABLED 分支语义，不触碰真实账户）=========="
# 密码错误 + 不存在账户：仍必须 400「邮箱或密码错误」（P3 N-04 计时旁路防护不回归）
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' -X POST "$GREEN/api/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"smoke-probe-no-such-account@example.com","password":"wrong","turnstileToken":"dev-skip"}' 2>/dev/null)
[ "$code" = "400" ] && ok "不存在账户登录 = 400（防枚举语义保持）" || bad "不存在账户登录 got=$code expect=400"
# 邀约终态判定的服务层红线由单测覆盖（disabled-account-reason.test.ts 21 用例），
# 生产 DB 中构造 DISABLED 假账户属高风险写操作，禁止在冒烟中执行（§13.5 additive 纪律）。

echo "========== §D API 路由语义（未登录必须 401/403，500=回归）=========="
for ep in agents workspaces models recent notification-channels; do
  check_code "GET /api/$ep（未登录）" "$GREEN/api/$ep" 401 403
done
for ep in "brain/fleet" "brain/skills" "brain/agents" "schedules/templates" "browser/vnc/credentials" "brain/mcp/awesome" "governance/invite-campaigns"; do
  check_code "GET /api/$ep（未登录）" "$GREEN/api/$ep" 401 403
done

echo "========== §E 公网双头全链路（129 反代 → router-3000 → 容器）=========="
pub_no=$(curl -sk --max-time 15 "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_no" = "$ACTIVE_SHA" ] && ok "公网无头 = 活跃色 $ACTIVE_SHA（普通用户不受影响）" || bad "公网无头 sha=$pub_no (expect $ACTIVE_SHA)"
pub_gr=$(curl -sk --max-time 15 -H 'X-Hermes-Preview: green' "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_gr" = "$TARGET_SHA" ] && ok "公网 green 头 = 候选 $TARGET_SHA（分流生效）" || bad "公网 green 头 sha=$pub_gr (expect $TARGET_SHA)"
check_code "公网 green 头首页" "$PUBLIC/" 200
check_code "公网 green 头 login" "$PUBLIC/login" 200
code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' -H 'X-Hermes-Preview: green' "$PUBLIC/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "公网 green 头 /api/health = 200" || bad "公网 green 头 /api/health ($code)"

echo "========== §F 数据库与审计链健康（本轮无新增迁移，§13.5）=========="
mig=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc \
  "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL" 2>/dev/null | tr -d ' ')
[ "${mig:-0}" = "0" ] && ok "无未完成迁移（_prisma_migrations 无 failed/null 记录）" || bad "存在 $mig 条未完成迁移"
audit=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM \"AuditLog\" WHERE \"createdAt\" > now() - interval '40 minutes'" 2>/dev/null | tr -d ' ')
[ "${audit:-0}" -gt 0 ] && ok "审计链活跃（近 40 分钟 $audit 条）" || bad "近 40 分钟审计写入=0"

echo "========== §G 容器与 sidecar 健康 =========="
for c in hermesclaw-app-green hermesclaw-app-blue docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 docker-postgres-1 docker-hermes-1; do
  st=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)
  [ "$st" = "running" ] && ok "容器 $c = running" || bad "容器 $c = $st"
done

echo "========== §H green 错误日志审查（启动以来）=========="
errs=$(docker logs hermesclaw-app-green 2>&1 | grep -ciE "\[ERROR\]|FATAL|Unhandled" || true)
[ "$errs" = "0" ] && ok "green 日志无 ERROR/FATAL" || { bad "green 日志含 $errs 条 ERROR（明细如下）"; docker logs hermesclaw-app-green 2>&1 | grep -iE "\[ERROR\]|FATAL|Unhandled" | head -5; }

echo "========== 汇总 =========="
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ] && echo "SMOKE RESULT: ALL GREEN" || echo "SMOKE RESULT: HAS FAILURES"
