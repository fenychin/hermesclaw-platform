/**
 * 交付报告内容检测器
 * —— 纯函数，用于判定 Markdown 内容是否符合"任务交付报告"特征。
 *
 * 三域归属：Hermes Control Kernel（策略判定） + 前端渲染辅助
 *
 * 设计原则：
 * 1. 后端显式打标为主：chat-handler.ts 在流结束后调用本函数，
 *    若返回 true，在 SSE 推送 { type: "contentType", contentType: "delivery-report" } 事件。
 * 2. 前端只做渲染不做猜测：前端读取 msg.contentType 决定渲染方式，不调用本函数。
 * 3. 检测规则：至少 3 个连续的 "字母+句点" 开头的二级标题（## A. / ## B. / ## C.）
 */

/** 检测是否为交付报告内容（纯函数，无副作用） */
export function isDeliveryReportContent(markdown: string): boolean {
  if (!markdown || typeof markdown !== 'string') return false;

  // 规则：匹配至少 3 个以 "## X. " 或 "# X. " 开头的字母编号二级标题
  // 支持：
  //   ## A. 本次变更目标
  //   ## B. 涉及文件
  //   ## C. 与后端契约的关系
  // 也兼容 ### A. 三级标题
  const letterHeadingRegex = /^#{1,3}\s+[A-Z]\.\s+.+$/gm;
  const matches = markdown.match(letterHeadingRegex);

  if (!matches || matches.length < 3) return false;

  // 额外校验：连续 3 个标题的字母应为递增序列（A, B, C）或（B, C, D）等
  // 避免普通长文里散落几个 A. 开头的列表项被误判
  const letters = matches.map((line) => {
    const m = line.match(/^#{1,3}\s+([A-Z])\./);
    return m ? m[1].charCodeAt(0) : 0;
  });

  let consecutiveCount = 1;
  let maxConsecutive = 1;
  for (let i = 1; i < letters.length; i++) {
    if (letters[i] === letters[i - 1] + 1) {
      consecutiveCount++;
      maxConsecutive = Math.max(maxConsecutive, consecutiveCount);
    } else {
      consecutiveCount = 1;
    }
  }

  return maxConsecutive >= 3;
}

/** 从内容中提取 diff 统计信息（如 "+494 -52"） */
export function extractDiffStats(markdown: string): { additions: number; deletions: number } | null {
  if (!markdown) return null;
  // 匹配 "+494 -52" 或 "+494 -52 行" 等
  const diffRegex = /\+(\d+)\s*[-−](\d+)/;
  const match = markdown.match(diffRegex);
  if (!match) return null;
  return {
    additions: parseInt(match[1], 10),
    deletions: parseInt(match[2], 10),
  };
}

/** 从内容中提取任务耗时（如 "Xm Ys" 或 "X 分 Y 秒"） */
export function extractDuration(markdown: string): string | null {
  if (!markdown) return null;
  // 匹配 "耗时 Xm Ys" 或 "耗时 X 分 Y 秒" 或 "耗时 Xs"
  const patterns = [
    /耗时\s*(\d+)m\s*(\d+)s/,
    /耗时\s*(\d+)\s*分\s*(\d+)\s*秒/,
    /耗时\s*(\d+)s/,
    /耗时\s*(\d+)\s*秒/,
    /duration[:\s]*(\d+)m\s*(\d+)s/i,
  ];
  for (const p of patterns) {
    const m = markdown.match(p);
    if (m) {
      if (m.length === 3) return `${m[1]}m ${m[2]}s`;
      return `${m[1]}s`;
    }
  }
  return null;
}
