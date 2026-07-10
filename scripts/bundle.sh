#!/usr/bin/env bash
# 把指定目录下的 .ts 文件全部合并到单个 markdown
# 用法: bundle.sh <output.md> <src-dir> [exclude-pattern]

set -eu

OUT="$1"
SRC="$2"
PREFIX="$3"
EXCLUDE="${4:-}"

# Detect language by extension
detect_lang() {
  case "$1" in
    *.ts)  echo "typescript" ;;
    *.tsx) echo "tsx" ;;
    *.js)  echo "javascript" ;;
    *.jsx) echo "jsx" ;;
    *.json) echo "json" ;;
    *.yaml|*.yml) echo "yaml" ;;
    *.md)  echo "markdown" ;;
    *.sql) echo "sql" ;;
    *.prisma) echo "prisma" ;;
    *.sh)  echo "bash" ;;
    *.css) echo "css" ;;
    *.html) echo "html" ;;
    *.toml) echo "toml" ;;
    *) echo "" ;;
  esac
}

# 头部（仅当文件不存在时写入）
if [[ ! -f "$OUT" ]]; then
  {
    echo "# $(basename "$OUT" .md) — merged from $PREFIX"
    echo ""
    echo "> Generated at $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
    echo ""
    echo "**Source dir**: \`$SRC\`"
    echo ""
    echo "---"
    echo ""
  } > "$OUT"
else
  # 文件已存在，追加内容
  : > /dev/null
fi

# 文件头
COUNT=0

# 文件列表可来自 find，或来自 stdin
if [[ "${FROM_STDIN:-0}" == "1" ]]; then
  while IFS= read -r f; do
    # 跳过 excluded
    if [[ -n "$EXCLUDE" ]] && [[ "$f" == *"$EXCLUDE"* ]]; then
      continue
    fi

    # 去掉 prefix
    REL="${f#$PREFIX}"
    REL="${REL#/}"  # 删除开头的 /

    LANG=$(detect_lang "$f")

    {
      echo ""
      echo "## $REL"
      echo ""
      if [[ -n "$LANG" ]]; then
        echo "\`\`\`$LANG"
      else
        echo '```'
      fi
      cat "$f"
      echo ""
      echo '```'
      echo ""
    } >> "$OUT"

    COUNT=$((COUNT + 1))
  done
else
  while IFS= read -r f; do
    COUNT=$((COUNT + 1))

    # 跳过 excluded
    if [[ -n "$EXCLUDE" ]] && [[ "$f" == *"$EXCLUDE"* ]]; then
      continue
    fi

    # 去掉 prefix
    REL="${f#$PREFIX}"
    REL="${REL#/}"  # 删除开头的 /

    LANG=$(detect_lang "$f")

    {
      echo ""
      echo "## $REL"
      echo ""
      if [[ -n "$LANG" ]]; then
        echo "\`\`\`$LANG"
      else
        echo '```'
      fi
      cat "$f"
      echo ""
      echo '```'
      echo ""
    } >> "$OUT"
  done < <(find "$SRC" -type f \( -name "*.ts" -o -name "*.tsx" -o -name "*.yaml" -o -name "*.yml" -o -name "*.json" -o -name "*.md" -o -name "*.sql" -o -name "*.sh" -o -name "*.html" -o -name "*.css" -o -name "*.toml" -o -name "*.prisma" \) ! -path "*__tests__*" ! -path "*node_modules*" | LC_ALL=C sort)
fi

echo "Merged $COUNT files into $OUT"
wc -l "$OUT"
