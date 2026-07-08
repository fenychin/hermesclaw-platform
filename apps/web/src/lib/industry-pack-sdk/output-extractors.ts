// P1-13 修复：改用包导出，禁止跨包源码引用（AGENTS.md §10.3）
// 注：主入口已导出 output-extractors 的全部符号，无需使用 ./output-extractors 子路径
export {
  extractWorkflowDevLetter,
  extractWorkflowGradeInfo,
} from "@hermesclaw/industry-pack-sdk"
export type {
  WorkflowDevLetterDraft,
  WorkflowGradeInfo,
} from "@hermesclaw/industry-pack-sdk"
