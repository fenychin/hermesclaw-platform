#!/bin/sh
# WhatsApp 配对自动重试循环（服务器容器内执行）
i=0
while [ "$i" -lt 20 ]; do
  i=$((i+1))
  echo "=== attempt $i $(date +%H:%M:%S) ===" >> /tmp/wa-login.log
  openclaw channels login --channel whatsapp --account default >> /tmp/wa-login.log 2>&1
  if openclaw channels status 2>/dev/null | grep -q "linked"; then
    echo "LINKED_SUCCESS" >> /tmp/wa-login.log
    touch /tmp/wa-linked.flag
    break
  fi
  sleep 3
done
