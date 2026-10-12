#!/usr/bin/env bash
#
# HermesClaw V-05 断链根治终态证明脚本（部署主机执行）
#
# 目的：
#   在生产部署主机对「chat 记忆读写 remote 调用 status=success」做首次真实观测留痕
#   （docs/m11-phase3-staging-canary-report.md §4 V-05 / §5.3；计划文档总验收清单末项）。
#   本机无 docker 不可伪造，故以脚本形式交付部署主机执行。
#
# 自动化证明链（全部在生产容器网络内）：
#   1. 健康预检：/healthz 必须 ok=true 且 upstream=reachable（同时探测桥接器版本）
#   2. 双向探针：经 app 容器按生产同构路径 POST /v{ver}/memory/write → read 回读校验
#      （与 client.ts 逐字节一致：{baseUrl}/v{version}/memory/* + X-Hermes-Version 头）
#   3. 审计负证据：探针窗口内 hermes.remote.unreachable 审计增量必须为 0（零降级）
#   4. 日志正证据：从 hermes 容器日志捕获首次 status=success 行（首次生产观测）+ 本次探针行
#   5. digest 锚定：捕获上游镜像真实 digest（V-06 协同，禁止本地构造）
#   6. 证据落盘：JSON + 可直接回填报告 §5.3 的 Markdown 片段
#
# chat 级人工观测补充（V-05 原文「登录 → chat 写记忆 + 读记忆」）：
#   操作者完成 chat 级操作后运行 --observe 模式捕获窗口内 status=success 行（见下方用法）。
#
# 用法：
#   sudo ./scripts/v05-remote-success-proof.sh                 # 自动化证明（探针 + 证据包）
#   sudo ./scripts/v05-remote-success-proof.sh --observe 120   # chat 级操作后捕获 120s 观测窗口
#
# 前提：
#   - V-01 已通过：docker compose -f docker/docker-compose.prod.yml up -d 全栈 Up
#   - 在仓库根目录或任意可 docker ps 的主机执行（建议 sudo）
#   - 探针使用固定 key 幂等覆盖（桥接器 store 对同 key replace），不产生数据膨胀；
#     探针条目会留存于 hermes_memory_data 卷（桥接器 store 不实现 ttl），属预期
#
# 退出码：0 = 通过；1 = 任一门禁失败
#
set -euo pipefail

# ─── 配置（可用环境变量覆盖） ───────────────────────────
EVIDENCE_DIR="${V05_EVIDENCE_DIR:-/var/log/hermesclaw/v05}"
PROBE_KEY="${V05_PROBE_KEY:-v05-remote-proof-probe}"          # 固定 key → 复跑幂等覆盖
HERMES_BASE_URL="${V05_HERMES_BASE_URL:-http://hermes:8000}"  # app 容器内视角（= prod.yml HERMES_API_URL）
HERMES_IMAGE="${V05_HERMES_IMAGE:-nousresearch/hermes-agent:v2026.8.31}"
FALLBACK_BRIDGE_VERSION="${V05_BRIDGE_VERSION:-0.21.0}"       # /healthz 不可解析时的回退
AUDIT_ACTION="hermes.remote.unreachable"                      # P3-3 degradation-audit 落库 action
LATENCY_BUDGET_MS=3000                                        # canary P95 阈值（报告 §3.1：client timeout 30s 的 10%）

# ─── 颜色与日志 ─────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }
warn() { echo -e "${YELLOW}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }
err()  { echo -e "${RED}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }
die()  { err "$1"; exit 1; }

# ─── 容器发现（对齐报告 §3.3 采集命令的命名过滤） ─────────
find_container() {
  docker ps -q --filter "name=$1" --filter status=running | head -n1
}

APP_CT="${V05_APP_CONTAINER:-$(find_container _app_)}"
HERMES_CT="${V05_HERMES_CONTAINER:-$(find_container _hermes_)}"

# ─── app 容器内执行 node（stdin 脚本，避免引号地狱） ───────
# 用法：exec_node -e VAR=val ... <<'EOF' ... EOF
exec_node() {
  docker exec -i "$@" "$APP_CT" node -
}

# ─── 审计计数（报告 §3.3 同构：app 容器内 Prisma 查询） ─────
audit_unreachable_count() {
  exec_node -e "V05_ACTION=${AUDIT_ACTION}" <<'NODE_EOF' 2>/dev/null
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  const n = await p.auditLog.count({ where: { action: process.env.V05_ACTION } });
  console.log(n);
  await p.$disconnect();
})().catch((e) => { console.error(String(e)); process.exit(1); });
NODE_EOF
}

