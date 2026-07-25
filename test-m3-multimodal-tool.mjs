/**
 * 测试 MiniMax-M3 是否允许 tool 消息后跟 user 消息（含 image_url）
 */
import * as dotenv from "dotenv";
import * as path from "path";
import * as fs from "fs";

dotenv.config({ path: path.join(process.cwd(), "apps/web/.env.local") });

const KEY = process.env.MINIMAX_API_KEY;
const URL = "https://api.minimax.chat/v1/chat/completions";

// 创建一个 1x1 黄色 PNG 的 base64
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

async function testToolThenUserWithImage() {
  console.log("=== 测试: tool 消息后跟 user 消息（含 image_url） ===\n");

  const body = {
    model: "MiniMax-M3",
    messages: [
      { role: "system", content: "你是浏览器助手。" },
      { role: "user", content: "看看当前页面" },
      {
        role: "assistant",
        content: ".",
        tool_calls: [{
          id: "call_001",
          type: "function",
          function: { name: "screenshot", arguments: "{}" },
        }],
      },
      {
        role: "tool",
        content: JSON.stringify({ ok: true, textSummary: "这是一个测试页面", url: "https://example.com", title: "测试" }),
        tool_call_id: "call_001",
      },
      {
        role: "user",
        content: [
          { type: "text", text: "以下是截图，请分析。" },
          { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_B64}`, detail: "high" } },
        ],
      },
    ],
    max_tokens: 200,
    stream: false,
    tools: [
      { type: "function", function: { name: "screenshot", description: "截图", parameters: { type: "object", properties: {} } } },
      { type: "function", function: { name: "navigate", description: "导航", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
    ],
    tool_choice: "auto",
  };

  const resp = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });

  console.log(`HTTP: ${resp.status}`);
  const text = await resp.text();
  if (resp.ok) {
    const parsed = JSON.parse(text);
    console.log("回复:", parsed.choices?.[0]?.message?.content?.slice(0, 200));
    console.log("finish_reason:", parsed.choices?.[0]?.finish_reason);
  } else {
    console.log("错误:", text.slice(0, 500));
  }
}

async function testToolContentAsArray() {
  console.log("\n=== 测试: tool 消息 content 为数组（含 image_url） ===\n");

  const body = {
    model: "MiniMax-M3",
    messages: [
      { role: "system", content: "你是浏览器助手。" },
      { role: "user", content: "看看当前页面" },
      {
        role: "assistant",
        content: ".",
        tool_calls: [{
          id: "call_002",
          type: "function",
          function: { name: "screenshot", arguments: "{}" },
        }],
      },
      {
        role: "tool",
        content: [
          { type: "text", text: JSON.stringify({ ok: true, textSummary: "这是一个测试页面" }) },
          { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_B64}`, detail: "high" } },
        ],
        tool_call_id: "call_002",
      },
    ],
    max_tokens: 200,
    stream: false,
    tools: [
      { type: "function", function: { name: "screenshot", description: "截图", parameters: { type: "object", properties: {} } } },
    ],
    tool_choice: "auto",
  };

  const resp = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });

  console.log(`HTTP: ${resp.status}`);
  const text = await resp.text();
  if (resp.ok) {
    const parsed = JSON.parse(text);
    console.log("回复:", parsed.choices?.[0]?.message?.content?.slice(0, 200));
  } else {
    console.log("错误:", text.slice(0, 500));
  }
}

async function testToolOnlyNoImage() {
  console.log("\n=== 测试: tool 消息后无 user 消息（纯文本 tool 结果） ===\n");

  const body = {
    model: "MiniMax-M3",
    messages: [
      { role: "system", content: "你是浏览器助手。" },
      { role: "user", content: "看看当前页面" },
      {
        role: "assistant",
        content: ".",
        tool_calls: [{
          id: "call_003",
          type: "function",
          function: { name: "screenshot", arguments: "{}" },
        }],
      },
      {
        role: "tool",
        content: JSON.stringify({ ok: true, textSummary: "这是一个YouTube页面，显示了一些视频推荐。页面标题是YouTube。", url: "https://youtube.com", title: "YouTube" }),
        tool_call_id: "call_003",
      },
    ],
    max_tokens: 200,
    stream: false,
    tools: [
      { type: "function", function: { name: "screenshot", description: "截图", parameters: { type: "object", properties: {} } } },
    ],
    tool_choice: "auto",
  };

  const resp = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });

  console.log(`HTTP: ${resp.status}`);
  const text = await resp.text();
  if (resp.ok) {
    const parsed = JSON.parse(text);
    console.log("回复:", parsed.choices?.[0]?.message?.content?.slice(0, 200));
  } else {
    console.log("错误:", text.slice(0, 500));
  }
}

async function main() {
  await testToolThenUserWithImage();
  await testToolContentAsArray();
  await testToolOnlyNoImage();
}

main().catch(console.error);
