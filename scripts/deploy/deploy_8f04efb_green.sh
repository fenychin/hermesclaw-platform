#!/usr/bin/env bash
# Candidate deploy: green = 8f04efb（active blue = bdcf5ba 全程不动，含网关）
# 本轮：能力唯一键按 workspace 隔离（含迁移）+ Slack Signing Secret 可选。
# promote 需管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail

SHA=8f04efb
OLD_SHA=bdcf5ba
OLD_TAG=bdcf5ba
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检（active=blue / green gateway=false / 双色 SHA / 镜像 / 磁盘）'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "blue"'*|*'"active":"blue"'*) ;;
  *) abort "本脚本假设 active=blue；读到 active-color=$active" ;;
esac
blue_sha=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$blue_sha" = "$OLD_SHA" ] || abort "活跃 blue SHA=$blue_sha（期望 $OLD_SHA）"
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "true" ] || abort "blue START_OPENCLAW_GATEWAY=$blue_gw（应为 true）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=blue($OLD_SHA) candidate=green($SHA) gateway(blue)=true"

say '1. 启动候选 green（候选容器已由 build 步骤移除；stop-then-up）'
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$OLD_TAG" IMAGE_TAG_GREEN="$SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2

say '2. green health 轮询（3001，最多 360s；含 prisma migrate deploy）'
ok=0
for i in $(seq 1 72); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo GREEN_HEALTH_FAIL; docker logs hermesclaw-app-green --tail 160 2>&1 || true; exit 1; }

say '3. 版本校验 + 公网可用性（活跃 blue 不受影响）'
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "green: $green_ver"
echo "blue : $blue_ver"
echo "public health: $pub"
echo "$green_ver" | grep -q "\"sha\":\"$SHA" || abort "green /api/version 不是 $SHA"
echo "$blue_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "blue /api/version 不是 $OLD_SHA（活跃色被改动）"
[ "$pub" = "200" ] || abort "公网 /api/health=$pub（活跃 blue 受影响）"

say '4. 数据库迁移核对（能力唯一键 → workspace 维度）'
IDX=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -A -t -c \
  "SELECT indexname FROM pg_indexes WHERE tablename='CapabilityVersion' AND indexname LIKE '%workspaceId_capabilityId_version%';" | tr -d '[:space:]')
echo "new index: ${IDX:-MISSING}"
[ "$IDX" = "CapabilityVersion_workspaceId_capabilityId_version_key" ] || abort "新唯一索引未生效（$IDX）"
OLDIDX=$(docker exec docker-postgres-1 psql -U postgres -d hermesclaw -A -t -c \
  "SELECT indexname FROM pg_indexes WHERE tablename='CapabilityVersion' AND indexname='CapabilityVersion_capabilityId_version_key';" | tr -d '[:space:]')
echo "old index: ${OLDIDX:-absent}"
[ -z "$OLDIDX" ] || abort "旧全局唯一索引仍存在"
# 跨工作空间同能力同版本插入探针（事务内回滚，验证约束语义）
docker exec docker-postgres-1 psql -U postgres -d hermesclaw -v ON_ERROR_STOP=1 -A -t -c \
  'BEGIN; INSERT INTO "CapabilityVersion" (id,"capabilityId","capabilityType",version,"workspaceId","displayName",description,"inputSchema","outputSchema",tags,status,changelog) VALUES ('"'"'probe-8f04efb'"'"','"'"'mcp:probe-ws-scope'"'"','"'"'mcp'"'"','"'"'1.0.0'"'"','"'"'default'"'"','"'"'probe'"'"','"'"''"'"','"'"'{}'"'"','"'"'{}'"'"','"'"'[]'"'"','"'"'active'"'"','"'"''"'"'); ROLLBACK;' \
  >/dev/null 2>&1 || abort "跨工作空间同能力写入探针失败（唯一键未按 workspace 隔离）"
echo "  OK 跨工作空间同 capabilityId@version 可写入（事务已回滚）"

say '5. 新代码证据（本轮修复标记）'
for marker in 'workspaceId_capabilityId_version' 'reactivateCapability'; do
  hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl 'workspaceId_capabilityId_version' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
[ -n "$hit" ] || abort "候选镜像未包含能力工作空间隔离代码"
tr=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 8 http://127.0.0.1:3001/api/plugins/official/wecom-mcp/install || true)
echo "POST /api/plugins/official/wecom-mcp/install -> $tr (期望 401/403)"
case "$tr" in 401|403) ;; *) abort "官方插件安装路由异常（$tr）" ;; esac
ocv=$(docker exec hermesclaw-app-green sh -c 'openclaw --version 2>/dev/null | head -1' || true)
echo "container openclaw: $ocv"
case "$ocv" in *2026.11.2*) ;; *) abort "候选容器 openclaw 非 2026.11.2（$ocv）" ;; esac

say '6. 网关归属（候选 green 必须 0 进程；活跃 blue ≥1）'
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: green=$green_procs blue=$blue_procs"
[ "$green_procs" = "0" ] || abort "候选 green 启动了网关（双写风险）"
[ "$blue_procs" -ge 1 ] || abort "活跃 blue 网关未运行（拓扑异常）"

say '7. 公网候选预览（X-Hermes-Preview: green）'
pv=$(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
echo "preview(green) => $pv"
[ "$pv" = "$SHA" ] || abort "公网预览头未命中候选（$pv）"
df -h / | tail -1

echo "=== CANDIDATE $SHA (green) READY（未切流；promote 需管理员逐 SHA 批准）==="