# ─── 模式分发 ───────────────────────────────────────
OBSERVE_SECONDS=""
if [ "${1:-}" = "--observe" ]; then
  OBSERVE_SECONDS="${2:-120}"
  case "$OBSERVE_SECONDS" in (*[!0-9]*|'') die "--observe 需要秒数参数，如 --observe 120";; esac
fi

echo "============================================="
echo "  V-05 断链根治终态证明 $(date '+%Y-%m-%d %H:%M:%S')"
echo "  目标：remote memory 调用 status=success 首次生产观测留痕"
echo "============================================="

command -v docker &>/dev/null || die "docker 未安装"
[ -n "$APP_CT" ]    || die "未发现 app 容器（docker ps 过滤 name=_app_）；请先执行 V-01 起全栈"
[ -n "$HERMES_CT" ] || die "未发现 hermes 容器（docker ps 过滤 name=_hermes_）；请先执行 V-01 起全栈"
log "发现容器：app=$(docker inspect -f '{{.Name}}' "$APP_CT") hermes=$(docker inspect -f '{{.Name}}' "$HERMES_CT")"

mkdir -p "$EVIDENCE_DIR"
STAMP="$(date '+%Y%m%d-%H%M%S')"
START_EPOCH="$(date +%s)"
JSON_FILE="${EVIDENCE_DIR}/v05-proof-${STAMP}.json"
MD_FILE="${EVIDENCE_DIR}/v05-proof-${STAMP}.md"
HOSTNAME_NOW="$(hostname)"

# ============================================================
# 模式 A：--observe —— chat 级人工操作后的观测窗口捕获
# ============================================================
if [ -n "$OBSERVE_SECONDS" ]; then
  log "观测模式：捕获 hermes 容器近 ${OBSERVE_SECONDS}s 日志 + 审计计数"
  SUCCESS_LINES="$(docker logs --since "${OBSERVE_SECONDS}s" "$HERMES_CT" 2>&1 | grep 'status=success' || true)"
  AUDIT_NOW="$(audit_unreachable_count || echo 'query-failed')"
  LINE_COUNT="$(printf '%s' "$SUCCESS_LINES" | grep -c 'status=success' || true)"

  {
    "{"
    "  \"mode\": \"observe\", \"observedAt\": \"$(date -Is)\", \"windowSeconds\": ${OBSERVE_SECONDS},"
    "  \"statusSuccessLineCount\": ${LINE_COUNT},"
    "  \"unreachableAudits\": \"${AUDIT_NOW}\","
    "  \"lines\": ["
    printf '%s\n' "$SUCCESS_LINES" | grep 'status=success' | sed 's/^/    /;s/$/,/' | sed '$s/,$//' || true
    "  ]"
    "}"
  } > "$JSON_FILE"

  if [ "${LINE_COUNT:-0}" -ge 1 ]; then
    log "观测 PASS：捕获 ${LINE_COUNT} 条 status=success（chat 级生产观测留痕）→ ${JSON_FILE}"
    exit 0
  fi
  warn "窗口内未见 status=success；请确认已执行 chat 记忆写/读后再跑（审计计数见 ${JSON_FILE}）"
  exit 1
fi

# ============================================================
# 模式 B（默认）：自动化证明链
# ============================================================

# ─── 步骤 1：健康预检（同时探测桥接器版本） ──────────────
log "步骤 1/5：健康预检 ${HERMES_BASE_URL}/healthz（经 app 容器，生产同网络路径）"
HEALTH_JSON="$(exec_node -e "V05_BASE=${HERMES_BASE_URL}" <<'NODE_EOF'
fetch(process.env.V05_BASE + '/healthz', { signal: AbortSignal.timeout(10000) })
  .then(async (r) => {
    console.log(JSON.stringify({ httpStatus: r.status, ...(await r.json()) }));
  })
  .catch((e) => { console.error(String(e)); process.exit(1); });
NODE_EOF
)" || die "healthz 探测失败（hermes 容器未运行或网络不通）"
echo "$HEALTH_JSON"
echo "$HEALTH_JSON" | grep -q '"ok":true'        || die "健康预检失败：ok != true"
echo "$HEALTH_JSON" | grep -q '"upstream":"reachable"' || die "健康预检失败：上游记忆存储不可达"
BRIDGE_VERSION="$(echo "$HEALTH_JSON" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')"
[ -n "$BRIDGE_VERSION" ] || BRIDGE_VERSION="$FALLBACK_BRIDGE_VERSION"
log "健康预检通过：桥接器版本 ${BRIDGE_VERSION}"

