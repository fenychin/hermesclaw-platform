/**
 * Cron 表达式工具函数（M11.3 Phase 2 v3.43.00-dev）
 *
 * 三域归属：OpenClaw Execution Runtime
 * —— 提供 cron 表达式解析与下次执行时间计算
 */

interface CronFields {
  minute: string;
  hour: string;
  dom: string;
  month: string;
  dow: string;
}

/**
 * 解析 cron 表达式（5 段 unix cron，无秒字段）
 */
export function parseCronExpression(expr: string): { next: (from: Date) => Date } | null {
  try {
    const parts = expr.trim().split(/\s+/);
    if (parts.length !== 5) return null;
    const [minute, hour, dom, month, dow] = parts;
    return {
      next: (from: Date): Date => {
        return computeNextCron(from, { minute, hour, dom, month, dow });
      },
    };
  } catch {
    return null;
  }
}

/**
 * 计算下次执行时间（简化版，支持常见模式）
 */
function computeNextCron(from: Date, fields: CronFields): Date {
  const next = new Date(from.getTime() + 60 * 1000); // 至少下一分钟
  next.setSeconds(0, 0);

  // 最多向前探测 366 天（防死循环）
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (matchesCron(next, fields)) {
      return next;
    }
    next.setMinutes(next.getMinutes() + 1);
  }

  // fallback: 1 小时后
  return new Date(from.getTime() + 3600 * 1000);
}

/**
 * 检查给定时间是否匹配 cron 字段
 */
function matchesCron(date: Date, fields: CronFields): boolean {
  const m = date.getMinutes();
  const h = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay(); // 0=Sunday

  return (
    matchField(fields.minute, m, 0, 59) &&
    matchField(fields.hour, h, 0, 23) &&
    matchField(fields.dom, dom, 1, 31) &&
    matchField(fields.month, month, 1, 12) &&
    matchField(fields.dow, dow === 0 ? 7 : dow, 0, 7)
  );
}

/**
 * 匹配单个字段（支持 * / 数字 / 逗号 / 范围 / 步进）
 */
function matchField(field: string, value: number, min: number, max: number): boolean {
  if (field === "*") return true;

  // 步进：*/N 或 A-B/N
  if (field.includes("/")) {
    const [range, stepStr] = field.split("/");
    const step = parseInt(stepStr, 10);
    if (isNaN(step) || step <= 0) return false;
    const [start, end] = range === "*"
      ? [min, max]
      : range.includes("-")
        ? range.split("-").map((n) => parseInt(n, 10))
        : [parseInt(range, 10), max];
    if (isNaN(start) || isNaN(end)) return false;
    for (let v = start; v <= end; v += step) {
      if (v === value) return true;
    }
    return false;
  }

  // 范围：A-B
  if (field.includes("-")) {
    const [start, end] = field.split("-").map((n) => parseInt(n, 10));
    if (isNaN(start) || isNaN(end)) return false;
    return value >= start && value <= end;
  }

  // 逗号列表
  if (field.includes(",")) {
    return field.split(",").some((f) => {
      const n = parseInt(f.trim(), 10);
      return !isNaN(n) && n === value;
    });
  }

  // 单值
  const n = parseInt(field, 10);
  return !isNaN(n) && n === value;
}

/**
 * 计算从当前时间起的下次执行时间（便捷函数）
 * @param cronExpression - 5 段 cron 表达式
 * @returns Date - 下次执行时间，解析失败返回 1 小时后
 */
export function computeNextRunAt(cronExpression: string): Date {
  const parser = parseCronExpression(cronExpression);
  if (!parser) {
    // fallback: 1 小时后
    return new Date(Date.now() + 3600 * 1000);
  }
  return parser.next(new Date());
}
