#!/usr/bin/env bash
#
# HermesClaw 数据库每日备份脚本
# 功能：
#   1. pg_dump 全量备份 + gzip 压缩
#   2. 上传至阿里云 OSS（通过 ossutil）
#   3. 本地保留最近 N 天 + 清理旧文件
#   4. 验证：列出备份文件信息 + 恢复测试（可选项）
#
# 使用前提：
#   - 安装 ossutil: curl -o /usr/local/bin/ossutil https://gosspublic.alicdn.com/ossutil/1.7.19/ossutil64
#   - 配置 ossutil: ossutil config
#   - 每月全量备份保留 3 个月，每日备份保留 7 天
#
# 用法:
#   # 手动触发
#   sudo ./scripts/db-backup.sh
#
#   # crontab (每日 03:00)
#   0 3 * * * /opt/hermesclaw/repo/scripts/db-backup.sh >> /var/log/hermesclaw/backup.log 2>&1
#
set -euo pipefail

# ─── 配置 ─────────────────────────────────────────
BACKUP_DIR="/var/backups/hermesclaw/daily"
RETENTION_DAYS=7
MONTHLY_DIR="/var/backups/hermesclaw/monthly"
OSS_BUCKET="hermesclaw-backups"
OSS_ENDPOINT="oss-cn-hangzhou.aliyuncs.com"  # 根据实际 region 修改

# PostgreSQL 连接信息（从环境变量读取，不硬编码）
PG_HOST="${PG_HOST:-localhost}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_USER:-postgres}"
PG_DB="${PG_DB:-hermesclaw}"
PG_PASSWORD="${PG_PASSWORD:-}"

