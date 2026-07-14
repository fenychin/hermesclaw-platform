import { describe, it, expect } from 'vitest';
import { normalizeMarkdown } from '@/lib/normalize-markdown';
import { repairMarkdownTables, validateTableIntegrity } from '@/lib/markdown-table-repair';
import { splitMarkdownIntoBlocks } from '@/lib/markdown/split-markdown-into-blocks';

describe('追踪 trailing prose 链路', () => {
  it('诊断：每一步的中间产物', () => {
    const input = `| 平台 | 推荐机制特点 |
| --- | --- |
| 抖音 | 强算法驱动 |

核心规律：推荐机制是平台价值观的体现——抖音相信内容为王，| 快手相信关系即流量。`;

    const n = normalizeMarkdown(input);
    const nLines = n.split('\n');
    console.log('[1] normalizeMarkdown lines.length:', nLines.length);
    nLines.forEach((l, i) => console.log(`  [1] lines[${i}] = ${JSON.stringify(l)}`));

    const r = repairMarkdownTables(n);
    const rLines = r.split('\n');
    console.log('[2] repairMarkdownTables lines.length:', rLines.length);
    rLines.forEach((l, i) => console.log(`  [2] lines[${i}] = ${JSON.stringify(l)}`));

    const v = validateTableIntegrity(r);
    const vLines = v.split('\n');
    console.log('[3] validateTableIntegrity lines.length:', vLines.length);
    vLines.forEach((l, i) => console.log(`  [3] lines[${i}] = ${JSON.stringify(l)}`));
    console.log('[3] 字符级:');
    for (let i = 0; i < v.length; i++) {
      const c = v[i];
      const code = c.charCodeAt(0);
      console.log(`  char[${i}] = ${JSON.stringify(c)} (code=${code})`);
    }
  });
});