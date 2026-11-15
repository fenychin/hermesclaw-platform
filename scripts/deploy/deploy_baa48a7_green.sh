#!/usr/bin/env bash
# Candidate deploy: green = baa48a7（active blue = e95df25 全程不动，含网关）
# 2026-11-13 WhatsApp 通知投递闭环修复 + 聊天单视图交互简化轮（green 变体）。
# promote 需管理员逐 SHA 批准（§13.7.2）。
set -euo pipefail

SHA=baa48a7
OLD_SHA=e95df25
OLD_TAG=e95df25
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
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "false" ] || abort "green START_OPENCLAW_GATEWAY=$green_gw（应为 false）"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
df_avail=$(df -Pk / | awk 'NR==2{print $4}')
[ "$df_avail" -ge $((10*1024*1024)) ] || abort "磁盘 <10G（§13.5）"
echo "active=blue($OLD_SHA) candidate=green($SHA) gateway(green)=false"

say '1. 重建候选 green（stop-then-up）'
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$OLD_TAG" IMAGE_TAG_GREEN="$SHA" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -2

say '2. green health 轮询（3001，最多 300s）'
ok=0
for i in $(seq 1 60); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo GREEN_HEALTH_FAIL; docker logs hermesclaw-app-green --tail 120 2>&1 || true; exit 1; }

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

say '4. 新代码证据（本轮 WhatsApp 投递闭环修复标记，字符串字面量抗压缩）'
for marker in '仅恢复已禁用账户' 'WhatsApp 投递目标必须是手机号'; do
  hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '$marker' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
  if [ -n "$hit" ]; then echo "  OK $marker -> $hit"; else echo "  MISS $marker"; fi
done
hit=$(docker exec hermesclaw-app-green sh -c "grep -rl '仅恢复已禁用账户' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
[ -n "$hit" ] || abort "候选镜像未包含本轮 WhatsApp 投递修复（'仅恢复已禁用账户' 标记缺失）"
tr=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 8 http://127.0.0.1:3001/api/im/channels/whatsapp/test || true)
echo "POST /api/im/channels/whatsapp/test -> $tr (期望 401/403)"
case "$tr" in 200|307|308|401|403) ;; *) abort "WhatsApp test 路由异常（$tr）" ;; esac
ocv=$(docker exec hermesclaw-app-green sh -c 'openclaw --version 2>/dev/null | head -1' || true)
echo "container openclaw: $ocv"
case "$ocv" in *2026.11.2*) ;; *) abort "候选容器 openclaw 非 2026.11.2（$ocv）" ;; esac

say '5. 网关归属（候选 green 必须 0 进程；活跃 blue ≥1）'
green_procs=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
blue_procs=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "openclaw procs: green=$green_procs blue=$blue_procs"
[ "$green_procs" = "0" ] || abort "候选 green 启动了网关（双写风险）"
[ "$blue_procs" -ge 1 ] || abort "活跃 blue 网关未运行（拓扑异常）"

say '6. 退役镜像清理（a2ecb99 已两代退役；保留 blue 在用 e95df25 + 候选 baa48a7）'
for tag in a2ecb99; do
  for ref in "ghcr.io/fenychin/hermesclaw-app:$tag" "hermesclaw-app:$tag"; do
    if ! docker ps -a --format '{{.Image}}' | grep -q "$ref"; then
      docker rmi "$ref" >/dev/null 2>&1 && echo "  rmi $ref OK" || true
    else
      echo "  skip $ref（仍被容器引用）"
    fi
  done
done
df -h / | tail -1

echo "=== CANDIDATE $SHA (green) READY（未切流；promote 需管理员逐 SHA 批准）==="
