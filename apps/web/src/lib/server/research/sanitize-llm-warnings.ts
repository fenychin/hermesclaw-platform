/**
 * LLM 原始 warnings 清洗（2026-09-01 第四轮）：与 normalize 数据侧规则对齐——
 * 过滤非字符串/空白元素、截断 280、最多 10 条。防止非字符串元素或超长串
 * 让 RenderHtmlResponseSchema 契约 fail，导致整份报告渲染失败。
 * 独立零依赖模块：供 render-html-job 装配层与接缝测试共用（job 模块链含
 * prisma/LLM provider，无法在组件级测试环境导入）。
 */
export function sanitizeLlmWarnings(input: unknown): string[] {
  return (Array.isArray(input) ? input : [])
    .filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    .map((w) => (w.length > 280 ? w.slice(0, 280) : w))
    .slice(0, 10)
}
