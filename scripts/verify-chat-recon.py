"""P0-P3 修复验证：/workspace/chat 长回答对话探测脚本（侦察阶段）"""
import json
import sys
from playwright.sync_api import sync_playwright

OUT = "/tmp/chat-verify"

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})

    console_msgs = []
    page.on("console", lambda m: console_msgs.append(f"[{m.type}] {m.text[:200]}"))
    page.on("pageerror", lambda e: console_msgs.append(f"[pageerror] {str(e)[:300]}"))

    page.goto("http://localhost:3000/workspace/chat", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(6000)
    page.screenshot(path=f"{OUT}/01-initial.png", full_page=False)

    # 侦察：输入框与按钮
    recon = page.evaluate(
        """() => {
        const editors = [...document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')];
        const buttons = [...document.querySelectorAll('button')].slice(0, 25).map(b => ({
            text: (b.textContent || '').trim().slice(0, 30),
            type: b.getAttribute('type'),
            disabled: b.disabled,
        }));
        return {
            url: location.href,
            editors: editors.map(e => ({ tag: e.tagName, placeholder: e.getAttribute('placeholder') || '', cls: (e.className||'').slice(0,80) })),
            buttons,
            bodyHasError: document.body.innerText.includes('Application error') || document.body.innerText.includes('500'),
        };
    }"""
    )
    print("RECON:", json.dumps(recon, ensure_ascii=False, indent=1)[:2500])
    print("CONSOLE_TAIL:", json.dumps(console_msgs[-8:], ensure_ascii=False))
    browser.close()