# ─── 步骤 2：审计基线 ───────────────────────────────
log "步骤 2/5：审计基线（action=${AUDIT_ACTION} 当前计数）"
AUDIT_BEFORE="$(audit_unreachable_count)" || die "审计计数查询失败"
log "审计基线：${AUDIT_BEFORE} 条"

# ─── 步骤 3：双向探针（write → read 回读，生产同构路径） ────
NONCE="v05-$(date +%s)-$((RANDOM * RANDOM))"
log "步骤 3/5：双向探针 key=${PROBE_KEY} nonce=${NONCE}"
PROBE_RESULT="$(exec_node \
    -e "V05_BASE=${HERMES_BASE_URL}" \
    -e "V05_VER=${BRIDGE_VERSION}" \
    -e "V05_KEY=${PROBE_KEY}" \
    -e "V05_NONCE=${NONCE}" \
    -e "V05_BUDGET=${LATENCY_BUDGET_MS}" <<'NODE_EOF'
const base = process.env.V05_BASE, ver = process.env.V05_VER;
const key = process.env.V05_KEY, nonce = process.env.V05_NONCE;
const budget = Number(process.env.V05_BUDGET);
const url = (p) => `${base}/v${ver}${p}`;
const headers = { 'Content-Type': 'application/json', 'X-Hermes-Version': ver };
const out = { nonce, key, bridgeVersion: ver };
const step = async (name, fn) => {
  const t0 = Date.now();
  const r = await fn();
  const latencyMs = Date.now() - t0;
  const body = await r.json();
  out[name] = { httpStatus: r.status, latencyMs, body };
  return { r, body, latencyMs };
};
(async () => {
  // 写：{level, key, value} → {success}；level=short 对齐 adapter 缺省语义链
  const w = await step('write', () =>
    fetch(url('/memory/write'), {
      method: 'POST', headers,
      body: JSON.stringify({ level: 'short', key, value: { probe: 'v05-terminal-proof', nonce } }),
      signal: AbortSignal.timeout(35000),
    }));
  if (w.r.status !== 200 || w.body.success !== true) { console.log(JSON.stringify(out)); process.exit(2); }
  if (w.latencyMs > budget) { console.log(JSON.stringify(out)); process.exit(3); }
  // 读：{level, key} → {key, value, level}；value 必须回读出同一 nonce
  const rd = await step('read', () =>
    fetch(url('/memory/read'), {
      method: 'POST', headers,
      body: JSON.stringify({ level: 'short', key }),
      signal: AbortSignal.timeout(35000),
    }));
  if (rd.r.status !== 200 || !rd.body.value || rd.body.value.nonce !== nonce) {
    console.log(JSON.stringify(out)); process.exit(4);
  }
  if (rd.latencyMs > budget) { console.log(JSON.stringify(out)); process.exit(5); }
  console.log(JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error(String(e)); process.exit(1); });
NODE_EOF
)" && PROBE_RC=0 || PROBE_RC=$?
echo "$PROBE_RESULT"
case "$PROBE_RC" in
  0) log "双向探针通过（write success → read 回读 nonce 一致，延迟均在 ${LATENCY_BUDGET_MS}ms 预算内）" ;;
  2) die "探针失败：write 未返回 success=true（HTTP 层或桥接器拒写）" ;;
  3) die "探针失败：write 延迟超预算 ${LATENCY_BUDGET_MS}ms（canary P95 阈值）" ;;
  4) die "探针失败：read 未回读出同一 nonce（写入未持久化或读路径断链）" ;;
  5) die "探针失败：read 延迟超预算 ${LATENCY_BUDGET_MS}ms" ;;
  *) die "探针执行异常（exit=${PROBE_RC}），详见上方错误输出" ;;
esac

# ─── 步骤 4：审计负证据（探针窗口内零降级） ──────────────
log "步骤 4/5：审计复核（探针窗口内降级审计增量必须为 0）"
AUDIT_AFTER="$(audit_unreachable_count)" || die "审计计数查询失败"
AUDIT_DELTA=$((AUDIT_AFTER - AUDIT_BEFORE))
log "审计复核：${AUDIT_BEFORE} → ${AUDIT_AFTER}（delta=${AUDIT_DELTA}）"
[ "$AUDIT_DELTA" -eq 0 ] || die "探针窗口内出现 ${AUDIT_DELTA} 条 ${AUDIT_ACTION} 审计——remote 层发生降级，断链未根治，V-05 不通过"

