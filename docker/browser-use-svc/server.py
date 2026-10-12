#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Browser Use Service —— LLM 全智能自主浏览器控制执行服务

HTTP API（仅容器内网）：
  POST /run          {task, cdp_url?, max_steps?}  -> {task_id}
  GET  /status/{id}  -> {status, steps[], result, screenshot, error}
  GET  /health       -> {ok: true}

实现：复用上游 browser-use（browser_use.Agent）+ langchain ChatOpenAI
- Agent 通过 CDP 连接 browser-vnc 容器内已运行的 Chromium（与用户 VNC 画面同源）
- LLM 视觉决策：每步截图 -> LLM 自主选择下一步操作 -> 连续执行直到任务完成
- 模型配置走生产 LLM 网关（默认 ZHIPU，OpenAI 兼容端点）
"""

import asyncio
import json
import os
import re
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# 任务 TTL：完成后保留 10 分钟，之后可被清理
TASK_TTL_SECONDS = 600
# 单任务最大步骤（前端可覆盖）
DEFAULT_MAX_STEPS = 20

# ---------------------------------------------------------------------------
# 任务存储（进程内，单容器单实例）
# ---------------------------------------------------------------------------
TASKS = {}  # task_id -> dict


def new_task_id() -> str:
    return uuid.uuid4().hex[:16]


# ---------------------------------------------------------------------------
# LLM 配置（复用生产 LLM 网关环境变量）
# ---------------------------------------------------------------------------
def build_llm():
    # 修复（2026-09-08）：必须用 browser-use 内置 ChatOpenAI（带 provider 属性）。
    # langchain_openai.ChatOpenAI 无 provider 属性 → Agent 构造报
    # "'ChatOpenAI' object has no attribute 'provider'"。
    try:
        from browser_use import ChatOpenAI
    except ImportError:  # 0.8 旧路径兜底
        from browser_use.llm.openai.chat import ChatOpenAI

    base_url = os.environ.get("BROWSER_USE_LLM_BASE_URL") or os.environ.get(
        "ZHIPU_BASE_URL", "https://open.bigmodel.cn/api/paas/v4"
    )
    api_key = os.environ.get("BROWSER_USE_LLM_API_KEY") or os.environ.get(
        "ZHIPU_API_KEY", ""
    )
    model = os.environ.get("BROWSER_USE_LLM_MODEL", "glm-4.6")
    # 视觉决策任务需要视觉模型；温度降低保证动作选择稳定。
    # 注意：browser-use 内置 ChatOpenAI 不接受 max_tokens 参数（2026-09-08 实测
    # "unexpected keyword argument 'max_tokens'"），max_tokens 在模型调用时由内部处理。
    return ChatOpenAI(
        model=model,
        api_key=api_key,
        base_url=base_url,
        temperature=0.1,
        add_schema_to_system_prompt=True,
        dont_force_structured_output=True,
    )


def _normalize_action_json(raw):
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*[ \t]*\n?", "", text)
        text = re.sub(r"\n?[ \t]*```\s*$", "", text).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start : end + 1])
    except Exception:
        return None
    if not isinstance(data, dict):
        return None

    def walk(obj):
        if isinstance(obj, dict):
            for key, val in list(obj.items()):
                if key in ("click_element", "click_element_by_index") and isinstance(val, dict):
                    obj["click"] = val
                    obj.pop(key)
                walk(val)
        elif isinstance(obj, list):
            for item in obj:
                walk(item)

    walk(data)

    if isinstance(data.get("action"), dict):
        data["action"] = [data["action"]]

    def fix_click(obj):
        if isinstance(obj, dict):
            click = obj.get("click")
            if isinstance(click, dict) and "element" in click and "index" not in click:
                click["index"] = click.pop("element")
            for val in obj.values():
                fix_click(val)
        elif isinstance(obj, list):
            for item in obj:
                fix_click(item)

    fix_click(data)
    return json.dumps(data, ensure_ascii=False)


def _patch_tolerant_parse(schema_cls):
    if schema_cls is None or getattr(schema_cls, "_tolerant_parse_patched", False):
        return
    original = schema_cls.model_validate_json

    def tolerant(json_data, **kwargs):
        try:
            return original(json_data, **kwargs)
        except Exception:
            fixed = _normalize_action_json(json_data)
            if fixed is None:
                raise
            return original(fixed, **kwargs)

    schema_cls.model_validate_json = staticmethod(tolerant)
    schema_cls._tolerant_parse_patched = True


def default_cdp_url() -> str:
    return os.environ.get("BROWSER_USE_CDP_URL", "http://browser-vnc:9222")


# ---------------------------------------------------------------------------
# 后台任务执行
# ---------------------------------------------------------------------------
def run_task(task_id: str, task: str, cdp_url: str, max_steps: int) -> None:
    """在独立线程中运行 browser-use Agent（asyncio 事件循环）"""
    entry = TASKS[task_id]
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        entry["status"] = "running"
        entry["started_at"] = time.time()

        from browser_use import Agent, Browser

        browser = Browser(cdp_url=cdp_url)
        llm = build_llm()
        agent = Agent(
            task=task,
            llm=llm,
            browser=browser,
            max_steps=max_steps,
            use_vision=True,
            generate_gif=False,
        )
        _patch_tolerant_parse(getattr(agent, "AgentOutput", None))

        # 步骤进度收集（browser-use 0.8+ 提供 register_action；旧版本自动降级为仅 running）
        step_counter = {"n": 0}

        def on_action(action: str, result: dict) -> None:
            step_counter["n"] += 1
            entry["steps"].append(
                {
                    "index": step_counter["n"],
                    "action": str(action)[:500],
                    "ts": time.time(),
                }
            )

        if hasattr(agent, "register_action"):
            try:
                agent.register_action(on_action)
            except Exception:
                pass

        history = loop.run_until_complete(agent.run())
        final = ""
        if history and hasattr(history, "final_result"):
            final = history.final_result() or ""
        entry["result"] = str(final)[:8000]

        # 任务完成后截一张当前页作为证据
        try:
            from browser_use import BrowserSession  # noqa: F401

            async def _shot():
                session = await browser.get_current_page()
                buf = await session.screenshot()
                return buf

            entry["screenshot"] = str(loop.run_until_complete(_shot()))[:500]
        except Exception:
            entry["screenshot"] = None

        entry["status"] = "completed"
        entry["finished_at"] = time.time()
    except Exception as exc:  # noqa: BLE001
        entry["status"] = "failed"
        entry["error"] = f"{exc}"
        entry["traceback"] = traceback.format_exc()[-2000:]
        entry["finished_at"] = time.time()
    finally:
        try:
            loop.close()
        except Exception:
            pass


def cleanup_expired() -> None:
    now = time.time()
    for tid in list(TASKS.keys()):
        entry = TASKS[tid]
        finished = entry.get("finished_at")
        if finished and now - finished > TASK_TTL_SECONDS:
            TASKS.pop(tid, None)


# ---------------------------------------------------------------------------
# HTTP Handler
# ---------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # 精简日志
        pass

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        path = self.path.split("?")[0]
        if path == "/health":
            self._json(200, {"ok": True, "tasks": len(TASKS)})
            return
        if path.startswith("/status/"):
            task_id = path[len("/status/") :]
            entry = TASKS.get(task_id)
            if not entry:
                self._json(404, {"ok": False, "error": "task not found"})
                return
            self._json(200, entry)
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):  # noqa: N802
        path = self.path.split("?")[0]
        if path != "/run":
            self._json(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")
        except Exception as exc:
            self._json(400, {"ok": False, "error": f"bad request: {exc}"})
            return

        task = (body.get("task") or "").strip()
        if not task:
            self._json(400, {"ok": False, "error": "task is required"})
            return
        if len(task) > 4000:
            self._json(400, {"ok": False, "error": "task too long (max 4000)"})

        task_id = new_task_id()
        cdp_url = body.get("cdp_url") or default_cdp_url()
        max_steps = int(body.get("max_steps") or DEFAULT_MAX_STEPS)
        max_steps = max(1, min(max_steps, 50))

        TASKS[task_id] = {
            "task_id": task_id,
            "task": task[:2000],
            "cdp_url": cdp_url,
            "max_steps": max_steps,
            "status": "queued",
            "steps": [],
            "result": None,
            "screenshot": None,
            "error": None,
            "created_at": time.time(),
            "started_at": None,
            "finished_at": None,
        }
        cleanup_expired()
        t = threading.Thread(
            target=run_task,
            args=(task_id, task, cdp_url, max_steps),
            daemon=True,
            name=f"browser-use-{task_id}",
        )
        t.start()
        self._json(202, {"ok": True, "task_id": task_id})


def main() -> None:
    host = os.environ.get("BROWSER_USE_SVC_HOST", "0.0.0.0")
    port = int(os.environ.get("BROWSER_USE_SVC_PORT", "8101"))
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"[browser-use-svc] listening on {host}:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
