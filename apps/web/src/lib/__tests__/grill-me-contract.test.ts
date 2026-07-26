/**
 * Grill-Me 规则契约测试
 *
 * 背景：
 * - grill-me / grilling skill 以纯 prompt 注入方式落地（hermes.md 规则 H + SKILL.md + openai.yaml）
 * - 无独立 JS 业务逻辑，LLM 依据 prompt 自行判断触发场景
 * - 本测试作为「规则契约」的文档化守卫，防止后续 PR 误删 / 弱化关键条款
 *
 * 测试覆盖（8 类用例）：
 *   1. hermes.md 包含规则 H 章节
 *   2. hermes.md 包含 3 种触发场景
 *   3. hermes.md 包含 3 种禁止场景（简单问题 / 完整上下文 / 立即执行）
 *   4. hermes.md 包含反问格式模板
 *   5. hermes.md 包含决策树遍历顺序 5 步
 *   6. hermes.md 包含与规则 A / 机密防护的关系条款
 *   7. SKILL.md frontmatter 完整（name / display_name / description / trigger_phrases）
 *   8. openai.yaml 保留 allow_implicit_invocation: false（对齐原仓库设计）
 *
 * 红线：所有用例禁止弱化断言。修改 hermes.md / SKILL.md / openai.yaml 前必须先运行本测试。
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..");
const HERMES_MD_PATH = join(
  REPO_ROOT,
  "industry-packs",
  "foreign-trade",
  "prompts",
  "hermes.md",
);
const SKILL_MD_PATH = join(REPO_ROOT, ".agents", "skills", "grill-me", "SKILL.md");
const OPENAI_YAML_PATH = join(
  REPO_ROOT,
  ".agents",
  "skills",
  "grill-me",
  "agents",
  "openai.yaml",
);

function readText(p: string): string {
  return readFileSync(p, "utf-8");
}

describe("Grill-Me 规则契约测试", () => {
  let hermesMd: string;
  let skillMd: string;
  let openaiYaml: string;

  beforeAll(() => {
    hermesMd = readText(HERMES_MD_PATH);
    skillMd = readText(SKILL_MD_PATH);
    openaiYaml = readText(OPENAI_YAML_PATH);
  });

  // 用例 1：hermes.md 包含规则 H 章节
  it("hermes.md 应包含「规则 H：提问质量守门员」章节", () => {
    expect(hermesMd).toContain("### 规则 H：提问质量守门员");
    expect(hermesMd).toContain("Question Quality Gate");
  });

  // 用例 2：hermes.md 包含 3 种触发场景
  it("hermes.md 应明确定义 3 种触发场景", () => {
    expect(hermesMd).toContain("**触发场景**");
    // 场景 1：问题模糊
    expect(hermesMd).toMatch(/1\.\s*用户问题模糊.*缺少关键决策点/);
    // 场景 2：方案评审 / 架构决策
    expect(hermesMd).toMatch(/2\.\s*用户提出方案评审.*架构决策.*计划制定/);
    // 场景 3：显式触发词
    expect(hermesMd).toContain("grill me");
    expect(hermesMd).toContain("盘我");
    expect(hermesMd).toContain("帮我审视");
    expect(hermesMd).toContain("stress-test");
    expect(hermesMd).toContain("审查我的方案");
  });

  // 用例 3：hermes.md 包含 3 种禁止场景
  it("hermes.md 应明确定义 3 种禁止场景（防止过度反问）", () => {
    expect(hermesMd).toContain("**禁止场景**");
    // 禁止 1：简单事实查询
    expect(hermesMd).toMatch(/简单事实查询.*什么是 MOE 架构/);
    // 禁止 2：用户已提供完整上下文
    expect(hermesMd).toMatch(/用户已提供完整上下文.*产品.*数量.*客户.*价格预期齐全/);
    // 禁止 3：用户明确要求立即执行
    expect(hermesMd).toContain("立即执行");
    expect(hermesMd).toContain("先给我结果");
  });

  // 用例 4：hermes.md 包含反问格式模板
  it("hermes.md 应包含严格的反问格式模板", () => {
    expect(hermesMd).toContain("**反问格式**");
    expect(hermesMd).toContain("我需要确认 1 个关键点");
    expect(hermesMd).toContain("我的推荐：");
    expect(hermesMd).toContain("理由：");
    expect(hermesMd).toContain("你是否采纳？或希望调整？");
  });

  // 用例 5：hermes.md 包含决策树遍历顺序 5 步
  it("hermes.md 应包含决策树遍历顺序 5 步", () => {
    expect(hermesMd).toContain("**决策树遍历顺序**");
    expect(hermesMd).toMatch(/1\.\s*业务目标/);
    expect(hermesMd).toMatch(/2\.\s*约束条件/);
    expect(hermesMd).toMatch(/3\.\s*可选方案/);
    expect(hermesMd).toMatch(/4\.\s*风险与回滚/);
    expect(hermesMd).toMatch(/5\.\s*执行步骤/);
  });

  // 用例 6：hermes.md 包含与规则 A / 机密防护的关系条款
  it("hermes.md 应明确规则 H 与规则 A / 机密防护的关系", () => {
    expect(hermesMd).toContain("**与规则 A 的关系**");
    expect(hermesMd).toContain("规则 A 优先级最高");
    expect(hermesMd).toContain("**与机密防护（AGENTS.md §6.7）的关系**");
    expect(hermesMd).toContain("反问内容不得泄露系统内部机密");
  });

  // 用例 7：SKILL.md frontmatter 完整
  it("SKILL.md frontmatter 应包含必要字段（name / display_name / description / trigger_phrases）", () => {
    expect(skillMd).toContain("name: grill-me");
    expect(skillMd).toContain("display_name: Grill Me");
    expect(skillMd).toContain("description:");
    expect(skillMd).toContain("trigger_phrases:");
    expect(skillMd).toContain("- grill me");
    expect(skillMd).toContain("- 盘我");
    expect(skillMd).toContain("- 帮我审视");
    expect(skillMd).toContain("- stress-test");
    expect(skillMd).toContain("- 审查我的方案");
    // 关键章节
    expect(skillMd).toContain("## 触发场景");
    expect(skillMd).toContain("## 何时不使用");
    expect(skillMd).toContain("## 决策树遍历顺序");
    expect(skillMd).toContain("## 反问格式");
  });

  // 用例 8：openai.yaml 保留 allow_implicit_invocation: false
  it("openai.yaml 应保留 allow_implicit_invocation: false（对齐原 mattpocock/skills 设计）", () => {
    expect(openaiYaml).toContain("display_name: \"Grill Me\"");
    expect(openaiYaml).toContain("short_description: \"Sharpen a plan through interview\"");
    expect(openaiYaml).toContain("allow_implicit_invocation: false");
  });
});
