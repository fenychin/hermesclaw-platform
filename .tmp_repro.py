#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Temp reproduction: deep research -> continue chat -> check DB persistence."""
import re, sys, time
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3000"
TAG = "zzrepro7712"
TOPIC = f"深度研究 关于2026年美国智能家居行业进入策略 {TAG}"
FOLLOWUP = f"请把上面结论总结成三条要点 {TAG}"

def log(*a):
    print("[repro]", *a, flush=True)

def visible(page, text, timeout=20000):
    page.wait_for_selector(f"text={text}", timeout=timeout)

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.set_default_timeout(30000)
    logs = []
    page.on("console", lambda m: logs.append(f"[{m.type}] {m.text[:300]}"))
    page.on("requestfailed", lambda r: logs.append(f"[REQFAIL] {r.url[:200]} {r.failure}"))

    # 1) login
    page.goto(f"{BASE}/login", wait_until="networkidle")
    try:
        page.fill('input[placeholder="邮箱或手机号"]', "admin@hermesclaw.ai", timeout=15000)
        page.fill('input[placeholder*="••"]', "Orrix@123456")
    except Exception as e:
        log("login fill error", e)
        page.screenshot(path=".tmp_shot_login.png", full_page=True)
        raise
    page.get_by_role("button", name=re.compile(r"登\s*录")).click()
    page.wait_for_url(re.compile(r"/(workspace|new|projects)"), timeout=20000)
    log("logged in ->", page.url)
    time.sleep(2)

    # 2) go to chat workspace
    page.goto(f"{BASE}/workspace/chat", wait_until="networkidle")
    page.wait_for_selector("textarea", timeout=20000)
    tb = page.locator("textarea").first
    tb.fill(TOPIC)
    time.sleep(0.4)
    tb.press("Enter")
    log("submitted deep research topic")

    # 3) wait clarify card then skip to plan
    visible(page, "跳过盘问", 40000)
    log("clarify card shown")
    time.sleep(3)
    page.get_by_role("button", name="跳过盘问").first.click()
    log("clicked skip clarify")

    # 4) plan -> start research
    visible(page, "开始研究", 60000)
    log("plan ready")
    page.get_by_role("button", name="开始研究").first.click()
    log("clicked start research")

    # 5) wait until report ready card appears (research done + mirror pushed)
    try:
        visible(page, "研究报告已就绪", 600000)
        log("research thinking panel completed (report ready)")
    except Exception as e:
        log("report-ready not seen; dumping page text tail")
        txt = page.inner_text("body")
        log(txt[-1500:])
        raise

    # wait for mirror message containing the report card in conversation
    try:
        page.wait_for_selector('text=📄', timeout=60000)
        log("mirror report message visible in conversation")
    except Exception as e:
        log("mirror report bubble not found (may still be pushed); continue")
    time.sleep(5)

    # 6) continue chatting
    tb2 = page.locator("textarea").first
    tb2.fill(FOLLOWUP)
    time.sleep(0.4)
    tb2.press("Enter")
    log("sent follow-up")

    # wait for a (reasonably) small assistant answer to appear: wait for textarea re-enabled + a bit
    time.sleep(60)
    log("follow-up answered (waited 60s)")

    with open(".tmp_repro_console.log", "w") as f:
        f.write("\n".join(logs[-400:]))
    browser.close()

print("DONE")