# ─── 步骤 5：日志正证据 + digest 锚定 ────────────────
log "步骤 5/5：捕获日志留痕与镜像 digest"
FIRST_OBS="$(docker logs "$HERMES_CT" 2>&1 | grep -m1 'status=success' || true)"
THIS_RUN_LINES="$(docker logs --since "${START_EPOCH}" "$HERMES_CT" 2>&1 | grep 'status=success' || true)"
DIGEST="$(docker image inspect "$HERMES_IMAGE" --format '{{join .RepoDigests ","}}' 2>/dev/null || echo 'unavailable')"
log "首次 status=success 观测：${FIRST_OBS:-（容器日志中暂无——本次探针即首次，见本次行）}"
log "上游镜像 digest：${DIGEST}"

# ─── 证据落盘 ───────────────────────────────────────
WRITE_LATENCY="$(echo "$PROBE_RESULT" | sed -n 's/.*"write":{"httpStatus":[0-9]*,"latencyMs":\([0-9]*\).*/\1/p')"
READ_LATENCY="$(echo "$PROBE_RESULT" | sed -n 's/.*"read":{"httpStatus":[0-9]*,"latencyMs":\([0-9]*\).*/\1/p')"

{
  "{"
  "  \"v\": \"V-05 terminal proof\", \"capturedAt\": \"$(date -Is)\", \"host\": \"${HOSTNAME_NOW}\","
  "  \"verdict\": \"PASS\","
  "  \"bridgeVersion\": \"${BRIDGE_VERSION}\", \"hermesImage\": \"${HERMES_IMAGE}\", \"imageDigest\": \"${DIGEST}\","
  "  \"probe\": ${PROBE_RESULT},"
  "  \"audit\": { \"action\": \"${AUDIT_ACTION}\", \"before\": ${AUDIT_BEFORE}, \"after\": ${AUDIT_AFTER}, \"delta\": ${AUDIT_DELTA} },"
  "  \"firstStatusSuccessLine\": \"${FIRST_OBS}\","
  "  \"thisRunLines\": ["
  printf '%s\n' "$THIS_RUN_LINES" | grep 'status=success' | sed 's/\\/\\\\/g;s/"/\\"/g;s/^/    "/;s/$/",/' | sed '$s/,$//' || true
  "  ]"
  "}"
} > "$JSON_FILE"

{
  "### V-05 断链根治终态证明（自动留痕）"
  ""
  "- **执行时间/主机**：$(date '+%Y-%m-%d %H:%M:%S %Z') @ ${HOSTNAME_NOW}（脚本 scripts/v05-remote-success-proof.sh）"
  "- **首次 status=success 观测**：\`${FIRST_OBS:-本次探针行（见下）}\`"
  "- **本次探针**：write success（${WRITE_LATENCY:-?}ms）→ read 回读 nonce 一致（${READ_LATENCY:-?}ms），key=\`${PROBE_KEY}\`"
  "- **审计负证据**：\`${AUDIT_ACTION}\` delta = ${AUDIT_DELTA}（探针窗口内零降级）"
  "- **桥接器/血统**：v${BRIDGE_VERSION}；\`${HERMES_IMAGE}\` digest \`${DIGEST}\`"
  "- **证据文件**：\`${JSON_FILE}\`"
  "- **chat 级人工观测补充**：（操作者完成登录 → chat 写/读记忆后，运行 \`--observe 120\` 留痕并粘贴于此）"
} > "$MD_FILE"

chmod 600 "$JSON_FILE" "$MD_FILE" 2>/dev/null || true

echo "============================================="
log "V-05 断链根治终态证明 PASS ✅"
log "证据 JSON：${JSON_FILE}"
log "回填片段：${MD_FILE}（粘贴至 docs/m11-phase3-staging-canary-report.md §5.3）"
echo "---------------------------------------------"
echo "后续两步："
echo "  1) 登录 chat 写/读记忆 → sudo $0 --observe 120 捕获 chat 级留痕"
echo "  2) 回填报告 §5.3 + 勾选计划文档总验收清单「断链根治终态证明」末项"
echo "============================================="
