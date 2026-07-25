/**
 * MiniMax-M3 流式 tool_calls 解析测试（临时脚本）
 */
import * as dotenv from "dotenv";
import * as path from "path";

dotenv.config({ path: path.join(process.cwd(), "apps/web/.env.local") });

const KEY = process.env.MINIMAX_API_KEY;
const URL = "https://api.minimax.chat/v1/chat/completions";

const SYS = `== 右侧动态浏览器工具（可用）==
当前对话右侧已打开一个真实的 Chromium 浏览器会话。
1. screenshot(): 获取当前页面的文本快照。当需要查看页面当前内容时使用。
2. extract_text(): 提取当前页面的完整纯文本内容。
3. navigate(url): 导航到指定 URL。

使用规则：当用户要求查看页面内容时，必须调用 screenshot 或 extract_text 工具。`;

const TOOLS = [
  { type: "function", function: { name: "screenshot", description: "获取浏览器当前页面的文本快照", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "extract_text", description: "提取当前页面的完整纯文本", parameters: { type: "object", properties: { maxChars: { type: "number" } } } } },
  { type: "function", function: { name: "navigate", description: "导航到指定 URL", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
];

async function main() {
  console.log("=== MiniMax-M3 流式 tool_calls 测试 ===\n");

  const resp = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: "MiniMax-M3",
      messages: [
        { role: "system", content: SYS },
        { role: "user", content: "分析当前浏览器中博主的内容特点" },
      ],
      max_tokens: 500,
      stream: true,
      tools: TOOLS,
      tool_choice: "auto",
    }),
  });

  console.log(`HTTP: ${resp.status}\n`);
  if (!resp.ok) { console.log(await resp.text()); return; }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let textContent = "";
  let toolCallChunks = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data: ")) continue;
      const d = t.slice(6);
      if (d === "[DONE]") continue;
      try {
        const p = JSON.parse(d);
        const delta = p.choices?.[0]?.delta;
        if (delta) {
          if (delta.content) textContent += delta.content;
          if (delta.tool_calls) {
            toolCallChunks.push(delta.tool_calls);
          }
        }
        // 打印 finish_reason
        const fr = p.choices?.[0]?.finish_reason;
        if (fr) console.log(`finish_reason: ${fr}`);
      } catch {}
    }
  }

  console.log(`\n文本内容: ${textContent.slice(0, 500)}`);
  console.log(`\ntool_calls 分片数: ${toolCallChunks.length}`);
  if (toolCallChunks.length > 0) {
    console.log("tool_calls 原始分片:");
    toolCallChunks.forEach((tc, i) => console.log(`  [${i}] ${JSON.stringify(tc)}`));
  }
}

main().catch(console.error);
