"""最终审计：
① 流式首帧删除线捕获（400ms 快速采样 + 首个 del 帧截图）
② SSE 原始流落盘（供离线重放定位根因）
③ 完成态 DOM 结构（逐 markdown-renderer dump，解释 mdTextLen 骤降与思考卡消失）
④ console error 捕获（解释 dev overlay "1 Issue"）
⑤ toast 文本捕获（解释「对话保存失败」）
⑥ dev overlay Issue 内容提取
"""
import json
import re
import time
from playwright.sync_api import sync_playwright

OUT = "/tmp/chat-verify"
PROMPT = (
    "请详细介绍欧洲夏季商务出行的注意事项，写一篇尽可能详细的长文。"
    "必须包含：1) 夏令时导致的时差说明（例如夏令时为1112个小时的差异，两地温差约 7~10°C，"
    "酒店价格约 ~5% 上浮）；2) 至少 6 个注意事项段落，每个段落 3-5 句话；"
    "3) 一个 5 行以上的表格对比柏林/巴黎/米兰三地 7~9 月的气温与降水。"
    "注意：文中出现的 7~10°C、1112 这类数字范围请正常书写。"
)

JS_SAMPLE = """() => {
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const thinkingBtn = q('[data-testid="thinking-block"] button');
  const dels = qa('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike');
  const mds = qa('.markdown-renderer');
  const lastMd = mds[mds.length - 1];
  return {
    streamingContent: !!q('[data-testid="streaming-content"]'),
    thinkingHint: !!q('[data-testid="streaming-thinking-hint"]'),
    tracePlaceholder: !!q('[data-testid="streaming-trace-placeholder"]'),
    traceSkeleton: !!q('[data-testid="streaming-trace-skeleton"]'),
    cursorActive: !!q('.streaming-tail'),
    aiMessageCount: qa('[data-testid="ai-message-content"]').length,
    thinkingPresent: !!thinkingBtn,
    thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
    thinkingSummary: thinkingBtn ? thinkingBtn.textContent.slice(0, 24) : null,
    delCount: dels.length,
    delSamples: dels.slice(0, 3).map(d => d.textContent.slice(0, 60)),
    mdRendererCount: mds.length,
    mdTextLen: lastMd ? lastMd.textContent.length : 0,
  };
}"""

JS_FINAL = """() => {
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const tidOf = (el) => { const n = el.closest('[data-testid]'); return n ? n.getAttribute('data-testid') : null; };
  const renderers = qa('.markdown-renderer').map(el => ({
    len: el.textContent.length,
    head: el.textContent.slice(0, 70),
    testid: tidOf(el),
    inReasoning: !!el.closest('[data-testid="ai-message-reasoning"]'),
  }));
  const thinkingBtn = q('[data-testid="thinking-block"] button');
  const collapsed = qa('button[aria-expanded="false"]').map(b => ({
    text: b.textContent.replace(/\\s+/g, ' ').slice(0, 44),
    testid: tidOf(b),
  })).filter(x => x.text).slice(0, 12);
  const lastMd = qa('.markdown-renderer')[qa('.markdown-renderer').length - 1];
  const text = lastMd ? lastMd.textContent : '';
  const fullText = qa('[data-testid="ai-message-content"]').map(e => e.textContent).join('\\n---\\n');
  return {
    renderers,
    thinkingPresent: !!thinkingBtn,
    thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
    collapsed,
    toasts: qa('[data-sonner-toast]').map(t => t.textContent.slice(0, 140)),
    hasTildeRange: /7~10°C|7～10/.test(fullText),
    has1112: fullText.includes('1112'),
    delCount: qa('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike').length,
    tables: qa('.markdown-renderer table').length,
    mdTextLen: text.length,
    fullTextLen: fullText.length,
    aiMessageCount: qa('[data-testid="ai-message-content"]').length,
    reasoningPanel: !!q('[data-testid="ai-message-reasoning"]'),
  };
}"""

