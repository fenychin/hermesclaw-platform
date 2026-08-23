"""
图像识别（OCR）子服务 —— RapidOCR 实现。

定位：LLM 前置的图像识别插件层（OpenClaw 执行域 sidecar）
- 对话中用户上传的图片先经本服务提取文字，再注入 LLM 上下文
- 纯本地 CPU 推理（ONNX Runtime），无外部网络调用，数据不出服务器

端点：
- GET  /health     健康检查（含引擎就绪状态）
- POST /recognize  图片文字识别（JSON base64 或 multipart 文件二选一）

安全设计：
- 单图体积上限（默认 10MB）
- 可选 Bearer Token 鉴权（VISION_OCR_TOKEN，内网部署可不设）
- 仅接受常见图片 MIME
- 大图长边超限自动等比缩放，防 CPU 被拖垮
"""

import base64
import io
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from loguru import logger
from PIL import Image
from pydantic import BaseModel

from config import CONFIG

# ── 全局引擎句柄（lifespan 中初始化）──
_engine = None
_engine_error: Optional[str] = None

ALLOWED_MIME = {
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/bmp",
}


def _load_engine():
    """加载 RapidOCR 引擎（启动时调用一次）。"""
    global _engine, _engine_error
    try:
        from rapidocr import RapidOCR

        if CONFIG.langs:
            logger.info(f"OCR 语言配置: {CONFIG.langs}")
        # rapidocr 3.x 默认构造会把 PosixPath 传入 omegaconf 导致
        # UnsupportedValueType 崩溃（上游 bug），显式传 str 路径规避
        import pathlib

        model_dir = pathlib.Path.home() / ".cache" / "rapidocr"
        params: dict = {"Global.model_root_dir": str(model_dir)}

        # 模型档位（tiny=最快 ~0.7s/图；small 默认但 CPU 上 ~3.3s）
        try:
            from rapidocr.utils.typings import ModelType

            mt = ModelType[CONFIG.model_type.upper()]
            params["Det.model_type"] = mt
            params["Rec.model_type"] = mt
            logger.info(f"OCR 模型档位: {mt.value}")
        except (ImportError, KeyError) as exc:
            logger.warning(f"模型档位 {CONFIG.model_type} 不可用，使用引擎默认: {exc}")

        _engine = RapidOCR(params=params)
        logger.info("RapidOCR 引擎加载完成")
    except Exception as exc:  # noqa: BLE001
        _engine_error = f"{type(exc).__name__}: {exc}"
        logger.error(f"RapidOCR 引擎加载失败: {_engine_error}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    _load_engine()
    yield
    global _engine
    _engine = None


app = FastAPI(title="HermesClaw Vision OCR Service", version="0.1.0", lifespan=lifespan)


class RecognizeRequest(BaseModel):
    """base64 方式识别请求。"""

    image_base64: str
    filename: Optional[str] = None


class OcrBlock(BaseModel):
    text: str
    score: float
    box: list[list[int]]


class RecognizeData(BaseModel):
    text: str
    blocks: list[OcrBlock]
    elapsed_ms: int
    image_size: list[int]
    mode: str = "rapidocr-local"


class RecognizeResponse(BaseModel):
    ok: bool
    data: Optional[RecognizeData] = None
    error: Optional[str] = None


def _check_auth_sync(request: Optional[Request]) -> None:
    """鉴权（未配置 token 时跳过；供线程池执行的 def 端点使用）。"""
    if request is None or not CONFIG.bearer_token:
        return
    auth = request.headers.get("authorization", "")
    if auth != f"Bearer {CONFIG.bearer_token}":
        raise HTTPException(status_code=401, detail="unauthorized")


def _decode_image(image_bytes: bytes) -> Image.Image:
    """解码并校验图片，长边超限等比缩放。"""
    if len(image_bytes) > CONFIG.max_image_mb * 1024 * 1024:
        raise HTTPException(
            status_code=413,
            detail=f"image exceeds {CONFIG.max_image_mb}MB limit",
        )
    try:
        img = Image.open(io.BytesIO(image_bytes))
        img.load()
    except Exception:
        raise HTTPException(status_code=400, detail="invalid image data")

    if img.format and f"image/{img.format.lower()}" not in ALLOWED_MIME:
        raise HTTPException(
            status_code=415,
            detail=f"unsupported image format: {img.format}",
        )

    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")

    max_side = max(img.size)
    if max_side > CONFIG.max_side_px:
        ratio = CONFIG.max_side_px / max_side
        new_size = (max(1, int(img.width * ratio)), max(1, int(img.height * ratio)))
        img = img.resize(new_size, Image.LANCZOS)
    return img


def _run_ocr(img: Image.Image) -> RecognizeResponse:
    """同步执行 OCR（线程池外由 FastAPI run_in_executor 调度更佳，图片小 CPU 快直接跑）。"""
    if _engine is None:
        return RecognizeResponse(
            ok=False,
            error=f"engine not ready: {_engine_error or 'loading'}",
        )

    start = time.monotonic()
    try:
        result = _engine(img)
    except Exception as exc:  # noqa: BLE001
        return RecognizeResponse(ok=False, error=f"{type(exc).__name__}: {exc}")
    elapsed_ms = int((time.monotonic() - start) * 1000)

    blocks: list[OcrBlock] = []
    texts: list[str] = []

    # rapidocr v2+: result.txts / result.boxes / result.scores
    txts = getattr(result, "txts", None)
    boxes = getattr(result, "boxes", None)
    scores = getattr(result, "scores", None)

    if txts is not None:
        box_list = list(boxes) if boxes is not None else [None] * len(txts)
        score_list = list(scores) if scores is not None else [1.0] * len(txts)
        for i, text in enumerate(txts):
            box = box_list[i] if i < len(box_list) else None
            score = float(score_list[i]) if i < len(score_list) else 1.0
            if box is not None:
                box = [[int(p[0]), int(p[1])] for p in box]
            blocks.append(OcrBlock(text=text, score=score, box=box or []))
            texts.append(text)
    else:
        # 兼容旧版元组格式 [(box, text, score), ...]
        for item in result or []:
            try:
                box, text, score = item
                blocks.append(
                    OcrBlock(
                        text=str(text),
                        score=float(score),
                        box=[[int(p[0]), int(p[1])] for p in box],
                    )
                )
                texts.append(str(text))
            except (TypeError, ValueError):
                continue

    return RecognizeResponse(
        ok=True,
        data=RecognizeData(
            text="\n".join(texts),
            blocks=blocks,
            elapsed_ms=elapsed_ms,
            image_size=list(img.size),
        ),
    )


@app.get("/health")
async def health():
    return JSONResponse(
        {
            "status": "ok" if _engine is not None else "degraded",
            "service": "vision-ocr",
            "version": "0.1.0",
            "engine": "rapidocr",
            "engineReady": _engine is not None,
            "engineError": _engine_error,
        }
    )


@app.post("/recognize", response_model=RecognizeResponse)
def recognize_base64(req: RecognizeRequest, request: Request):
    """base64 编码图片识别（主入口，TS adapter 使用）。

    注意：声明为普通 def（非 async），FastAPI 自动调度到线程池，
    避免同步 CPU 密集的 OCR 推理阻塞事件循环。
    """
    _check_auth_sync(request)
    try:
        image_bytes = base64.b64decode(req.image_base64, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="invalid base64")
    img = _decode_image(image_bytes)
    return _run_ocr(img)


@app.post("/recognize/upload", response_model=RecognizeResponse)
def recognize_upload(
    request: Request,
    file: UploadFile = File(...),
):
    """multipart 文件识别（调试/独立使用入口）。"""
    _check_auth_sync(request)
    if file.content_type not in ALLOWED_MIME:
        raise HTTPException(status_code=415, detail=f"unsupported type: {file.content_type}")
    image_bytes = file.file.read()
    img = _decode_image(image_bytes)
    return _run_ocr(img)


if __name__ == "__main__":
    import os

    import uvicorn

    uvicorn.run(
        app,
        host=CONFIG.host,
        port=CONFIG.port,
    )
