/**
 * 诊断罗盘题库结构测试（V2.0）
 *
 * 长期红线：
 * - 套餐 1/2 题库结构：基础 40 题（5 模块 × 8）+ 扩展 12 题（HR/财务各 6）不得破坏
 * - ⚡8分钟模式基础 15 道核心题结构不得破坏
 * - 客户可见文案禁含内部技术术语（Canary/Read-Only/Draft/Opt-out/Business API）
 */

import { describe, expect, it } from "vitest";
import {
  ALL_QUESTIONS,
  CORE_QUESTION_COUNT,
  questionsForMode,
  questionsForModule,
  SURVEY_MODULES,
} from "@/lib/diagnosis/questions";
import { FINANCE_QUESTIONS, HR_QUESTIONS } from "@/lib/compass/extended-questions";

describe("基础题库结构（套餐 1：4+X）", () => {
  it("全量 40 题 = 5 模块 × 8 题", () => {
    expect(SURVEY_MODULES).toHaveLength(5);
    for (const m of SURVEY_MODULES) {
      expect(m.questions).toHaveLength(8);
    }
    expect(ALL_QUESTIONS).toHaveLength(40);
  });

  it("⚡8分钟模式固定 15 道核心题，且每模块均有核心题", () => {
    expect(CORE_QUESTION_COUNT).toBe(15);
    expect(questionsForMode("quick")).toHaveLength(15);
    for (const m of SURVEY_MODULES) {
      expect(questionsForModule(m.id, "quick").length).toBeGreaterThan(0);
    }
  });

  it("每道题都有选项（≥2）、题干与金句胶囊非空", () => {
    for (const q of ALL_QUESTIONS) {
      expect(q.options.length).toBeGreaterThanOrEqual(2);
      expect(q.title.trim()).not.toBe("");
      expect(q.tip.ask.trim()).not.toBe("");
      expect(q.tip.objection.trim()).not.toBe("");
      expect(q.tip.rebuttal.trim()).not.toBe("");
    }
  });

  it("题目 ID 全局唯一", () => {
    const ids = new Set(ALL_QUESTIONS.map((q) => q.id));
    expect(ids.size).toBe(ALL_QUESTIONS.length);
  });
});

describe("扩展题库结构（套餐 2：6+X）", () => {
  it("HR Agent 6 题、财务 Agent 6 题，模块归属正确", () => {
    expect(HR_QUESTIONS).toHaveLength(6);
    expect(FINANCE_QUESTIONS).toHaveLength(6);
    expect(HR_QUESTIONS.every((q) => q.module === "hr")).toBe(true);
    expect(FINANCE_QUESTIONS.every((q) => q.module === "finance")).toBe(true);
  });

  it("扩展题与基础题 ID 无冲突，且选项结构完整", () => {
    const all = [...ALL_QUESTIONS, ...HR_QUESTIONS, ...FINANCE_QUESTIONS];
    const ids = new Set(all.map((q) => q.id));
    expect(ids.size).toBe(all.length);
    for (const q of [...HR_QUESTIONS, ...FINANCE_QUESTIONS]) {
      expect(q.options.length).toBeGreaterThanOrEqual(2);
      expect(q.tip.ask.trim()).not.toBe("");
    }
  });
});

describe("文案红线（客户可见文案 100% 业务语言）", () => {
  it("不含内部技术术语（Canary/Read-Only/Draft/Opt-out/Business API）", () => {
    const forbidden = [/canary/i, /read-only/i, /\bdraft\b/i, /opt-out/i, /business api/i, /api\b/i];
    for (const q of [...ALL_QUESTIONS, ...HR_QUESTIONS, ...FINANCE_QUESTIONS]) {
      const text = [q.title, q.subtitle ?? "", ...q.options.flatMap((o) => [o.label, o.hint ?? ""])].join("\n");
      for (const pattern of forbidden) {
        expect(text.match(pattern)).toBeNull();
      }
    }
  });
});
