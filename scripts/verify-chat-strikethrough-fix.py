"""中划线修复端到端验证：
① 全程 400ms 采样 <del>/<s>/<strike>（流式 + 思考展开态）
② 完成态展开思考卡后复查 del（思考内容走 neutralizeStrayTildes）
③ 顺带捕获 console error（预期仍见 guest workspace 500，环境问题、与本修复无关）
判定：DEL_FRAMES 为空 = 修复生效
"""
import json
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
  const qa = (s) => [...document.querySelectorAll(s)];
  const thinkingBtn = document.querySelector('[data-testid="thinking-block"] button');
  const dels = qa('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike');
  return {
    streamingContent: !!document.querySelector('[data-testid="streaming-content"]'),
    thinkingPresent: !!thinkingBtn,
    thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
    delCount: dels.length,
    delSamples: dels.slice(0, 3).map(d => d.textContent.slice(0, 80)),
    aiMessageCount: qa('[data-testid="ai-message-content"]').length,
    bodyHasLiteralTilde: /\\\\~\\\\~/.test(document.body.innerText),
  };
}"""

JS_FINAL = """() => {
  const qa = (s) => [...document.querySelectorAll(s)];
  const fullText = qa('[data-testid="ai-message-content"]').map(e => e.textContent).join('\\n');
  const thinkingBtn = document.querySelector('[data-testid="thinking-block"] button');
  return {
    thinkingPresent: !!thinkingBtn,
    thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
    delCount: qa('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike').length,
    delSamples: qa('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike').slice(0, 3).map(d => d.textContent.slice(0, 80)),
    hasTildeRange: /7~10|7～10/.test(fullText),
    has1112: fullText.includes('1112'),
    tables: qa('.markdown-renderer table').length,
    fullTextLen: fullText.length,
    toasts: qa('[data-sonner-toast]').map(t => t.textContent.slice(0, 100)),
  };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})

    console_errors = []
    page.on("console", lambda m: console_errors.append((m.text or "")[:300]) if m.type == "error" else None)

    page.goto("http://localhost:3000/workspace/chat", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)

    ta = page.locator("textarea").first
    ta.click()
    ta.fill(PROMPT)
    ta.press("Enter")

    started = time.time()
    samples = []
    del_frames = []
    expanded_del_frames = []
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
            page.screenshot(path=f"{OUT}/fix-del-frame.png")
        if stream_seen and completion_t is None and not s["streamingContent"] and s["aiMessageCount"] > 0:
            completion_t = s["t"]
            break

    page.wait_for_timeout(2500)

    # 完成态：展开思考卡（若存在且折叠）后复查删除线
    thinking_btn = page.locator('[data-testid="thinking-block"] button').first
    if thinking_btn.count() > 0:
        try:
            if thinking_btn.get_attribute("aria-expanded") == "false":
                thinking_btn.click(timeout=3000)
                page.wait_for_timeout(800)
        except Exception:
            pass
    page.screenshot(path=f"{OUT}/fix-final.png")
    final = page.evaluate(JS_FINAL)
    if final.get("thinkingExpanded") == "true" and final.get("delCount", 0) > 0:
        expanded_del_frames.append(final)
        page.screenshot(path=f"{OUT}/fix-final-del.png")

    print("SAMPLE_COUNT:", len(samples))
    print("DEL_FRAMES:", json.dumps(del_frames[:20], ensure_ascii=False))
    print("EXPANDED_DEL_FRAMES:", json.dumps(expanded_del_frames, ensure_ascii=False))
    print("COMPLETION_T:", completion_t)
    print("LAST_SAMPLE:", json.dumps(samples[-1] if samples else {}, ensure_ascii=False))
    print("FINAL:", json.dumps(final, ensure_ascii=False)[:1200])
    print("CONSOLE_ERRORS:", json.dumps(console_errors[:10], ensure_ascii=False)[:1600])
    browser.close()
