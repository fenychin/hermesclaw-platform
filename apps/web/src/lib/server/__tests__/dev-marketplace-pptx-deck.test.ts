/**
 * 公开货架官方 PPT 插件（pptx-deck）契约测试（2026-11-02）
 *
 * 背景：PPT 主入口改为「公开货架官方插件」，本地工作区技能（origin=repo）
 * 只留在「个人」库。本测试锁定公开货架这条链路的静态契约，防止后续误删/误改：
 *
 * 1. 清单合法：id/name/description/version/category/icon/capabilities 齐全，
 *    category=办公应用（映射到 office 分区）；
 * 2. SKILL.md 合法：frontmatter name=id、version 与清单一致，validateSkillMd 通过；
 * 3. 图标唯一：不与 ClawHub 人工图标、其他 dev 插件图标重复（避免默认图形回归）；
 * 4. 内容底线：SKILL.md 必须保留 Anthropic pptx 路线的关键规则
 *    （pptxgenjs / LAYOUT_WIDE / hex 不带 # / charSpacing / addNotes / 禁止标题下划线），
 *    以及平台适配声明（HTML 预览 + 本机脚本产 .pptx）。
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { validateSkillMd, parseFrontmatter } from "@orrix/agent-os/sdk";
import CLAWHUB_SKILL_META from "@/data/clawhub-skill-meta";

const PLUGIN_ID = "pptx-deck";

function findPluginsDevRoot(): string | null {
  const cwd = process.cwd();
  for (const dir of [
    path.join(cwd, "plugins-dev"),
    path.resolve(cwd, "..", "plugins-dev"),
    path.resolve(cwd, "..", "..", "plugins-dev"),
  ]) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  }
  return null;
}

function readPlugin(id: string) {
  const root = findPluginsDevRoot();
  expect(root, "plugins-dev/ 目录必须存在（公开货架官方插件源）").toBeTruthy();
  const dir = path.join(root!, id);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf-8"));
  const skillMd = fs.readFileSync(path.join(dir, "SKILL.md"), "utf-8");
  return { dir, manifest, skillMd };
}

describe("公开货架官方 PPT 插件（pptx-deck）", () => {
  it("清单字段齐全且归类办公应用", () => {
    const { manifest } = readPlugin(PLUGIN_ID);

    expect(manifest).toMatchObject({
      id: PLUGIN_ID,
      name: "PPTX 演示文稿生成器",
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      category: "办公应用",
      icon: "🖥️",
      author: "ORRIX",
    });
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(manifest.capabilities.length).toBeGreaterThanOrEqual(3);
  });

  it("SKILL.md 校验通过，frontmatter 与清单一致", () => {
    const { manifest, skillMd } = readPlugin(PLUGIN_ID);

    const validation = validateSkillMd(skillMd);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    const fm = parseFrontmatter(skillMd);
    expect(fm?.name).toBe(manifest.id);
    expect(fm?.version).toBe(manifest.version);
  });

  it("图标不与既有插件重复（无默认 🧩 回归）", () => {
    const root = findPluginsDevRoot()!;
    const devIcons = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(root, e.name, "plugin.json"), "utf-8")).icon;
        } catch {
          return null;
        }
      })
      .filter((icon): icon is string => Boolean(icon));

    const metaIcons = Object.values(CLAWHUB_SKILL_META)
      .map((m) => m.icon)
      .filter((icon): icon is string => Boolean(icon));

    const all = [...devIcons, ...metaIcons];
    expect(all.filter((i) => i === "🧩")).toHaveLength(0);
    expect(new Set(all).size).toBe(all.length);
  });

  it("保留 Anthropic pptx 路线关键规则与平台适配声明", () => {
    const { skillMd } = readPlugin(PLUGIN_ID);

    for (const keyword of [
      "pptxgenjs",
      "LAYOUT_WIDE",
      "charSpacing",
      "addNotes",
      "禁止标题下划线",
      "HTML 预览",
      "不执行 Node",
    ]) {
      expect(skillMd).toContain(keyword);
    }
  });
});
