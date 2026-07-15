/**
 * Markdown 表格排版测试（v3.44.04-dev 新增）
 *
 * 列数策略：通过 markdown 源预提取列数 → 同步渲染时按 col 数设置 colgroup
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MarkdownRenderer } from '@/components/common/markdown-renderer';

beforeEach(() => {});

describe('Markdown table 列宽策略（v3.44.04-dev）', () => {
  it('4 列表格：第一列宽 16%、后三列各 28%', async () => {
    const input = `| 平台 | 推荐机制特点 | 冷启动策略 | 流量分配倾向 |
| --- | --- | --- | --- |
| 抖音 | 强算法 | 流量池 | 头部曝光 |
| 快手 | 公平普惠 | 粉丝同城 | 关系权重 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const cols = container.querySelectorAll('col');
    expect(cols.length).toBe(4);
    expect((cols[0] as HTMLElement).style.width).toBe('16%');
    expect((cols[1] as HTMLElement).style.width).toBe('28%');
    expect((cols[2] as HTMLElement).style.width).toBe('28%');
    expect((cols[3] as HTMLElement).style.width).toBe('28%');
  });

  it('3 列表格：第一列 20%、后两列各 40%', async () => {
    const input = `| 平台 | 推荐机制 | 流量分配 |
| --- | --- | --- |
| 抖音 | 强算法 | 头部曝光 |
| 快手 | 公平普惠 | 关系权重 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const cols = container.querySelectorAll('col');
    expect(cols.length).toBe(3);
    expect((cols[0] as HTMLElement).style.width).toBe('20%');
    expect((cols[1] as HTMLElement).style.width).toBe('40%');
    expect((cols[2] as HTMLElement).style.width).toBe('40%');
  });

  it('2 列表格：各 50%', async () => {
    const input = `| 名称 | 值 |
| --- | --- |
| A | 1 |
| B | 2 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const cols = container.querySelectorAll('col');
    expect(cols.length).toBe(2);
    expect((cols[0] as HTMLElement).style.width).toBe('50%');
    expect((cols[1] as HTMLElement).style.width).toBe('50%');
  });

  it('5 列表格：第一列 15%、其余平均', async () => {
    const input = `| A | B | C | D | E |
| --- | --- | --- | --- | --- |
| 1 | 2 | 3 | 4 | 5 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const cols = container.querySelectorAll('col');
    expect(cols.length).toBe(5);
    expect((cols[0] as HTMLElement).style.width).toBe('15%');
    for (let i = 1; i < 5; i++) {
      expect((cols[i] as HTMLElement).style.width).toBe('21.25%');
    }
  });
});

describe('Markdown table 表格边界（v3.44.04-dev 关键修复）', () => {
  it('"核心规律"渲染为独立 <p>，不在 <td> 内', async () => {
    const input = `| 平台 | 推荐机制特点 |
| --- | --- |
| 抖音 | 强算法驱动 |
| 快手 | 公平普惠 |

核心规律：推荐机制是平台价值观的体现。`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    const tds = table!.querySelectorAll('td');
    for (const td of Array.from(tds)) {
      expect(td.textContent).not.toContain('核心规律');
    }

    const allParagraphs = container.querySelectorAll('p');
    const conclusionP = Array.from(allParagraphs).find(
      (p) => p.textContent && p.textContent.includes('核心规律'),
    );
    expect(conclusionP).toBeDefined();
  });

  it('表格后含 | 的普通段落不被吞入表格', async () => {
    const input = `| 平台 | 特点 |
| --- | --- |
| 抖音 | 算法 |
结论：抖音相信内容为王，| 快手相信关系即流量。`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    const tds = table!.querySelectorAll('td');
    for (const td of Array.from(tds)) {
      expect(td.textContent).not.toContain('结论');
    }

    const conclusionP = Array.from(container.querySelectorAll('p')).find(
      (p) => p.textContent && p.textContent.includes('结论'),
    );
    expect(conclusionP).toBeDefined();
  });

  it('代码块内 | 不被识别为表格行', async () => {
    const input = `## 代码示例

\`\`\`
| a | b |
| c | d |
\`\`\`

后续段落`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('pre')).not.toBeNull();
    }, { timeout: 5000 });

    const pre = container.querySelector('pre');
    expect(pre!.textContent).toContain('| a | b |');

    const ps = container.querySelectorAll('p');
    const afterP = Array.from(ps).find(
      (p) => p.textContent && p.textContent.includes('后续段落'),
    );
    expect(afterP).toBeDefined();
  });
});

describe('Markdown table 单元格排版', () => {
  it('td 应用 break-words + whitespace-normal + leading-6 + align-top + min-w-[80px] (v3.44.05-dev)', async () => {
    const input = `| 名称 | 长 URL |
| --- | --- |
| A | https://very-long-domain-name.example.com/very/long/path?with=query&params=many |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const td = container.querySelector('td');
    expect(td).not.toBeNull();
    const classes = td!.className;
    // v3.44.05-dev F1：wrap-anywhere → break-words（避免 CJK 单字一行）
    expect(classes).toContain('whitespace-normal');
    expect(classes).toContain('break-words');
    expect(classes).toContain('leading-6');
    expect(classes).toContain('align-top');
    // v3.44.05-dev F3：加 min-w-[80px]
    expect(classes).toContain('min-w-[80px]');
    // 反向断言：禁止回退到 wrap-anywhere
    expect(classes).not.toContain('wrap-anywhere');
  });

  it('th 应用 whitespace-normal + align-middle', async () => {
    const input = `| 平台 | 特点 |
| --- | --- |
| 抖音 | 算法 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const th = container.querySelector('th');
    expect(th).not.toBeNull();
    const classes = th!.className;
    expect(classes).toContain('whitespace-normal');
    expect(classes).toContain('align-middle');
  });
});

describe('Markdown table 容器布局（移动端降级）', () => {
  it('table 外层 div 有 overflow-x-auto + max-w-full', async () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const wrapper = container.querySelector('table')!.parentElement!;
    const classes = wrapper.className;
    expect(classes).toContain('overflow-x-auto');
    expect(classes).toContain('max-w-full');
  });

  it('table 本身有 min-w-[720px] + table-fixed', async () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    const classes = table!.className;
    expect(classes).toContain('table-fixed');
    expect(classes).toMatch(/min-w-\[720px\]|min-w-180/);
  });

  it('table 与外层 div 不导致整个页面 body 横滚', async () => {
    const input = `| 长内容列 1 | 长内容列 2 | 长内容列 3 | 长内容列 4 |
| --- | --- | --- | --- |
| 内容内容内容内容内容内容内容 | 内容内容内容内容内容内容 | 内容内容内容内容 | 内容内容内容 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const wrapper = container.querySelector('table')!.parentElement!;
    expect(wrapper.className).toContain('max-w-full');
  });
});

describe('Markdown table 流式输出', () => {
  it('半截表格（仅 header + separator）渲染但不丢字符', async () => {
    const input = `## 对比

| 平台 | 抖音 |
|------|------|
| 时间 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('h2')).not.toBeNull();
    }, { timeout: 5000 });

    const text = container.textContent || '';
    expect(text).not.toContain('## ');
    expect(text).not.toContain('---');
  });

  it('半截表格 + trailing prose 独立保留', async () => {
    const input = `| A | B |
| --- | --- |
后续段落：含 | 符号`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    const tds = table!.querySelectorAll('td');
    for (const td of Array.from(tds)) {
      expect(td.textContent).not.toContain('后续段落');
    }

    const ps = container.querySelectorAll('p');
    const found = Array.from(ps).find(
      (p) => p.textContent && p.textContent.includes('后续段落'),
    );
    expect(found).toBeDefined();
  });

  it('完整 GFM 表格正常渲染', async () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |
| 3 | 4 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    expect(table!.querySelectorAll('tbody tr').length).toBe(2);
  });

  it('压缩成单行的表格正确重建', async () => {
    const compressed =
      '| 平台 | 推荐机制特点 | 冷启动策略 | 流量分配倾向 | 抖音 | 强算法驱动 | 新内容有初始流量池 | 头部约200-500曝光 | 快手 | 公平普惠算法 | 内容基于粉丝 | 粉丝关系权重大 |';

    const { container } = render(<MarkdownRenderer content={compressed} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    expect(table!.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Markdown table 主题兼容', () => {
  it('thead 有 bg-sidebar 类', async () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const thead = container.querySelector('thead');
    expect(thead!.className).toContain('bg-sidebar');
  });

  it('tr 有 even:bg-accent/20 hover:bg-accent/40', async () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |
| 3 | 4 |`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const trs = container.querySelectorAll('tbody tr');
    expect(trs.length).toBe(2);
    for (const tr of Array.from(trs)) {
      expect(tr.className).toContain('hover:bg-accent/40');
    }
  });
});

describe('完整复现：截图所示 4 列对比表 + 核心规律', () => {
  it('完整管线渲染：表格列宽正确 + 核心规律独立', async () => {
    const input = `| 平台 | 推荐机制特点 | 冷启动策略 | 流量分配倾向 |
| --- | --- | --- | --- |
| 抖音/TikTok | 强算法驱动 | 新内容有初始流量池 | 头部约200-500曝光 |
| 快手 | 公平普惠算法 | 内容基于粉丝 | 粉丝关系权重大 |
| YouTube Shorts | 长视频推荐协同 | Shorts Feed 单独推荐 | 倾向完播 |
| Instagram Reels | 基于社交网络信号 | 新 Reels 可获得非粉丝推荐 | 好友推荐 |

核心规律：推荐机制是平台价值观的体现。`;

    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector('table');
    const cols = container.querySelectorAll('col');
    expect(cols.length).toBe(4);
    expect((cols[0] as HTMLElement).style.width).toBe('16%');

    expect(table!.querySelectorAll('tbody tr').length).toBe(4);

    for (const td of Array.from(table!.querySelectorAll('td'))) {
      expect(td.textContent).not.toContain('核心规律');
    }

    const conclusionP = Array.from(container.querySelectorAll('p')).find(
      (p) => p.textContent && p.textContent.includes('核心规律'),
    );
    expect(conclusionP).toBeDefined();
  });
});