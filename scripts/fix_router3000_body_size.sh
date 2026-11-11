#!/usr/bin/env bash
# fix_router3000_body_size.sh — 修复技能 zip 上传 413（2026-11-05 已在生产执行，本脚本为存档+幂等复用）
#
# 现象：/brain/skills 【创建技能】上传 ~2MB zip → 前端报「服务端返回非 JSON 响应 (HTTP 413, content-type=text/html)」
# 根因：公网链路 129网关 → 源站:3000（router-3000.conf）→ 蓝绿容器。
#       default.conf(443块) 设了 client_max_body_size 50M，但公网流量走 router-3000.conf 的
#       server 块 —— 未设该指令，吃 nginx 默认 1m；2MB body 在 nginx 层被 413 HTML 拒绝
#       （error.log: "client intended to send too large body: 2017915 bytes"，upstream=[-]，未到应用）。
#       应用路由 /api/skills/install（/api/brain/skills/install re-export）自身上限 50MB（MAX_ZIP_BYTES）。
# 修复：router-3000 server 块增加 client_max_body_size 60m（50MB 上限 + multipart 余量，
#       超限时由应用层返回干净 JSON 400 而非 nginx HTML 413）。
# 验证：备份 → sed 注入 → nginx -t（失败自动回滚）→ 优雅 reload →
#       loopback:3000 2MB → 401 JSON；公网 2MB/4MB → 401 JSON（穿透到应用，不再是 413）。
# 回滚：cp /etc/nginx/conf.d/router-3000.conf.bak.20261105203745 /etc/nginx/conf.d/router-3000.conf && nginx -t && nginx -s reload
set -euo pipefail
KEY="$HOME/.ssh/aliyun_rsa"
HOST="root@139.224.245.136"

REMOTE=$(cat <<'REMOTE_EOF'
set -euo pipefail
CONF=/etc/nginx/conf.d/router-3000.conf
if grep -q 'client_max_body_size' "$CONF"; then
  echo "SKIP: $CONF 已设置 client_max_body_size（幂等）"
  grep -n 'client_max_body_size' "$CONF"
  exit 0
fi
TS=$(date +%Y%m%d%H%M%S)
cp "$CONF" "$CONF.bak.$TS" && echo "backup: $CONF.bak.$TS"
sed -i 's|    underscores_in_headers on;|    underscores_in_headers on;\n    # fix: 本块未设 client_max_body_size（默认 1m）导致 2MB 技能 zip 上传被 413 HTML 拒绝（app 路由上限 50MB，此处 60m 留 multipart 余量）\n    client_max_body_size 60m;|' "$CONF"
if nginx -t 2>&1; then
  nginx -s reload && echo 'RELOADED (graceful)'
else
  echo 'NGINX_T_FAIL -> rollback'
  cp "$CONF.bak.$TS" "$CONF"
  exit 1
fi
sleep 2
dd if=/dev/zero of=/tmp/body2mb.bin bs=1M count=2 2>/dev/null
code=$(curl -s -o /tmp/r.txt -w '%{http_code} %{content_type}' --max-time 20 \
  -X POST -H 'Content-Type: multipart/form-data; boundary=----zx' --data-binary @/tmp/body2mb.bin \
  http://127.0.0.1:3000/api/brain/skills/install || true)
head -c 120 /tmp/r.txt; echo
rm -f /tmp/body2mb.bin /tmp/r.txt
case "$code" in 413*) echo "VERIFY_FAIL: $code"; exit 1 ;; *) echo "VERIFY_OK: $code" ;; esac
REMOTE_EOF
)

printf '%s\n' "$REMOTE" | tr -d '\r' | ssh -i "$KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=15 "$HOST" 'bash -s'
