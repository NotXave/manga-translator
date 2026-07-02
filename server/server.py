"""Local OCR companion server for the Manga Translator extension.

Wraps mokuro's MangaPageOcr (comic-text-detector for region detection +
manga-ocr for Japanese recognition). The extension talks to it on port 8787.
"""

import base64
import os
import tempfile

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="Manga Translator OCR server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_mpocr = None
_detector = None


def get_ocr():
    global _mpocr
    if _mpocr is None:
        print("Loading OCR models (first run downloads ~450 MB)...")
        from mokuro.manga_page_ocr import MangaPageOcr

        _mpocr = MangaPageOcr()
        print("Models ready.")
    return _mpocr


def get_detector():
    """Detection-only engine: finds text regions without running manga-ocr.

    Used for non-Japanese manga — the extension OCRs the detected crops
    itself with Tesseract, which reads latin scripts fine once it is
    pointed at a bubble. (mokuro's disable_ocr flag skips detection too,
    so we drive comic-text-detector directly.)"""
    global _detector
    if _detector is None:
        print("Loading text detector...")
        from comic_text_detector.inference import TextDetector
        from mokuro.cache import cache

        _detector = TextDetector(
            model_path=cache.comic_text_detector,
            input_size=1024,
            device="cpu",
            act="leaky",
        )
        print("Detector ready.")
    return _detector


def detect_blocks(img_path):
    """Region detection without OCR, in the same result shape as mokuro."""
    from mokuro.utils import imread

    img = imread(img_path)
    if img is None:
        raise HTTPException(status_code=400, detail="invalid image")
    _, _, blk_list = get_detector()(img, refine_mode=1, keep_undetected_mask=True)
    return {
        "blocks": [
            {
                "box": [int(v) for v in blk.xyxy],
                "vertical": bool(blk.vertical),
                "lines_coords": [line.tolist() for line in blk.lines_array()],
                "lines": [],
            }
            for blk in blk_list
        ]
    }


class OcrRequest(BaseModel):
    image: str  # base64, optionally a full data: URL
    lang: str = "ja"
    detect_only: bool = False


@app.get("/health")
def health():
    return {"ok": True, "langs": ["ja"], "detect": True, "engine": "mokuro"}


@app.post("/ocr")
def ocr(req: OcrRequest):
    data = req.image
    if data.startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        raw = base64.b64decode(data)
    except Exception:
        raise HTTPException(status_code=400, detail="invalid base64 image")

    fd, path = tempfile.mkstemp(suffix=".png")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
        result = detect_blocks(path) if req.detect_only else get_ocr()(path)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass

    regions = []
    for i, blk in enumerate(result.get("blocks", [])):
        x1, y1, x2, y2 = blk["box"]
        line_texts = blk.get("lines") or []
        lines = []
        for idx, coords in enumerate(blk.get("lines_coords") or []):
            line_text = line_texts[idx] if idx < len(line_texts) else ""
            if not req.detect_only and not line_text:
                continue
            xs = [p[0] for p in coords]
            ys = [p[1] for p in coords]
            lines.append(
                {
                    "text": line_text,
                    "bbox": {
                        "x": int(min(xs)),
                        "y": int(min(ys)),
                        "w": int(max(xs) - min(xs)),
                        "h": int(max(ys) - min(ys)),
                    },
                }
            )
        text = "".join(line_texts)
        if not req.detect_only and not text.strip():
            continue
        regions.append(
            {
                "id": f"r{i}",
                "bbox": {
                    "x": int(x1),
                    "y": int(y1),
                    "w": int(x2 - x1),
                    "h": int(y2 - y1),
                },
                "text": text,
                "words": [],
                "lines": lines,
                "vertical": bool(blk.get("vertical", False)),
                "source": "server",
            }
        )
    return {"regions": regions}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8787)
