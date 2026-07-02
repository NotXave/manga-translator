"""Smoke test: draws a fake manga bubble with vertical Japanese text and
sends it to the local /ocr endpoint."""

import base64
import io
import json
import sys
import urllib.request

DETECT_ONLY = "--detect" in sys.argv

from PIL import Image, ImageDraw, ImageFont

W, H = 800, 1200
img = Image.new("RGB", (W, H), "#888888")
draw = ImageDraw.Draw(img)

# White speech bubble
draw.ellipse([80, 100, 420, 520], fill="white", outline="black", width=4)

font = ImageFont.truetype("C:/Windows/Fonts/msgothic.ttc", 42)
# Vertical text: one character per line, two columns
col1 = "こんにちは"
col2 = "元気ですか"
for i, ch in enumerate(col1):
    draw.text((280, 150 + i * 55), ch, font=font, fill="black")
for i, ch in enumerate(col2):
    draw.text((200, 150 + i * 55), ch, font=font, fill="black")

buf = io.BytesIO()
img.save(buf, format="PNG")
b64 = base64.b64encode(buf.getvalue()).decode()

req = urllib.request.Request(
    "http://127.0.0.1:8787/ocr",
    data=json.dumps({"image": b64, "lang": "ja", "detect_only": DETECT_ONLY}).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(req, timeout=600) as resp:
    result = json.load(resp)

with open("test_ocr_result.json", "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False, indent=1)
print(f"regions: {len(result['regions'])} -> test_ocr_result.json")
