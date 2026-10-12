"""P0-P3 修复验证：长回答对话 + 中划线/思考卡/流式采样"""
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

def check_del_expected(container):
    """检查 <del>/<s>/<strike> 数量与文本内容"""
    return container.evaluate(
        """() => [...document.querySelectorAll('del, s, strike')].map(d => d.textContent.slice(0, 40))"""
    )

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})

    page_errors = []
    page.on("pageerror", lambda e: page_errors.append(str(e)[:200]))

    page.goto("http://localhost:3000/workspace/chat", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)

    ta = page.locator("textarea").first
    ta.click()
    ta.fill(PROMPT)
    page.screenshot(path=f"{OUT}/02-filled.png")
    ta.press("Enter")

    # ── 流式期间采样：最长等 240s，每 3s 采一次 ──
    started = time.time()
    samples = []
    saw_thinking_grow = False
    saw_thinking_autocollapse = False
    prev_thinking_len = -1
    got_first_stream = False
    last_sample = {}

    while time.time() - started < 240:
        page.wait_for_timeout(3000)
        s = page.evaluate(
            """() => {
            const q = (sel) => document.querySelector(sel);
            const thinkingBtn = q('[data-testid="thinking-block"] button');
            const streamingBubble = q('[data-testid="streaming-trace-placeholder"], [data-testid="streaming-trace-skeleton"]');
            const cursor = document.querySelector('.streaming-tail');
            const dels = [...document.querySelectorAll('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike')];
            const lastMd = [...document.querySelectorAll('.markdown-renderer')].pop();
            return {
                thinkingPresent: !!thinkingBtn,
                thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
                thinkingSummary: thinkingBtn ? thinkingBtn.textContent.slice(0, 30) : null,
                tracePlaceholder: !!q('[data-testid="streaming-trace-placeholder"]'),
                traceSkeleton: !!q('[data-testid="streaming-trace-skeleton"]'),
                cursorActive: !!cursor,
                delCount: dels.length,
                delSamples: dels.slice(0, 4).map(d => d.textContent.slice(0, 30)),
                mdTextLen: lastMd ? lastMd.textContent.length : 0,
                sendBtnDisabled: (() => { const b = [...document.querySelectorAll('button[type="submit"], form button')]; return b.length ? b[b.length-1].disabled : null; })(),
            };
        }"""
        )
        s["t"] = round(time.time() - started, 1)
        if not got_first_stream and (s["cursorActive"] or (s["mdTextLen"] or 0) > 0):
            got_first_stream = True
            page.screenshot(path=f"{OUT}/03-streaming-start.png")
        # 思考卡增长/折叠检测
        if s["thinkingPresent"]:
            tl = s["mdTextLen"]
            if prev_thinking_len >= 0 and tl > prev_thinking_len:
                saw_thinking_grow = True
            prev_thinking_len = tl
        samples.append(s)
        last_sample = s
        # 终止条件：光标消失且消息区出现完整体（粗判：连续两次无 cursor 且 mdTextLen 稳定）
        if got_first_stream and not s["cursorActive"]:
            if samples and len(samples) >= 2 and not samples[-2]["cursorActive"]:
                break

    page.screenshot(path=f"{OUT}/04-final.png", full_page=False)

    # ── 完成后精细检查 ──
    final = page.evaluate(
        """() => {
        const lastMd = [...document.querySelectorAll('.markdown-renderer')].pop();
        const thinkingBtn = document.querySelector('[data-testid="thinking-block"] button');
        const text = lastMd ? lastMd.textContent : '';
        return {
            hasTildeRange: /7~10°C|7\\~10°C|7～10/.test(text),
            has1112: text.includes('1112'),
            delCount: [...document.querySelectorAll('.markdown-renderer del, .markdown-renderer s, .markdown-renderer strike')].length,
            tables: document.querySelectorAll('.markdown-renderer table').length,
            thinkingPresent: !!thinkingBtn,
            thinkingExpanded: thinkingBtn ? thinkingBtn.getAttribute('aria-expanded') : null,
            mdTextLen: text.length,
        };
    }"""
    )

    print("SAMPLES:", json.dumps(samples[::2], ensure_ascii=False)[:1800])
    print("LAST_SAMPLE:", json.dumps(last_sample, ensure_ascii=False))
    print("FINAL:", json.dumps(final, ensure_ascii=False))
    print("PAGE_ERRORS:", json.dumps(page_errors[:5], ensure_ascii=False))
    browser.close()
