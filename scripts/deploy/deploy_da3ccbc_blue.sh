#!/usr/bin/env bash
# Candidate deploy: blue = da3ccbc（active green = 8f04efb 全程不动，含网关）
# 本轮：Slack 官方应用安装时就地填写 Bot Token。promote 需逐 SHA 批准（§13.7.2）。
set -euo pipefail
SHA=da3ccbc
OLD_SHA=8f04efb
OLD_TAG=8f04efb
REPO=/opt/hermesclaw/repo
ENV_FILE=/opt/hermesclaw/env/production.env
LOG=/opt/hermesclaw/candidate-$SHA.log

trap '' HUP
exec >> "$LOG" 2>&1
echo "===== CANDIDATE DEPLOY START $(date -Is) pid=$$ ====="
say() { printf '\n=== %s ===\n' "$*"; }
abort() { echo "ABORT: $*" >&2; exit 1; }

say '0. 预检'
active=$(cat /opt/hermesclaw/active-color 2>/dev/null || echo '')
case "$active" in *'"active": "green"'*|*'"active":"green"'*) ;; *) abort "active 不是 green：$active" ;; esac
green_sha=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
[ "$green_sha" = "$OLD_SHA" ] || abort "活跃 green SHA=$green_sha（期望 $OLD_SHA）"
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$green_gw" = "true" ] || abort "green gateway flag=$green_gw"
docker image inspect "ghcr.io/fenychin/hermesclaw-app:$SHA" >/dev/null 2>&1 || abort "镜像 $SHA 不存在"
[ $(( $(df -Pk / | awk 'NR==2{print $4}') / 1048576 )) -ge 10 ] || abort "磁盘 <10G"
echo "active=green($OLD_SHA) candidate=blue($SHA)"

say '1. 启动候选 blue'
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
cd "$REPO"
IMAGE_TAG="$SHA" IMAGE_TAG_BLUE="$SHA" IMAGE_TAG_GREEN="$OLD_TAG" \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -2

say '2. blue health（3002，最多 360s）'
ok=0
for i in $(seq 1 72); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo BLUE_HEALTH_FAIL; docker logs hermesclaw-app-blue --tail 160 2>&1 || true; exit 1; }

say '3. 版本 + 公网'
blue_ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version)
green_ver=$(curl -s --max-time 8 http://127.0.0.1:3001/api/version)
pub=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 https://os.acadai.cn/api/health || true)
echo "blue : $blue_ver"; echo "green: $green_ver"; echo "public: $pub"
echo "$blue_ver" | grep -q "\"sha\":\"$SHA" || abort "blue 版本不是 $SHA"
echo "$green_ver" | grep -q "\"sha\":\"$OLD_SHA" || abort "green 版本被改动"
[ "$pub" = "200" ] || abort "公网 health=$pub"

say '4. 新代码证据'
hit=$(docker exec hermesclaw-app-blue sh -c "grep -rl 'Slack 凭据校验失败' /app/apps/web/.next/server 2>/dev/null | head -1" || true)
[ -n "$hit" ] && echo "  OK Slack 安装修复 -> $hit" || abort "候选镜像缺少 Slack 安装修复"
ui=$(docker exec hermesclaw-app-blue sh -c "grep -rl '安装 Slack 官方办公应用' /app/apps/web/.next 2>/dev/null | head -1" || true)
[ -n "$ui" ] && echo "  OK 前端 Bot Token 弹窗 -> $ui" || echo "  WARN 前端弹窗文案未在产物中命中（不影响接口）"
tr=$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 8 http://127.0.0.1:3002/api/plugins/official/slack-mcp/install || true)
echo "POST slack install -> $tr (期望 401/403)"
case "$tr" in 401|403) ;; *) abort "Slack 安装路由异常（$tr）" ;; esac
ocv=$(docker exec hermesclaw-app-blue sh -c 'openclaw --version 2>/dev/null | head -1' || true)
case "$ocv" in *2026.11.2*) ;; *) abort "openclaw 版本异常（$ocv）" ;; esac

say '5. 网关归属'
bp=$(docker exec hermesclaw-app-blue sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
gp=$(docker exec hermesclaw-app-green sh -c 'ps -eo stat,comm | awk "\$1 !~ /^Z/ && \$2 ~ /openclaw/ {n++} END{print n+0}"' 2>/dev/null || echo 0)
echo "procs: blue=$bp green=$gp"
[ "$bp" = "0" ] || abort "候选 blue 启动了网关"
[ "$gp" -ge 1 ] || abort "活跃 green 网关未运行"

say '6. 公网预览'
pv=$(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4 | cut -c1-7)
echo "preview(blue) => $pv"
[ "$pv" = "$SHA" ] || abort "预览头未命中（$pv）"
df -h / | tail -1
echo "=== CANDIDATE $SHA (blue) READY ==="
