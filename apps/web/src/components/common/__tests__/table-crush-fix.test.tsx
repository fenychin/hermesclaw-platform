/**
 * Markdown 表格挤压出格修复测试（v3.44.05-dev 新增）
 *
 * 修复内容（F1+F2+F3）：
 * - F1：td 移除 wrap-anywhere → 改用 break-words（避免 CJK 单字一行）
 * - F2：表格外层 div 加 min-w-0（让 flex 父容器可被压窄，触发横向滚动）
 * - F3：th/td 加 min-w-[80px]（保证列最小可读宽度）
 *
 * 红线：禁止回退到 wrap-anywhere、禁止删除 min-w-0、禁止删除 min-w-[80px]
 */

import { describe, it, expect } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MarkdownRenderer } from '@/components/common/markdown-renderer';

describe('[长期红线] 表格挤压出格修复 (v3.44.05-dev F1+F2+F3)', () => {
  // F1 验证：td 应使用 break-words（而非 wrap-anywhere）
  describe('F1：td 用 break-words 而非 wrap-anywhere', () => {
    it('F1-1：td className 不应包含 wrap-anywhere', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const td = container.querySelector('td');
      const className = td?.className ?? '';
      expect(className).not.toContain('wrap-anywhere');
    });

    it('F1-2：td className 应包含 break-words', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const td = container.querySelector('td');
      const className = td?.className ?? '';
      expect(className).toContain('break-words');
    });

    it('F1-3：td 应保留 whitespace-normal（让中文按词换行）', async () => {
      const input = `| A | B |
| --- | --- |
| 中文内容测试 | 数据 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const td = container.querySelector('td');
      const className = td?.className ?? '';
      expect(className).toContain('whitespace-normal');
    });
  });

  // F3 验证：th/td 应包含 min-w-[80px]
  describe('F3：th/td 加 min-w-[80px] 保证最小可读宽度', () => {
    it('F3-1：th className 应包含 min-w-[80px]', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const th = container.querySelector('th');
      const className = th?.className ?? '';
      expect(className).toContain('min-w-[80px]');
    });

    it('F3-2：td className 应包含 min-w-[80px]', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const td = container.querySelector('td');
      const className = td?.className ?? '';
      expect(className).toContain('min-w-[80px]');
    });
  });

  // F2 验证：表格外层 div 应包含 min-w-0
  describe('F2：表格外层 div 加 min-w-0 触发横向滚动', () => {
    it('F2-1：包含表格的 div 应包含 min-w-0', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      // 找包含 table 的最近 div
      const table = container.querySelector('table');
      const wrapper = table?.parentElement;
      expect(wrapper?.tagName).toBe('DIV');
      const className = wrapper?.className ?? '';
      expect(className).toContain('min-w-0');
    });

    it('F2-2：表格外层 div 应保留 overflow-x-auto（横向滚动）', async () => {
      const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });
      const table = container.querySelector('table');
      const wrapper = table?.parentElement;
      const className = wrapper?.className ?? '';
      expect(className).toContain('overflow-x-auto');
    });
  });

  // 集成测试：用户截图中的"热点技术方向"表（5 行 3 列）
  describe('集成：用户截图场景 - 热点技术方向表', () => {
    it('集成-1：长中文内容应能正常渲染（不被挤压变形）', async () => {
      const input = `| 技术方向 | 2023-2024阶段 | 2025年阶段 |
| --- | --- | --- |
| 语言模型/基础模型 | 规模竞赛：参数至上 | 效率与多模态：小参数模型（7B-70B）能接近大模型；长上下文处理能力为关键卖点。 |
| AI Agent | 验证：简单的代码助手 | 能力跃迁：从"单任务"到"复杂工作流准备使用、任务规划、自主学习" |`;

      const { container } = render(<MarkdownRenderer content={input} />);
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      }, { timeout: 5000 });

      // 表格应存在
      const table = container.querySelector('table');
      expect(table).not.toBeNull();

      // 表格应有 3 个 col
      const cols = container.querySelectorAll('col');
      expect(cols.length).toBe(3);

      // 外层 div 应有 min-w-0 + overflow-x-auto
      const wrapper = table?.parentElement;
      expect(wrapper?.className).toContain('min-w-0');
      expect(wrapper?.className).toContain('overflow-x-auto');

      // td 应有 break-words + min-w-[80px] + whitespace-normal
      const tds = container.querySelectorAll('td');
      expect(tds.length).toBeGreaterThan(0);
      const firstTd = tds[0];
      expect(firstTd?.className).toContain('break-words');
      expect(firstTd?.className).toContain('min-w-[80px]');
      expect(firstTd?.className).toContain('whitespace-normal');
      expect(firstTd?.className).not.toContain('wrap-anywhere');

      // 长内容应在 DOM 中（不被截断）—— 检查整个表格的文本内容
      const tableText = container.querySelector('table')?.textContent ?? '';
      expect(tableText).toContain('关键卖点');
    });
  });
});
