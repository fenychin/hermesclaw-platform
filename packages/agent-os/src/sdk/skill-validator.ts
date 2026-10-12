import { parse as parseYaml } from "yaml"

const NAME_REGEX = /^[a-z0-9-]+$/

export interface SkillMdValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
  suggestions: string[]
}

/**
 * 提取并解析 Markdown frontmatter（--- 围栏内的 YAML）。
 *
 * 历史说明：曾用 gray-matter（内部依赖 js-yaml v3 的 safeLoad API）。
 * pnpm override 将 js-yaml 强升至 >=4.3.1（安全审计批次）后 safeLoad 不存在，
 * gray-matter 全量崩溃，故改为直接使用仓库统一的 `yaml` 包自解析围栏，
 * 行为对齐 gray-matter：无围栏 / 空 data 返回 null，YAML 语法错误抛出。
 */
export function parseFrontmatter(content: string): Record<string, any> | null {
  if (!content || !content.trim()) return null
  const fenced = extractFrontmatterBlock(content)
  if (!fenced) return null
  const parsed = parseYaml(fenced)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    return null
  }
  return parsed as Record<string, any>
}

/** 提取 --- 围栏内的 YAML 文本；无围栏或空块返回 null */
function extractFrontmatterBlock(content: string): string | null {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---")) return null
  // 首行必须是纯 ---（排除 ---yaml 之类）；寻找下一行闭合 --- 或 ...（gray-matter 兼容）
  const lines = normalized.split("\n")
  if (lines[0].trim() !== "---") return null
  const closeIdx = lines.findIndex((line, i) => i > 0 && /^---\s*$/.test(line))
  if (closeIdx === -1) return null
  const block = lines.slice(1, closeIdx).join("\n").trim()
  return block.length > 0 ? block : null
}

/**
  * 校验 SKILL.md Markdown 内容的前言（frontmatter）格式
  * 
  * 规则：
  * 1. 必须包含 name 字段，且格式必须为小写字母、数字和连字符 (name must match /^[a-z0-9-]+$/)
  * 2. 必须包含 description 字段，且不能为空
  */
export function validateSkillMd(content: string): SkillMdValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const suggestions: string[] = []

  if (!content || content.trim().length === 0) {
    return {
      valid: false,
      errors: ["SKILL.md 内容为空"],
      warnings: [],
      suggestions: ["请输入有效的 SKILL.md Markdown 内容，并包含前言定义"]
    }
  }

  try {
    const data = parseFrontmatter(content)

    if (!data || typeof data !== "object" || Object.keys(data).length === 0) {
      errors.push("SKILL.md 缺少有效的前言定义（Frontmatter）。前言应以 '---' 包裹。")
      return { valid: false, errors, warnings, suggestions }
    }

    const { name, description, version, tools } = data

    // 1. name 校验
    if (name === undefined || name === null) {
      errors.push("前言中缺少必填字段 'name'")
    } else if (typeof name !== "string") {
      errors.push("前言中 'name' 字段必须为字符串类型")
    } else {
      const trimmedName = name.trim()
      if (trimmedName.length === 0) {
        errors.push("前言中 'name' 字段不能为空")
      } else if (!NAME_REGEX.test(trimmedName)) {
        errors.push(`前言中 'name' 字段不合法: "${trimmedName}"。只能包含小写字母、数字 and 连字符 (例如: my-skill)`)
      }
    }

    // 2. description 校验
    if (description === undefined || description === null) {
      errors.push("前言中缺少必填字段 'description'")
    } else if (typeof description !== "string") {
      errors.push("前言中 'description' 字段必须为字符串类型")
    } else {
      const trimmedDesc = description.trim()
      if (trimmedDesc.length === 0) {
        errors.push("前言中 'description' 字段不能为空")
      } else if (trimmedDesc.length < 10) {
        suggestions.push(`技能描述建议至少 10 个字符，当前长度仅为 ${trimmedDesc.length} 字符。`)
      }
    }

    // 3. version 字段存在性（warning）
    if (version === undefined || version === null || (typeof version === "string" && version.trim().length === 0)) {
      warnings.push("建议添加 'version' 字段声明技能版本（例如: version: 1.0.0）")
    } else if (typeof version !== "string") {
      warnings.push("'version' 字段应为字符串类型（例如: version: 1.0.0）")
    }

    // 4. tools 块格式校验（warning）
    if (tools !== undefined && tools !== null) {
      if (!Array.isArray(tools)) {
        warnings.push("'tools' 字段必须为数组格式")
      } else if (tools.length === 0) {
        warnings.push("'tools' 数组为空，如需声明工具请补充条目")
      }
    }

  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err)
    errors.push(`Frontmatter 解析失败: ${errMsg}`)
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    suggestions
  }
}
