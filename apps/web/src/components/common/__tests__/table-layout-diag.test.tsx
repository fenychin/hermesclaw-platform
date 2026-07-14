import { describe, it, expect } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MarkdownRenderer } from '@/components/common/markdown-renderer';

describe('诊断 children 结构', () => {
  it('打印 3 列表格的完整 outerHTML', async () => {
    const input = `| A | B | C |
| --- | --- | --- |
| 1 | 2 | 3 |`;
    const { container } = render(<MarkdownRenderer content={input} />);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    }, { timeout: 5000 });
    const table = container.querySelector('table');
    console.log('[3列 outerHTML[:600]]:', table?.outerHTML?.slice(0, 600));
    // 检查 colgroup 与 thead 出现的位置
    console.log('[3列 first 200 of table]:', table?.outerHTML?.slice(0, 200));
  });
});