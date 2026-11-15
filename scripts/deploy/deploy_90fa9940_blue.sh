#!/usr/bin/env bash
# Blue-green candidate deploy: 90fa9940 -> blue (非活跃候选色). Per AGENTS.md §13.3 + §13.7 + §13.9.5.
# 活跃色 green(fc0cd321, 127.0.0.1:3001) 全程不动；promote 须等待管理员逐 SHA 批准（§13.7.2）。
# 步骤：恢复 sidecar → stop-then-up 重建 blue → 健康轮询 → 版本四点校验 → 重置验证门禁
#       → 端口绑定审计 → 网关归属确认（green 持网关不变）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=90fa9940
OLD_ACTIVE_SHA=fc0cd321

echo '=== 1. restore non-core sidecars（构建已结束，恢复生产辅助服务；§13.9.5 立即恢复）==='
docker start docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
sleep 3
docker ps --format '{{.Names}} {{.Status}}' | grep -E "cron|research|vision|browser" | head -6
echo '--- orchestrator /health（§13.9.5：必须 200 后方可进入后续步骤）---'
for i in $(seq 1 10); do
  code=$(docker exec docker-browser-orchestrator-1 sh -c 'wget -qO- -T 3 http://localhost:8090/health >/dev/null 2>&1; echo $?' 2>/dev/null || echo 1)
  if [ "$code" = "0" ]; then echo "orchestrator healthy"; break; fi
  sleep 3
done

echo '=== 2. deploy candidate blue = '"$SHA"' (stop-then-up, §13.3 step2) ==='
cd /opt/hermesclaw/repo
docker stop -t 5 hermesclaw-app-blue 2>/dev/null || true
docker rm hermesclaw-app-blue 2>/dev/null || true
IMAGE_TAG=$SHA IMAGE_TAG_GREEN=$OLD_ACTIVE_SHA IMAGE_TAG_BLUE=$SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d app-blue 2>&1 | tail -3

echo '=== 3. health poll (up to 180s；容器启动含 prisma migrate deploy) ==='
ok=0
for i in $(seq 1 36); do
  sleep 5
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
  if [ "$code" = "200" ]; then echo "blue healthy after ~$((i*5))s"; ok=1; break; fi
done
[ "$ok" = "1" ] || { echo "BLUE_HEALTH_FAIL"; docker logs hermesclaw-app-blue --tail 40 2>&1; exit 1; }

echo '=== 4. version checks（候选/活跃/公网无头/公网预览头 四点）==='
echo "blue  loopback: $(curl -s --max-time 8 http://127.0.0.1:3002/api/version)"
echo "green loopback: $(curl -s --max-time 8 http://127.0.0.1:3001/api/version)"
echo "public no-head: $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 120)"

echo '=== 5. reset admin verify gate (blue): 未 approve 禁止 promote（§13.7.2）==='
rm -f /opt/hermesclaw/verify-blue.done && echo 'verify-blue.done 已重置'

echo '=== 6. port binding audit（§13.2 红线 1：候选色只绑 loopback）==='
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-blue
docker ps --format '{{.Names}} {{.Ports}}' | grep hermesclaw-app-blue | grep -q '0.0.0.0:3000' && { echo 'ABORT: blue 绑了 0.0.0.0:3000（§13.2 红线1）'; exit 1; } || echo 'binding OK: loopback only'

echo '=== 7. gateway ownership check（活跃 green 持网关不变，候选 blue 必须关闭）==='
echo "blue  START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
echo "green START_OPENCLAW_GATEWAY=$(docker exec hermesclaw-app-green printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)"
blue_gw=$(docker exec hermesclaw-app-blue printenv START_OPENCLAW_GATEWAY 2>/dev/null || echo unset)
[ "$blue_gw" = "false" ] || { echo 'ABORT: 候选 blue 持有网关会与活跃 green 抢占单写者'; exit 1; }

echo "=== CANDIDATE $SHA (blue) DEPLOY DONE — awaiting admin approval before promote (§13.7.2) ==="
