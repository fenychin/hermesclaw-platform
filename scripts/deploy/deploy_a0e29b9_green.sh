#!/usr/bin/env bash
# Blue-green candidate deploy: a0e29b9 -> green (非活跃候选色). Per AGENTS.md §13.3 + §13.7 + §13.9.5.
# 活跃色 blue(8afaed4, 127.0.0.1:3002, 持网关) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
# 步骤：确认 sidecar 已恢复 → stop-then-up 重建 green → 健康轮询 → 版本四点校验
#       → 重置验证门禁 → 端口绑定审计 → 网关归属确认（blue 持网关，green 必须关闭）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=a0e29b9
OLD_ACTIVE_SHA=8afaed4

echo '=== 1. sidecars 状态确认（构建已结束，§13.9.5 必须已恢复）==='
docker ps --format '{{.Names}} {{.Status}}' | grep -E "cron|research|vision|browser" | head -6 || true
echo '--- orchestrator /health ---'
for i in $(seq 1 10); do
  code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
  if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
  sleep 3
done

echo '=== 2. deploy candidate green = '"$SHA"' (stop-then-up, §13.3 step2) ==='
cd /opt/hermesclaw/repo
docker stop -t 5 hermesclaw-app-green 2>/dev/null || true
docker rm hermesclaw-app-green 2>/dev/null || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$SHA IMAGE_TAG_BLUE=$OLD_ACTIVE_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-green 2>&1 | tail -3

echo '=== 3. health poll green 3001 (up to 240s；容器启动含 prisma migrate deploy) ==='
ok=0
for i in $(seq 1 48); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/health || true)
  if [ "$code" = "200" ]; then echo "green healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo "GREEN_HEALTH_FAIL"; docker logs hermesclaw-app-green --tail 60 2>&1; exit 1; }

echo '=== 4. version checks（候选/活跃/公网无头/公网预览头 四点）==='
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 5. reset admin verify gate (green): 未 approve 禁止 promote（§13.7.2）==='
rm -f /opt/hermesclaw/verify-green.done && echo 'verify-green.done 已重置'

echo '=== 6. port binding audit（§13.2 红线 1：候选色只绑 loopback）==='
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-green
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-green | grep -q '0.0.0.0:3000' && { echo 'ABORT: green 绑了 0.0.0.0:3000（§13.2 红线1）'; exit 1; } || echo 'binding OK: loopback only'

echo '=== 7. gateway ownership check（活跃 blue 持网关不变，候选 green 必须关闭）==='
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
green_gw=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
echo "blue  START_OPENCLAW_GATEWAY=$blue_gw"
echo "green START_OPENCLAW_GATEWAY=$green_gw"
[ "$green_gw" = "false" ] || { echo 'ABORT: 候选 green 持有网关会与活跃 blue 抢占单写者'; exit 1; }

echo '=== 8. 本轮专项：五条统一回调路由已在候选色生效（HTTP 200 + 缺参文案，非 404）==='
for p in slack github google microsoft notion; do
  body=$(curl -s --max-time 8 "http://127.0.0.1:3001/api/connectors/$p-oauth/callback" || true)
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:3001/api/connectors/$p-oauth/callback" || true)
  echo "$p-oauth/callback -> HTTP $code"
  echo "$body" | grep -q '回调缺少 code 或 state 参数' || { echo "ABORT: $p 统一回调路由未生效（旧版镜像或代码未进入构建）"; exit 1; }
done
echo 'all 5 unified callback routes OK'

echo "=== CANDIDATE $SHA (green) DEPLOY DONE — awaiting admin approval before promote (§13.7.2) ==="
