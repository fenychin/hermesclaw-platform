#!/usr/bin/env node
/**
 * PPT deck 模板内嵌 bundle 生成器（2026-11-11 裸文本根因修复）
 *
 * 背景：stitchPptDeck 此前只从运行时磁盘解析 guizang 模板
 * （resolveVendoredSkillDir → process.cwd()/.agents/skills/...），cwd / 部署形态漂移
 * （生产镜像只拷贝了仓库根 .agents，guizang 只存在于 apps/web/.agents）会导致模板
 * 缺失 → 拼接永远返回 null → slides-only 原文被前端渲染链剥标签 → 预览只剩裸文本。
 *
 * 本脚本把两份模板资产（template.html / template-swiss.html）内嵌为 TypeScript 常量，
 * 使拼接对运行时文件系统零依赖（完整自包含单文件交付的兜底基座）。
 *
 * 用法：node scripts/gen-ppt-template-bundle.mjs
 * 资产更新后重新运行即可（产物已入库，构建/测试无需再跑本脚本）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const assetDir = join(repoRoot, "apps", "web", ".agents", "skills", "guizang-ppt-skill", "assets");
const outFile = join(repoRoot, "apps", "web", "src", "lib", "server", "ppt-deck-template-bundle.ts");

const templates = {
  A: { file: "template.html", exportName: "PPT_TEMPLATE_A" },
  B: { file: "template-swiss.html", exportName: "PPT_TEMPLATE_B" },
};

const hashParts = [];
const consts = [];
for (const [style, def] of Object.entries(templates)) {
  const raw = readFileSync(join(assetDir, def.file), "utf-8");
  hashParts.push(`${def.file}:${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`);
  // JSON.stringify 保证任意内容（反引号 / ${ / 换行）安全转义为合法 TS 字符串字面量
  consts.push(`export const ${def.exportName}: string = ${JSON.stringify(raw)};`);
}

const header = `/**
 * PPT deck 模板内嵌 bundle —— 本文件由 scripts/gen-ppt-template-bundle.mjs 生成，禁止手改。
 *
 * 来源资产（guizang-ppt-skill vendored 副本）：
 *   apps/web/.agents/skills/guizang-ppt-skill/assets/template.html       → PPT_TEMPLATE_A
 *   apps/web/.agents/skills/guizang-ppt-skill/assets/template-swiss.html → PPT_TEMPLATE_B
 *
 * 资产指纹（SHA-256 前 12 位，用于人工核对是否与磁盘资产同步）：
 *   ${hashParts.join("\n *   ")}
 *
 * 消费方：apps/web/src/lib/server/ppt-deck-stitch.ts —— 磁盘模板缺失时的内嵌兜底，
 * 保证 PPT 拼接在任何 cwd / 部署形态下都能产出完整自包含单文件 HTML。
 */
`;

// 生成物是整份 HTML 模板数据（内含模板自身的色值/样式文本），非 UI 代码：
// 整文件停用 eslint（hermes-ui/no-hardcoded-color 等规则面向手写 UI，不适用数据 blob）
const eslintBanner = "/* eslint-disable */\n";

writeFileSync(outFile, eslintBanner + header + "\n" + consts.join("\n\n") + "\n", "utf-8");
console.log(`[gen-ppt-template-bundle] written: ${outFile}`);
for (const part of hashParts) console.log(`  ${part}`);
