#!/usr/bin/env bash
# Smoke test: candidate blue c7ac368b —— 机器可执行部分的逐一冒烟（§13.8.4 验收的自动化前置）
# 范围：基础健康 / 认证面 / API 路由语义（未登录 401/403，出现 500 即回归）/
#       公网双头全链路 / 数据库迁移落库核验 / 容器与 sidecar 健康 / 错误日志审查。
# 需登录态的交互式验收（chat 流式、VNC、编队 UI）由管理员 ModHeader 清单覆盖。
set -uo pipefail
BLUE="http://127.0.0.1:3002"
PUBLIC="https://os.acadai.cn"
TARGET_SHA="c7ac368b"
OLD_SHA="f97037c8"
PASS=0 FAIL=0
ok()  { PASS=$((PASS+1)); echo "PASS | $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL | $1"; }

check_code() { # $1=名称 $2=URL $3..=可接受 HTTP 码
  local name="$1" url="$2"; shift 2
  local code
  code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' "$url" 2>/dev/null)
  local e m=0
  for e in "$@"; do [ "$code" = "$e" ] && m=1; done
  if [ "$m" = "1" ]; then ok "$name (HTTP $code)"; else bad "$name（got=$code expect=$*）"; fi
}

echo "════════ §A 基础健康（blue loopback）════════"
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' "$BLUE/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "/api/health = 200" || bad "/api/health（$code）"
ver=$(curl -sk --max-time 10 "$BLUE/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$ver" = "$TARGET_SHA" ] && ok "/api/version sha=$ver" || bad "/api/version sha=$ver（期望 $TARGET_SHA）"
check_code "首页 / 渲染" "$BLUE/" 200
check_code "登录页 /login" "$BLUE/login" 200
check_code "注册页 /register" "$BLUE/register" 200 302
land=$(curl -sk --max-time 10 "$BLUE/" 2>/dev/null | grep -c "ORRIX" || true)
[ "${land:-0}" -gt 0 ] && ok "首页含 ORRIX 内容（非空壳）" || bad "首页无 ORRIX 内容"

echo "════════ §B 认证面 ═════════"
sess=$(curl -sk --max-time 10 "$BLUE/api/auth/session" 2>/dev/null)
echo "$sess" | grep -qE 'null|\{' && ok "/api/auth/session 返回 JSON" || bad "/api/auth/session 异常：$sess"
check_code "/api/auth/providers" "$BLUE/api/auth/providers" 200
check_code "CSRF 端点" "$BLUE/api/auth/csrf" 200

echo "════════ §C API 路由语义（未登录必须 401/403，500=回归）═════════"
for ep in agents workspaces models recent notification-channels; do
  check_code "GET /api/$ep（未登录）" "$BLUE/api/$ep" 401 403
done
for ep in "brain/fleet" "brain/skills" "brain/agents" "schedules/templates" "browser/vnc/credentials"; do
  check_code "GET /api/$ep（未登录）" "$BLUE/api/$ep" 401 403
done

echo "════════ §D 公网双头全链路（129 反代 → router-3000 → 容器）═════════"
pub_no=$(curl -sk --max-time 15 "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_no" = "$OLD_SHA" ] && ok "公网无头 = 活跃色 $OLD_SHA（普通用户不受影响）" || bad "公网无头 sha=$pub_no（期望 $OLD_SHA）"
pub_blue=$(curl -sk --max-time 15 -H 'X-Hermes-Preview: blue' "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_blue" = "$TARGET_SHA" ] && ok "公网 blue 头 = 候选 $TARGET_SHA（分流生效）" || bad "公网 blue 头 sha=$pub_blue（期望 $TARGET_SHA）"
check_code "公网 blue 头首页" "https://os.acadai.cn/" 200
check_code "公网 blue 头 login" "https://os.acadai.cn/login" 200
code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' -H 'X-Hermes-Preview: blue' "$PUBLIC/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "公网 blue 头 /api/health = 200" || bad "公网 blue 头 /api/health（$code）"

echo "════════ §E 数据库迁移落库核验（blue 启动自动迁移）═════════"
mig=$(docker exec hermesclaw-app-blue sh -c 'ls /app/prisma/migrations 2>/dev/null | grep -c 20261019120000' 2>/dev/null || echo 0)
col=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT column_name FROM information_schema.columns WHERE table_name='WorkspaceSettings' AND column_name='defaultModel'" 2>/dev/null | tr -d ' ')
[ "$col" = "defaultModel" ] && ok "WorkspaceSettings.defaultModel 列存在" || bad "defaultModel 列缺失"
def=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT column_default FROM information_schema.columns WHERE table_name='WorkspaceSettings' AND column_name='defaultModel'" 2>/dev/null)
echo "$def" | grep -q "deepseek-flash" && ok "defaultModel DB 默认值 = deepseek-flash" || bad "defaultModel 默认值=$def"
val=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM \"WorkspaceSettings\" WHERE \"defaultModel\" IN ('deepseek-v4-flash','deepseek-v4-flash-vision-exp')" 2>/dev/null | tr -d ' ')
[ "$val" = "0" ] && ok "存量行已归一（旧名残留=0）" || bad "仍有 $val 行残留旧模型名"
agentcol=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM information_schema.columns WHERE table_name='Agent' AND column_name='externalPluginHooks'" 2>/dev/null | tr -d ' ')
[ "$agentcol" = "1" ] && ok "Agent.externalPluginHooks 列存在" || bad "externalPluginHooks 列缺失"
migrec=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM _prisma_migrations WHERE migration_name='20261019120000_deepseek_flash_model_rename' AND finished_at IS NOT NULL" 2>/dev/null | tr -d ' ')
[ "$migrec" = "1" ] && ok "迁移 20261019120000 已登记并完成" || bad "迁移记录异常（$migrec）"
audit=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM \"AuditLog\" WHERE \"createdAt\" > now() - interval '40 minutes'" 2>/dev/null | tr -d ' ')
[ "${audit:-0}" -gt 0 ] && ok "审计链活跃（近 40 分钟 $audit 条）" || bad "近 40 分钟审计写入=0"

echo "════════ §F 容器与 sidecar 健康 ═════════"
for c in hermesclaw-app-blue hermesclaw-app-green docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-orchestrator-1 docker-postgres-1 docker-hermes-1; do
  st=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)
  [ "$st" = "running" ] && ok "容器 $c = running" || bad "容器 $c = $st"
done
rsvc=$(docker inspect -f '{{.State.Status}}' docker-browser-use-svc-1 2>/dev/null || echo missing)
[ "$rsvc" = "running" ] && ok "容器 docker-browser-use-svc-1 = running" || bad "容器 docker-browser-use-svc-1 = $rsvc"

echo "════════ §G blue 错误日志审查（启动以来）═════════"
errs=$(docker logs hermesclaw-app-blue 2>&1 | grep -ciE "\[ERROR\]|FATAL|Unhandled" || true)
[ "$errs" = "0" ] && ok "blue 日志无 ERROR/FATAL" || { bad "blue 日志含 $errs 条 ERROR（明细如下）"; docker logs hermesclaw-app-blue 2>&1 | grep -iE "\[ERROR\]|FATAL|Unhandled" | head -5; }

echo "════════ 汇总 ══════════"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ] && echo "SMOKE RESULT: ALL GREEN" || echo "SMOKE RESULT: HAS FAILURES"