# ─── 颜色 ─────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }
warn() { echo -e "${YELLOW}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }
err()  { echo -e "${RED}[$(date '+%Y-%m-%d %H:%M:%S')]${NC} $1"; }

# ─── 前置检查 ─────────────────────────────────────
check_prereqs() {
  # 检查 ossutil
  if ! command -v ossutil &>/dev/null; then
    warn "ossutil 未安装，备份将仅保存到本地"
    OSS_AVAILABLE=false
  else
    OSS_AVAILABLE=true
  fi

  # 检查 pg_dump
  if ! command -v pg_dump &>/dev/null; then
    err "pg_dump 未安装，请安装 postgresql-client"
    exit 1
  fi

  # 检查备份目录
  mkdir -p "$BACKUP_DIR" "$MONTHLY_DIR"
}

# ─── 步骤 1: 数据库备份 ───────────────────────────
do_backup() {
  local timestamp
  timestamp=$(date '+%Y%m%d-%H%M%S')
  local backup_file="${BACKUP_DIR}/hermesclaw-${timestamp}.sql.gz"
  local backup_meta="${backup_file}.meta"

  log "开始备份数据库: ${PG_DB}@${PG_HOST}:${PG_PORT}"

  # 使用 PGPASSWORD 环境变量（安全警告：确保该脚本所属用户仅 root 可读）
  if [ -n "$PG_PASSWORD" ]; then
    export PGPASSWORD="$PG_PASSWORD"
  fi

  # pg_dump 到 gzip
  pg_dump \
    -h "$PG_HOST" \
    -p "$PG_PORT" \
    -U "$PG_USER" \
    -d "$PG_DB" \
    --format=custom \
    --verbose \
    --no-owner \
    --no-privileges \
    2>>"${backup_file}.log" \
    | gzip > "$backup_file"

  local exit_code=$?
  unset PGPASSWORD

  if [ $exit_code -ne 0 ]; then
    err "pg_dump 失败 (exit code: $exit_code)"
    rm -f "$backup_file" "${backup_file}.log"
    return 1
  fi

  # 写入元数据
  {
    echo "backup_file: $(basename "$backup_file")"
    echo "timestamp: $timestamp"
    echo "database: ${PG_DB}@${PG_HOST}:${PG_PORT}"
    echo "pg_dump_version: $(pg_dump --version 2>/dev/null || echo 'unknown')"
    echo "file_size: $(stat -c%s "$backup_file" 2>/dev/null || stat -f%z "$backup_file" 2>/dev/null)"
    echo "checksum: $(sha256sum "$backup_file" | cut -d' ' -f1)"
  } > "$backup_meta"

  local size
  size=$(du -h "$backup_file" | cut -f1)
  log "备份完成: ${backup_file} (${size})"
  log "校验和: $(cat "$backup_meta" | grep checksum | cut -d' ' -f2)"

  # 如果是每月第一天，复制到月度归档
  if [ "$(date '+%d')" = "01" ]; then
    cp "$backup_file" "${MONTHLY_DIR}/hermesclaw-$(date '+%Y%m').sql.gz"
    cp "$backup_meta" "${MONTHLY_DIR}/hermesclaw-$(date '+%Y%m').sql.gz.meta"
    log "月度归档已保存 (每月第一天)"
  fi

  echo "$backup_file"
}

# ─── 步骤 2: 上传至 OSS ───────────────────────────
upload_to_oss() {
  local backup_file="$1"
  if [ "$OSS_AVAILABLE" != "true" ]; then
    warn "ossutil 不可用，跳过 OSS 上传"
    return 0
  fi

  local remote_path="daily/$(basename "$backup_file")"

  log "上传至 OSS: oss://${OSS_BUCKET}/${remote_path}"
  if ossutil cp "$backup_file" "oss://${OSS_BUCKET}/${remote_path}" \
    --endpoint "$OSS_ENDPOINT" \
    --output-dir /tmp/ossutil_output 2>&1; then
    log "OSS 上传成功"
    # 同时上传元数据
    ossutil cp "${backup_file}.meta" "oss://${OSS_BUCKET}/daily/$(basename "${backup_file}.meta")" \
      --endpoint "$OSS_ENDPOINT" \
      --output-dir /tmp/ossutil_output 2>&1
  else
    warn "OSS 上传失败，备份仍保留在本地"
  fi
}

# ─── 步骤 3: 清理旧备份 ───────────────────────────
cleanup_old() {
  log "清理 ${RETENTION_DAYS} 天前的本地备份..."
  find "$BACKUP_DIR" -name "hermesclaw-*.sql.gz" -mtime +${RETENTION_DAYS} -delete
  find "$BACKUP_DIR" -name "hermesclaw-*.sql.gz.log" -mtime +${RETENTION_DAYS} -delete
  find "$BACKUP_DIR" -name "hermesclaw-*.sql.gz.meta" -mtime +${RETENTION_DAYS} -delete

  # OSS 保留策略（通过 ossutil lifecycle 配置，此处只提醒）
  if [ "$OSS_AVAILABLE" = "true" ]; then
    log "OSS 生命周期清理请通过阿里云控制台配置："
    log "  Bucket ${OSS_BUCKET} → 基础设置 → 生命周期规则"
    log "  建议: daily/ 前缀保留 30 天，monthly/ 保留 12 个月"
  fi
}

# ─── 步骤 4: 恢复验证（可选）──────────────────────
verify_restore() {
  local backup_file="$1"
  local verify_db="hermesclaw_backup_verify"
  local verify_log="${backup_file}.verify.log"

  log "执行恢复验证（恢复到临时数据库 ${verify_db}）..."

  # 创建临时数据库
  if [ -n "$PG_PASSWORD" ]; then
    export PGPASSWORD="$PG_PASSWORD"
  fi

  # 先检查是否已存在验证库
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -tc "SELECT 1 FROM pg_database WHERE datname='${verify_db}'" | grep -q 1 \
    && psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
      -c "DROP DATABASE IF EXISTS ${verify_db}" > /dev/null 2>&1

  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "CREATE DATABASE ${verify_db}" > /dev/null 2>&1

  # 从备份恢复
  gunzip -c "$backup_file" | pg_restore \
    -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" \
    -d "$verify_db" \
    --no-owner \
    --no-privileges \
    --verbose \
    2>"$verify_log"

  local restore_exit=$?
  if [ $restore_exit -ne 0 ]; then
    err "恢复验证失败 (exit code: $restore_exit)，详见 ${verify_log}"
    psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
      -c "DROP DATABASE IF EXISTS ${verify_db}" > /dev/null 2>&1
    unset PGPASSWORD
    return 1
  fi

  # 验证表数量
  local table_count
  table_count=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$verify_db" \
    -tc "SELECT count(*) FROM pg_tables WHERE schemaname='public'" | tr -d ' ')
  log "恢复验证通过: ${verify_db} 有 ${table_count} 张业务表"

  # 清理验证库
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS ${verify_db}" > /dev/null 2>&1
  unset PGPASSWORD
  log "验证数据库已清理"
  return 0
}

# ─── 步骤 3.5: Hermes 记忆卷备份（P3-2，M11 Phase 3）──────────────
# 备份 hermes_memory_data named volume（容器内挂载于 /opt/data/memories，
# 即 hermes-agent 文件式记忆 MEMORY.md 所在目录）。
# docker/卷缺失时仅告警跳过；备份本身失败则整体失败（与 verify_restore 一致）。
backup_memory_volume() {
  if ! command -v docker &>/dev/null; then
    warn "docker 未安装，跳过 Hermes 记忆卷备份"
    return 0
  fi

  local volume_name="${HERMES_MEMORY_VOLUME:-}"
  if [ -z "$volume_name" ]; then
    volume_name=$(docker volume ls --format '{{.Name}}' | grep 'hermes_memory_data$' | head -n1 || true)
  fi
  if [ -z "$volume_name" ]; then
    warn "未找到 hermes_memory_data 卷（可设 HERMES_MEMORY_VOLUME 显式指定），跳过记忆卷备份"
    return 0
  fi

  local timestamp
  timestamp=$(date '+%Y%m%d-%H%M%S')
  local mem_backup_file="${BACKUP_DIR}/hermes-memory-${timestamp}.tar.gz"
  local mem_backup_meta="${mem_backup_file}.meta"

  log "开始备份 Hermes 记忆卷: ${volume_name}"
  if ! docker run --rm \
      -v "${volume_name}:/data:ro" \
      -v "${BACKUP_DIR}:/backup" \
      alpine tar czf "/backup/$(basename "$mem_backup_file")" -C /data .; then
    err "Hermes 记忆卷备份失败 (${volume_name})"
    return 1
  fi

  {
    echo "backup_file: $(basename "$mem_backup_file")"
    echo "timestamp: $timestamp"
    echo "volume: ${volume_name}"
    echo "file_size: $(stat -c%s "$mem_backup_file" 2>/dev/null || echo 'unknown')"
    echo "checksum: $(sha256sum "$mem_backup_file" | cut -d' ' -f1)"
  } > "$mem_backup_meta"

  local size
  size=$(du -h "$mem_backup_file" | cut -f1)
  log "记忆卷备份完成: ${mem_backup_file} (${size})"

  # 月初归档（对齐数据库月归档策略）
  if [ "$(date '+%d')" = "01" ]; then
    cp "$mem_backup_file" "${MONTHLY_DIR}/hermes-memory-$(date '+%Y%m').tar.gz"
    cp "$mem_backup_meta" "${MONTHLY_DIR}/hermes-memory-$(date '+%Y%m').tar.gz.meta"
    log "记忆卷月度归档已保存"
  fi

  upload_to_oss "$mem_backup_file"
}

# ─── 主流程 ───────────────────────────────────────
main() {
  echo "============================================="
  echo "  HermesClaw 数据库备份 $(date '+%Y-%m-%d %H:%M:%S')"
  echo "============================================="

  check_prereqs

  local backup_file
  backup_file=$(do_backup)
  if [ $? -ne 0 ]; then
    err "备份失败，终止"
    exit 1
  fi

  upload_to_oss "$backup_file"
  cleanup_old

  # P3-2：Hermes 记忆卷备份（hermes_memory_data → tar.gz + meta → OSS）
  backup_memory_volume

  # 恢复验证：每周日执行一次
  if [ "$(date '+%u')" = "7" ]; then
    log "周日验证模式：执行恢复验证..."
    verify_restore "$backup_file"
  fi

  log "全部完成"
  echo "============================================="
}

main "$@"
