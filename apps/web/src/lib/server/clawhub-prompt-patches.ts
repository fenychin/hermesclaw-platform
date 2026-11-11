/**
 * ClawHub 技能「平台适配补丁」（2026-11-02 插件数据链审查）
 *
 * 背景：ClawHub 上游技能按通用 Agent 生态编写，会引用本平台不存在的工具
 * （典型如 `web_fetch`）。若原样落库，`load_skill` / 斜杠命令注入后模型会尝试
 * 调用不存在的工具，表现为「技能装了但跑不通」。
 *
 * 策略：安装时（以及仓库直装时）在 SKILL.md frontmatter 之后插入一段
 * 「平台适配说明」，把不存在的工具映射为平台现有的等价工具链。
 * 不改写正文其余内容 —— 保持上游原意，只补一段可执行的工具映射。
 *
 * 约束：
 *   - 只对登记在 PATCHES 中的技能生效，其余技能原样落库；
 *   - 幂等：已含标记的正文不重复插入（重复安装/刷新不会叠加）；
 *   - frontmatter 保持在文件最顶部，不破坏 YAML 解析。
 */

const PATCH_MARKER = "## 平台适配说明（ORRIX 自动注入";

interface PromptPatch {
  /** 插入到 frontmatter 之后的说明块（Markdown） */
  note: string;
}

const PATCHES: Record<string, PromptPatch> = {
  "multi-search-engine": {
    note: `${PATCH_MARKER}，优先于下文所有示例）

本平台**不提供 \`web_fetch\` 工具**。执行网页检索/抓取时，只能使用以下现有工具：

- \`navigate({ url })\`：打开目标网页（需要动态浏览器会话）
- \`extract_text()\`：读取当前页面正文（含正文清洗，需要动态浏览器会话）
- \`search_platform({ platform, query })\`：在指定平台内检索（Reddit / YouTube / 小红书 / 知乎 / B站 / X 等）

因此，原文中出现的 \`web_fetch({ url: "..." })\` 调用，一律等价改写为：

1. \`navigate({ url })\` 打开该 URL
2. \`extract_text()\` 读取正文并据此作答

若当前对话未开启动态浏览器会话（没有 navigate / extract_text 工具），**不要假装抓取**：
直接使用系统自动注入的联网检索结果（见下）。

另外，系统在检测到问题需要最新数据时会**自动注入联网检索结果**（标注为「[系统自动联网搜索]」）。
若上下文中已包含该结果，直接引用并标注来源 URL，无需再次抓取，也不要引导用户手动点击搜索按钮。`,
  },
};

/**
 * 对技能正文应用平台适配补丁。
 *
 * @param name    技能名（ClawHub 原始名，非 slug）
 * @param content SKILL.md 全文（可含 frontmatter）
 * @returns 已插入适配说明的全文；无补丁/已插入时原样返回
 */
export function applyClawhubPromptPatches(name: string, content: string): string {
  const patch = PATCHES[name];
  if (!patch) return content;
  if (content.includes(PATCH_MARKER)) return content;

  // frontmatter 必须保持在最顶部：补丁插到它之后
  const fm = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  const head = fm ? fm[0] : "";
  const body = fm ? content.slice(head.length) : content;
  return `${head}${patch.note}\n\n${body.trimStart()}`;
}

/** 是否存在该技能的适配补丁（详情/诊断可用） */
export function hasClawhubPromptPatch(name: string): boolean {
  return Boolean(PATCHES[name]);
}
