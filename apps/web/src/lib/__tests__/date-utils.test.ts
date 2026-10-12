import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { classifyTimeGroup } from "@/lib/date-utils";

/**
 * classifyTimeGroup 单元测试 — v0.2 5 档分组
 *
 * 分组边界（v0.2）：
 *   今天  : [今日 00:00, 现在]
 *   昨天  : [昨日 00:00, 今日 00:00)
 *   本周  : [本周一 00:00, 昨日 00:00)  ← ISO 周一至今（不含昨天）
 *   本月  : [本月 1 日 00:00, 本周一 00:00)（仅当本周一早于本月 1 日时才非空）
 *   更早  : (< 本月 1 日 00:00)
 *
 * 边界冲突说明：
 *   当本周一恰好等于昨天（即今天是周二）时，"本周"组在 [本周一, 昨天) 区间为空，
 *   本周一 00:00 此时归为"昨天"（"昨天"优先于"本周"）。
 */
describe("classifyTimeGroup (v0.2 — 5 档)", () => {
  beforeEach(() => {
    // vi.setSystemTime 同时 mock Date.now 与 new Date()，确保 classifyTimeGroup 拿到固定"现在"
    // 固定"现在"为 2026-07-21 10:30:00（周二）
    // 该日期下：本周一 = 2026-07-20 00:00；本月 1 日 = 2026-07-01 00:00
    vi.setSystemTime(new Date("2026-07-21T10:30:00.000"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("今天 00:00 应归为'今天'", () => {
    const iso = "2026-07-21T00:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("今天");
  });

  it("今天当前时刻应归为'今天'", () => {
    expect(classifyTimeGroup("2026-07-21T10:30:00.000")).toBe("今天");
  });

  it("昨天 23:59 应归为'昨天'", () => {
    const iso = "2026-07-20T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("昨天");
  });

  it("昨天 00:00 应归为'昨天'", () => {
    const iso = "2026-07-20T00:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("昨天");
  });

  it("本周一 00:00 在周二场景下归为'昨天'（边界冲突：本周一 == 昨天）", () => {
    // 2026-07-20 是周一，但今天 7/21 是周二，7/20 == 昨天
    // 此时"本周"组在 [本周一, 昨天) 区间为空，7/20 00:00 归为"昨天"
    const iso = "2026-07-20T00:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("昨天");
  });

  it("上周日 23:59 应归为'本月'（跨周但不跨月）", () => {
    // 2026-07-19 是周日，属于上周，但仍在 7 月内
    const iso = "2026-07-19T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("本月");
  });

  it("本月 1 日 00:00 应归为'本月'", () => {
    const iso = "2026-07-01T00:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("本月");
  });

  it("上月最后一天 23:59 应归为'更早'（跨月边界）", () => {
    // 2026-06-30 是上月最后一天
    const iso = "2026-06-30T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("更早");
  });

  it("一年前的日期应归为'更早'", () => {
    const iso = "2025-07-21T10:30:00.000";
    expect(classifyTimeGroup(iso)).toBe("更早");
  });

  it("未来时间应归为'今天'（边界容错）", () => {
    const iso = "2026-07-21T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("今天");
  });
});

/**
 * 场景：今天是周三，"本周"组非空（本周一 != 昨天）
 */
describe("classifyTimeGroup — 周三场景（本周组非空）", () => {
  beforeEach(() => {
    // 2026-07-22 是周三
    vi.setSystemTime(new Date("2026-07-22T10:30:00.000"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("今天应归为'今天'", () => {
    expect(classifyTimeGroup("2026-07-22T08:00:00.000")).toBe("今天");
  });

  it("昨天（7/21 周二）应归为'昨天'", () => {
    expect(classifyTimeGroup("2026-07-21T10:00:00.000")).toBe("昨天");
  });

  it("本周一（7/20）应归为'本周'", () => {
    expect(classifyTimeGroup("2026-07-20T00:00:00.000")).toBe("本周");
  });

  it("上周日（7/19）应归为'本月'（仍在 7 月内）", () => {
    expect(classifyTimeGroup("2026-07-19T23:59:59.999")).toBe("本月");
  });
});

/**
 * 边界场景：本月 1 日恰好为周一
 */
describe("classifyTimeGroup — 边界场景：本月 1 日恰好为周一", () => {
  beforeEach(() => {
    // 2026-06-01 是周一，本月 1 日 == 本周一
    vi.setSystemTime(new Date("2026-06-01T10:30:00.000"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("本月 1 日当天应归为'今天'", () => {
    const iso = "2026-06-01T08:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("今天");
  });

  it("上月最后一天（5/31 周日）应归为'昨天'（5/31 == 昨天）", () => {
    // 今天 6/01 周一，昨天 = 5/31 周日。5/31 23:59 属于"昨天"组，而非"更早"
    // —— "昨天"优先级高于"更早"，即便本月 1 日恰好为周一导致"本月"组为空
    const iso = "2026-05-31T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("昨天");
  });

  it("5/30 应归为'更早'（本月组在本周之前为空，5/30 跨月且非昨天）", () => {
    // 今天 6/01 周一，昨天 = 5/31。5/30 早于昨天、早于本周一（6/01）、早于本月 1 日（6/01）
    // 此时"本月"组为空（本月 1 日 == 本周一），5/30 直接归为"更早"
    const iso = "2026-05-30T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("更早");
  });
});

/**
 * 周日场景：周日时"本周"回溯到上周一
 */
describe("classifyTimeGroup — 周日场景", () => {
  beforeEach(() => {
    // 2026-07-19 是周日
    vi.setSystemTime(new Date("2026-07-19T10:30:00.000"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("周日当天应归为'今天'", () => {
    const iso = "2026-07-19T08:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("今天");
  });

  it("本周一（7/13）应归为'本周'", () => {
    const iso = "2026-07-13T00:00:00.000";
    expect(classifyTimeGroup(iso)).toBe("本周");
  });

  it("上周日（7/12）应归为'本月'（仍在 7 月内）", () => {
    const iso = "2026-07-12T23:59:59.999";
    expect(classifyTimeGroup(iso)).toBe("本月");
  });
});
