// 验证新原稿中的表格处理
import { normalizeMarkdown } from '../../src/lib/normalize-markdown';

// 表格1：6列单行压缩表格（有分隔行）
const table1 = `| 年份 | 全球活跃AI企业（万家） | 年新增融资企业数（个） | 平均融资额（万美元/笔） | 关键特点 | 数据来源 | |------------------------------|------------------------|--------------------------|------------------------------------------|--------------------------| | 202 | 2.5 | 4,200 | 1,800 | 大量生成式AI应用层初创冒出，门槛降低 | CB Insights, Crunchbase | | 2024 | 3.2 | 5,800 | 2,450 | 多模态、AI Agent、AI安全赛道企业增加 | PitchBook, 公开工商数据 | | 202 | 4.5 |7,500 | 3,100 | 具身智能、AI4Science企业数量翻倍 | IT桔子、公开报道 |`;

// 表格2：3列纯空格分隔表格（无 |，用 ──── 分隔行）
const table2 = `技术方向        融资占比   代表性事件/公司───────────────────────────────────────────生成式AI         38%       OpenAI $1500亿, Anthropic, Mistral, 国内大模型六小龙AI芯片/算力      22%       NVIDIA H200/B200, Groq, Cerebras, 各国主权算力基金自动驾驶/具身 18%       Tesla Optimus, Figure, 宇树科技, WayveAI Agent/自动化   10%       AutoGPT, Cognition Devin, Salesforce EinsteinAI安全/对齐       5%        Anthropic长上下文安全, 各国AI治理投入其他(机器人、医疗AI等) 7%    Da Vinci手术机器人, AI蛋白质预测`;

console.log('=== 表格1：6列单行压缩表格 ===');
const result1 = normalizeMarkdown(table1);
const lines1 = result1.split('\n').filter(l => l.trim().startsWith('|'));
console.log(`表格行数: ${lines1.length}`);
console.log('输出:');
console.log(result1);
console.log();

console.log('=== 表格2：纯空格分隔表格 ===');
const result2 = normalizeMarkdown(table2);
console.log('输出:');
console.log(result2);
console.log();

// 检查表格2是否包含 ────
const hasLine = table2.includes('────');
console.log(`表格2包含 ────: ${hasLine}`);
console.log(`表格2包含 |: ${table2.includes('|')}`);
