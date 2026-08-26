#!/usr/bin/env bash
# 验证生产容器内品牌修正（自动回复/报警文本来源）
set -euo pipefail
echo "=== 检查编译产物中品牌字符串（应全为 ORRIX，无 HermesClaw 报警残留） ==="
CHUNK_DIR=/app/apps/web/.next/server/chunks
echo "--- 含 ORRIX 报警 的文件数:"
grep -rl "ORRIX 报警" "$CHUNK_DIR" 2>/dev/null | wc -l
echo "--- 含 HermesClaw 报警 的文件数(应为 0):"
grep -rl "HermesClaw 报警" "$CHUNK_DIR" 2>/dev/null | wc -l
echo "--- 含 ORRIX 自动化任务 的文件数:"
grep -rl "ORRIX 自动化任务" "$CHUNK_DIR" 2>/dev/null | wc -l
echo "--- 含 HermesClaw 自动化任务 的文件数(应为 0):"
grep -rl "HermesClaw 自动化任务" "$CHUNK_DIR" 2>/dev/null | wc -l
echo "=== 公网 /api/version ==="
curl -s http://127.0.0.1:3000/api/version
echo ""
echo "=== DONE ==="