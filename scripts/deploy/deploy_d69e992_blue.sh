#!/usr/bin/env bash
# Candidate deploy: blue = d69e992（active green = a2ecb99 全程不动，含网关）
# 2026-11-13 编队技能绑定闭环 + chat 数据一致性修复轮（blue 变体）。
# promote 需管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail

SHA=d69e992
OLD_SHA=a2ecb99
OLD_TAG=a2ecb99
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检（active=green / blue gateway=false / 双色 SHA / 镜像 / 磁盘）'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in
  *'"active": "green"'*|*'"active":"green"'*) ;;
  *) abort "本脚本假设 active=green；读到 active-color=$active" ;;
esac
green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$green_sha" = "$OLD_SHA" ] || abort "活跃 green SHA=$green_sha（期望 $OLD_SHA）"
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "false" ] || abort "blue START_OPENCLAW_GATEWAY=$blue_gw（应为 false）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=green($OLD_SHA) candidate=blue($SHA) gateway(blue)=false"

say '1. 重建候选 blue（stop-then-up）'
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_TAG" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2

say '2. blue health 轮询（3002，最多 300s）'
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo BLUE_HEALTH_FAIL; docker logs hermesclaw-app-blue --tail 120 2>&1 || true; exit 1; }

say '3. 版本校验 + 公网可用性（活跃 green 不受影响）'
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "blue : $blue_ver"
echo "green: $green_ver"
echo "public health: $pub"
echo "$blue_ver" | grep -q "\"sha\":\"$SHA" || abort "blue /api/version 不是 $SHA"
echo "$green_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "green /api/version 不是 $OLD_SHA（活跃色被改动）"
[ "$pub" = "200" ] || abort "公网 /api/health=$pub（活跃 green 受影响）"

say '4. 新代码证据（本轮编队技能绑定修复标记，fleet-service 编译产物）'
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl '存量回填跳过' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
if [ -n "$hit" ]; then echo "  OK 编队回填审批链保护标记 -> $hit"; else echo "  MISS 编队回填标记"; fi
[ -n "$hit" ] || abort "候选镜像未包含本轮编队技能绑定修复（'存量回填跳过' 标记缺失）"
hit2=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'pageSize=100 对齐智慧大脑' /app/apps/web/.next 2>/dev/null | head -1" || true)
if [ -n "$hit2" ]; then echo "  OK 详情页全量分页标记 -> $hit2"; else echo "  MISS 详情页分页标记（客户端 bundle，可容忍）"; fi
ocv=$(docker exec hermesclaw-app-blue sh -c 'openclaw --version 2>/dev/null | head -1' || true)
echo "container openclaw: $ocv"
case "$ocv" in *2026.11.2*) ;; *) abort "候选容器 openclaw 非 2026.11.2（$ocv）" ;; esac

say '5. 网关归属（候选 blue 必须 0 进程；活跃 green ≥1）'
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: blue=$blue_procs green=$green_procs"
[ "$blue_procs" = "0" ] || abort "候选 blue 启动了网关（双写风险）"
[ "$green_procs" -ge 1 ] || abort "活跃 green 网关未运行（拓扑异常）"

say '6. 退役镜像清理（7c244bda 已两代退役；保留 green 在用 a2ecb99 + 候选 d69e992）'
for tag in 7c244bda; do
  for ref in "ghcr.io/fenychin/hermesclaw-app:$tag" "hermesclaw-app:$tag"; do
    if ! docker ps -a --format '{{.Image}}' | grep -q "$ref"; then
      docker rmi "$ref" >/dev/null 2>&1 && echo "  rmi $ref OK" || true
    else
      echo "  skip $ref（仍被容器引用）"
    fi
  done
done
df -h / | tail -1

echo "=== CANDIDATE $SHA (blue) READY（未切流；promote 需管理员逐 SHA 批准）==="