JS_SHADOW = """() => {
  const portal = document.querySelector('nextjs-portal');
  const root = portal && portal.shadowRoot;
  if (!root) return null;
  const txt = root.textContent || '';
  return txt.replace(/\\s+/g, ' ').slice(0, 1500);
}"""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})

    console_errors = []
    console_usechat = []
    page_errors = []
    sse = []

    def on_console(m):
        t = m.text or ""
        if m.type == "error":
            console_errors.append(t[:400])
        if "[useChat]" in t:
            console_usechat.append(t[:400])

    page.on("console", on_console)
    page.on("pageerror", lambda e: page_errors.append(str(e)[:300]))

    def on_response(resp):
        try:
            url = resp.url
            ct = resp.headers.get("content-type", "")
            if "text/event-stream" in ct or ("/api/chat" in url and resp.request.method == "POST"):
                sse.append((url, resp))
        except Exception:
            pass

    page.on("response", on_response)

    page.goto("http://localhost:3000/workspace/chat", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)

    ta = page.locator("textarea").first
    ta.click()
    ta.fill(PROMPT)
    ta.press("Enter")

    started = time.time()
    samples = []
    del_frames = []
    del_shot_done = False
    stream_seen = False
    completion_t = None

    while time.time() - started < 300:
        page.wait_for_timeout(400)
        try:
            s = page.evaluate(JS_SAMPLE)
        except Exception as e:
            print("EVAL_ERR:", str(e)[:120])
            break
        s["t"] = round(time.time() - started, 1)
        if s["streamingContent"]:
            stream_seen = True
        samples.append(s)
        if s["delCount"] > 0:
            del_frames.append(s)
            if not del_shot_done:
                del_shot_done = True
                page.screenshot(path=f"{OUT}/audit-del-frame.png")
        # 完成判定：曾出现过流式内容，现已消失，且存在完成态消息
        if stream_seen and completion_t is None and not s["streamingContent"] and s["aiMessageCount"] > 0:
            completion_t = s["t"]
            break

    page.wait_for_timeout(2500)  # 等 toast / 折叠动画稳定
    page.screenshot(path=f"{OUT}/audit-final.png")
    final = page.evaluate(JS_FINAL)

    # dev overlay：点开 Issue 面板提取文本（尽力而为）
    shadow_txt = page.evaluate(JS_SHADOW)
    issue_txt = None
    try:
        badge = page.locator("nextjs-portal [data-nextjs-dev-tools-button], nextjs-portal button").first
        if badge.count() > 0:
            badge.click(timeout=3000)
            page.wait_for_timeout(1500)
            issue_txt = page.evaluate(JS_SHADOW)
            page.screenshot(path=f"{OUT}/audit-issue-panel.png")
    except Exception as e:
        issue_txt = f"(click failed: {str(e)[:100]})"

    # SSE 原始流落盘
    sse_files = []
    for i, (url, resp) in enumerate(sse[-4:]):
        try:
            body = resp.text()
        except Exception as e:
            body = f"(body unavailable: {str(e)[:100]})"
        path = f"{OUT}/audit-sse-{i}.txt"
        with open(path, "w") as f:
            f.write(f"URL: {url}\n\n{body}")
        sse_files.append((path, len(body)))

    print("DEL_FRAMES:", json.dumps(del_frames[:20], ensure_ascii=False))
    key_samples = [s for s in samples if s["delCount"] > 0][:6] or samples[:3]
    print("KEY_SAMPLES:", json.dumps(key_samples, ensure_ascii=False)[:1200])
    print("LAST_SAMPLE:", json.dumps(samples[-1] if samples else {}, ensure_ascii=False))
    print("COMPLETION_T:", completion_t)
    print("FINAL:", json.dumps(final, ensure_ascii=False)[:2600])
    print("SHADOW_BEFORE_CLICK:", (shadow_txt or "")[:300])
    print("ISSUE_PANEL:", (issue_txt or "")[:1200])
    print("SSE_FILES:", json.dumps(sse_files))
    print("CONSOLE_ERRORS:", json.dumps(console_errors[:12], ensure_ascii=False)[:2000])
    print("USECHAT_LOGS:", json.dumps(console_usechat[:8], ensure_ascii=False)[:1200])
    print("PAGE_ERRORS:", json.dumps(page_errors[:5], ensure_ascii=False))
    browser.close()
