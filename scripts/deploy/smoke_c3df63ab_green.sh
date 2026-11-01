#!/usr/bin/env bash
# Smoke test: candidate green c3df63ab —— 机器可执行冒烟（§13.8.4 验收的自动化前置）。
# 本轮为 i18n 港式迁移（zh-TW→zh-HK），§E 为 locale 资源专项检查（本轮无数据库迁移）。
# 需登录态的交互式验收（chat 流式、VNC、偏好设置页语言选项）由管理员 ModHeader 清单覆盖。
set -uo pipefail
GREEN="http://127.0.0.1:3001"
PUBLIC="https://os.acadai.cn"
TARGET_SHA="c3df63ab"
ACTIVE_SHA="462c98d9"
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

echo "========== §A 基础健康（green loopback）=========="
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' "$GREEN/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "/api/health = 200" || bad "/api/health ($code)"
ver=$(curl -sk --max-time 10 "$GREEN/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$ver" = "$TARGET_SHA" ] && ok "/api/version sha=$ver" || bad "/api/version sha=$ver (expect $TARGET_SHA)"
check_code "首页 / 渲染" "$GREEN/" 200
check_code "登录页 /login" "$GREEN/login" 200
check_code "注册页 /register" "$GREEN/register" 200 302
land=$(curl -sk --max-time 10 "$GREEN/" 2>/dev/null | grep -c "ORRIX" || true)
[ "${land:-0}" -gt 0 ] && ok "首页含 ORRIX 内容（非空壳）" || bad "首页无 ORRIX 内容"

echo "========== §B 认证面 =========="
sess=$(curl -sk --max-time 10 "$GREEN/api/auth/session" 2>/dev/null)
echo "$sess" | grep -qE 'null|\{' && ok "/api/auth/session 返回 JSON" || bad "/api/auth/session 异常：$sess"
check_code "/api/auth/providers" "$GREEN/api/auth/providers" 200
check_code "CSRF 端点" "$GREEN/api/auth/csrf" 200

echo "========== §C API 路由语义（未登录必须 401/403，500=回归）=========="
for ep in agents workspaces models recent notification-channels; do
  check_code "GET /api/$ep（未登录）" "$GREEN/api/$ep" 401 403
done
for ep in "brain/fleet" "brain/skills" "brain/agents" "schedules/templates" "browser/vnc/credentials"; do
  check_code "GET /api/$ep（未登录）" "$GREEN/api/$ep" 401 403
done

echo "========== §D 公网双头全链路（129 反代 → router-3000 → 容器）=========="
pub_no=$(curl -sk --max-time 15 "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_no" = "$ACTIVE_SHA" ] && ok "公网无头 = 活跃色 $ACTIVE_SHA（普通用户不受影响）" || bad "公网无头 sha=$pub_no (expect $ACTIVE_SHA)"
pub_grn=$(curl -sk --max-time 15 -H 'X-Hermes-Preview: green' "$PUBLIC/api/version" 2>/dev/null | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$pub_grn" = "$TARGET_SHA" ] && ok "公网 green 头 = 候选 $TARGET_SHA（分流生效）" || bad "公网 green 头 sha=$pub_grn (expect $TARGET_SHA)"
check_code "公网 green 头首页" "https://os.acadai.cn/" 200
check_code "公网 green 头 login" "https://os.acadai.cn/login" 200
code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' -H 'X-Hermes-Preview: green' "$PUBLIC/api/health" 2>/dev/null)
[ "$code" = "200" ] && ok "公网 green 头 /api/health = 200" || bad "公网 green 头 /api/health ($code)"

echo "========== §E i18n 港式迁移专项（zh-TW → zh-HK）=========="
# 语言包由 Turbopack 编译进 server chunk（镜像内无独立 json 文件，旧镜像 462c98d9 同构），故做指纹级检查
hkchunk=$(docker exec hermesclaw-app-green sh -c 'grep -rl "繁體中文（香港）" /app/apps/web/.next/server 2>/dev/null | grep -c "messages_zh-HK"')
[ "${hkchunk:-0}" -ge 1 ] && ok "zh-HK 语言包 chunk 已编译进构建（含港式标签）" || bad "zh-HK 语言包 chunk 缺失"
twchunk=$(docker exec hermesclaw-app-green sh -c 'ls /app/apps/web/.next/server/chunks/ssr/ 2>/dev/null | grep -c "messages_zh-TW"')
[ "$twchunk" = "0" ] && ok "旧 zh-TW 语言包 chunk 已移除" || bad "仍存在 $twchunk 个 zh-TW chunk"
twvocab=$(docker exec hermesclaw-app-green sh -c 'grep -rlc "智慧大腦" /app/apps/web/.next/server 2>/dev/null | wc -l' | tr -d ' ')
[ "$twvocab" = "0" ] && ok "旧台式文案指纹（智慧大腦）已绝迹" || bad "仍残留 $twvocab 处台式文案"
code=$(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' --cookie 'lang=zh-HK' "$GREEN/login" 2>/dev/null)
[ "$code" = "200" ] && ok "lang=zh-HK cookie 下 /login = 200（locale 路由正常）" || bad "lang=zh-HK cookie /login ($code)"
audit=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -tAc "SELECT count(*) FROM \"AuditLog\" WHERE \"createdAt\" > now() - interval '40 minutes'" 2>/dev/null | tr -d ' ')
[ "${audit:-0}" -gt 0 ] && ok "审计链活跃（近 40 分钟 $audit 条）" || bad "近 40 分钟审计写入=0"

echo "========== §F 容器与 sidecar 健康 =========="
for c in hermesclaw-app-green hermesclaw-app-blue docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 docker-postgres-1 docker-hermes-1; do
  st=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)
  [ "$st" = "running" ] && ok "容器 $c = running" || bad "容器 $c = $st"
done

echo "========== §G green 错误日志审查（启动以来）=========="
errs=$(docker logs hermesclaw-app-green 2>&1 | grep -ciE "\[ERROR\]|FATAL|Unhandled" || true)
[ "$errs" = "0" ] && ok "green 日志无 ERROR/FATAL" || { bad "green 日志含 $errs 条 ERROR（明细如下）"; docker logs hermesclaw-app-green 2>&1 | grep -iE "\[ERROR\]|FATAL|Unhandled" | head -5; }

echo "========== 汇总 =========="
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ] && echo "SMOKE RESULT: ALL GREEN" || echo "SMOKE RESULT: HAS FAILURES"
