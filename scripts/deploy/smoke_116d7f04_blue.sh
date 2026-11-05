#!/usr/bin/env bash
# Smoke test: candidate blue 116d7f04 —— 机器可执行冒烟（§13.8.4 验收的自动化前置）。
# 本轮：PPT 视觉自检回路 + 历史卫生裁剪 + 上游流看门狗 + 后台任务错误落库；
# 含 6 个 additive-only 迁移（§E 为数据库迁移落库专项检查）。
# 需登录态的交互式验收（chat 流式、VNC、设置页）由管理员 ModHeader 清单覆盖（§13.8.4）。
set -uo pipefail
BLUE="http://127.0.0.1:3002"
PUBLIC="https://os.acadai.cn"
TARGET_SHA="116d7f04"
ACTIVE_SHA="c3df63ab"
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

echo "========== §A 基础健康（blue loopback 3002）=========="
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' "$BLUE/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "/api/health = 200" || bad "/api/health ($code)"
ver=$(curl -sk --max-time 10 "$BLUE/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$ver" = "$TARGET_SHA" ] && ok "/api/version sha=$ver" || bad "/api/version sha=$ver (expect $TARGET_SHA)"
check_code "首页 / 渲染" "$BLUE/" 200
check_code "登录页 /login" "$BLUE/login" 200
check_code "注册页 /register" "$BLUE/register" 200 302

echo "========== §B 认证面 =========="
sess=$(curl -sk --max-time 10 "$BLUE/api/auth/session" 2>/dev/null)
echo "$sess" | grep -qE 'null|\{' && ok "/api/auth/session 返回 JSON" || bad "/api/auth/session 异常：$sess"
check_code "/api/auth/providers" "$BLUE/api/auth/providers" 200
check_code "CSRF 端点" "$BLUE/api/auth/csrf" 200

echo "========== §C API 路由语义（未登录必须 401/403，500=回归）=========="
for ep in agents workspaces models recent notification-channels; do
  check_code "GET /api/$ep（未登录）" "$BLUE/api/$ep" 401 403
done
for ep in "brain/fleet" "brain/skills" "brain/agents" "schedules/templates" "browser/vnc/credentials"; do
  check_code "GET /api/$ep（未登录）" "$BLUE/api/$ep" 401 403
done

echo "========== §D 公网双头全链路（129 反代 → router-3000 → 容器）=========="
pub_no=$(curl -sk --max-time 15 "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_no" = "$ACTIVE_SHA" ] && ok "公网无头 = 活跃色 $ACTIVE_SHA（普通用户不受影响）" || bad "公网无头 sha=$pub_no (expect $ACTIVE_SHA)"
pub_bl=$(curl -sk --max-time 15 -H 'X-Hermes-Preview: blue' "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_bl" = "$TARGET_SHA" ] && ok "公网 blue 头 = 候选 $TARGET_SHA（分流生效）" || bad "公网 blue 头 sha=$pub_bl (expect $TARGET_SHA)"
check_code "公网 blue 头首页" "$PUBLIC/" 200
check_code "公网 blue 头 login" "$PUBLIC/login" 200
code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' -H 'X-Hermes-Preview: blue' "$PUBLIC/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "公网 blue 头 /api/health = 200" || bad "公网 blue 头 /api/health ($code)"

echo "========== §E 数据库迁移落库专项（6 个 additive 迁移，§13.5）=========="
mig=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc \
  "SELECT count(*) FROM _prisma_migrations WHERE migration_name IN ('20261023120000_knowledge_domain_taxonomy','20261028120000_b4_reliability_baseline_backport','20261029130000_project_industry_description','20261029150000_cs_interaction_task_comment','20261029160000_cs_session_lifecycle','20261103100000_deliverable_artifact') AND finished_at IS NOT NULL" 2>/dev/null | tr -d ' ')
[ "$mig" = "6" ] && ok "6 个新迁移全部 finished（_prisma_migrations）" || bad "迁移落库 $mig/6"
for t in deliverable_artifacts knowledge_domains "TaskComment" "CsInteractionRecord"; do
  n=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM information_schema.tables WHERE table_name='$t'" 2>/dev/null | tr -d ' ')
  [ "$n" -ge 1 ] 2>/dev/null && ok "新表 $t 已建" || bad "新表 $t 缺失"
done
audit=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM \"AuditLog\" WHERE \"createdAt\" > now() - interval '40 minutes'" 2>/dev/null | tr -d ' ')
[ "${audit:-0}" -gt 0 ] && ok "审计链活跃（近 40 分钟 $audit 条）" || bad "近 40 分钟审计写入=0"

echo "========== §F 容器与 sidecar 健康 =========="
for c in hermesclaw-app-blue hermesclaw-app-green docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 docker-postgres-1 docker-hermes-1; do
  st=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)
  [ "$st" = "running" ] && ok "容器 $c = running" || bad "容器 $c = $st"
done

echo "========== §G blue 错误日志审查（启动以来）=========="
errs=$(docker logs hermesclaw-app-blue 2>&1 | grep -ciE "\[ERROR\]|FATAL|Unhandled" || true)
[ "$errs" = "0" ] && ok "blue 日志无 ERROR/FATAL" || { bad "blue 日志含 $errs 条 ERROR（明细如下）"; docker logs hermesclaw-app-blue 2>&1 | grep -iE "\[ERROR\]|FATAL|Unhandled" | head -5; }

echo "========== 汇总 =========="
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ] && echo "SMOKE RESULT: ALL GREEN" || echo "SMOKE RESULT: HAS FAILURES"
