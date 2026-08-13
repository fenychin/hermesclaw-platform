// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * [长期红线] v3.44.03-dev 回归保护
 *
 * 背景（2026-07-10 修复）：
 *   在 chat 输入框 sticky 元素上同时使用 `backdrop-blur` 会触发浏览器
 *   CSS 合成层 + hit-test 错位 bug —— 工具栏底部 8-16px 区域点击穿透，
 *   表现为「+ / 搜索 / 模型」按钮无法调用。
 *
 *   涉及面：
 *   - apps/web/src/app/workspace/chat/page-client.tsx（第 770 行附近）
 *   - apps/web/src/app/(workspace)/projects/[id]/_components/project-chat.tsx
 *     （第 316 行附近）
 *
 * 铁律（禁止放宽）：
 *   任意 `<element className="...sticky...backdrop-blur...">` 形式，
 *   出现在同一行 className 字符串中（任意位置），即视为违规。
 *
 *   原因：`backdrop-filter` 任何变体（blur / saturate / brightness）都会
 *   触发相同的合成层 bug，禁止绕过。
 *
 * 修复指引：
 *   - 保留视觉分层：改用 `border-t border-border/40` + `bg-background/90`
 *   - 保留模糊效果：把 `backdrop-blur` 移到非 sticky 父级（重构成本较高）
 *   - 紧急绕过：直接改用 `bg-background`（不透明）替代
 */

const TARGET_FILES = [
  "src/app/workspace/chat/page-client.tsx",
  "src/app/(workspace)/projects/[id]/_components/project-chat.tsx",
] as const;

// 命中规则：同一行 className 字符串中同时出现 sticky 关键字与 backdrop-* 关键字
//   - sticky: "sticky top-0" / "sticky bottom-0"
//   - backdrop: "backdrop-blur" / "backdrop-saturate" / "backdrop-brightness"
const STICKY_KEYWORD = /\bsticky\b/;
const BACKDROP_KEYWORD = /\bbackdrop-(blur|saturate|brightness|contrast|grayscale|invert|sepia|hue-rotate|opacity)\b/;

function findViolations(source: string, filePath: string): string[] {
  // 先剥离 /* */ 块注释和 // 行注释，避免修复说明误报
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const violations: string[] = [];
  const lines = stripped.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // 跳过空行与剩余注释起始（剥离后可能残留 *）
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("*")) continue;
    if (STICKY_KEYWORD.test(line) && BACKDROP_KEYWORD.test(line)) {
      violations.push(
        `${filePath}:${i + 1}\n    ${line.trim()}\n` +
          `    ↑ 同一代码行中 sticky + backdrop-* 共存，会触发 hit-test 错位 bug`,
      );
    }
  }
  return violations;
}

describe("[长期红线] sticky + backdrop-filter 共存检测（v3.44.03-dev）", () => {
  for (const relPath of TARGET_FILES) {
    it(`${relPath} 不允许在同一 className 字符串同时使用 sticky + backdrop-*`, () => {
      const absPath = resolve(__dirname, "../../../../../", relPath);
      const source = readFileSync(absPath, "utf8");
      const violations = findViolations(source, relPath);
      if (violations.length > 0) {
        throw new Error(
          `检测到 sticky + backdrop-filter 共存违规（已知 bug：合成层 hit-test 错位）：\n` +
            violations.join("\n\n") +
            `\n\n修复指引：移除 backdrop-* 或迁移到非 sticky 父级；视觉替代用 border-t + bg-background/90。`,
        );
      }
      expect(violations).toEqual([]);
    });
  }
});
