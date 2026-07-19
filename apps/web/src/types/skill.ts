/**
 * 技能（Skill）领域类型
 * —— 对应 PRD 10.6.4 技能 Skill，版本化、可绑定的能力单元
 */

export type SkillStatus = 'active' | 'inactive' | 'deprecated'
export type SkillSource = 'BUILTIN' | 'CUSTOM' | 'EXTERNAL'

export interface Skill {
  id: string
  name: string
  description: string
  version: string
  category: string
  source: SkillSource
  status: SkillStatus
  inputSchema: string
  outputSchema: string
  /**
   * @deprecated P1-3（2026-07-19）：此字段为冗余 JSON 镜像，真相源为 SkillBinding 表。
   * 写入路径仅因 schema 非空约束保留 "[]"；读取绑定 agent 请走
   * /api/skills/batch-bindings 接口。详见 docs/code-wiki-brain-skills.md §7。
   */
  usedByAgents: string[]
  scenarios: string[]
  /** SKILL.md 原始内容 */
  skillMdContent?: string | null
  /** 外部安装技能关联的 zip 文件路径 */
  zipPath?: string | null
  /** 前端校验标记 */
  isValid?: boolean
  /** 自动化授权等级（AGENTS.md §4.7）：L1 全自动 / L2 建议执行 / L3 需确认 / L4 禁止自动 */
  automationLevel: string
  updatedAt: string
  stats?: {
    callCount: number
    successRate: number
  }
  fileTree?: Array<{ path: string; type: "file" | "directory" }>
}
