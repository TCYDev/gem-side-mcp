#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把一批图片（或 PDF 指定页）拼成带编号的预览网格。
调用：python preview_grid.py <job.json> <out.json>
job: {inputs:[...], pdf_pages:"1-9", cols:3, max_width:1280, out:"...", tmpdir:"..."}
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "pylibs"))

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

FONT_CANDIDATES = [
    # Windows
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    # macOS
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
    # Linux
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def get_font(size):
    for f in FONT_CANDIDATES:
        if os.path.exists(f):
            try:
                return ImageFont.truetype(f, size)
            except Exception:  # noqa: BLE001
                pass
    return ImageFont.load_default()


def parse_pages(spec, total):
    spec = (spec or "1-9").strip()
    out = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            try:
                a, b = int(a), int(b)
            except ValueError:
                continue
            for i in range(a, b + 1):
                if 1 <= i <= total:
                    out.append(i - 1)
        else:
            try:
                i = int(part)
            except ValueError:
                continue
            if 1 <= i <= total:
                out.append(i - 1)
    return out[:36]


def calc_pdf_scale(page, cell_w):
    try:
        pw = float(page.get_width())
    except Exception:  # noqa: BLE001
        pw = 595.0
    # 1.15x 超采样再 LANCZOS 缩放：cols=3(~1.5x) / cols=2(~2.3x) / cols=1(~4.5x 原生高清)
    return max(1.5, min(4.5, (cell_w * 1.15) / max(1.0, pw)))


def collect(job, cell_w):
    items = []
    tmpdir = job["tmpdir"]
    os.makedirs(tmpdir, exist_ok=True)
    for p in job["inputs"]:
        if p.lower().endswith(".pdf"):
            try:
                import pypdfium2 as pdfium
            except ImportError:
                raise RuntimeError("pypdfium2 未安装，PDF 预览不可用")
            pdf = pdfium.PdfDocument(p)
            total = len(pdf)
            for idx in parse_pages(job.get("pdf_pages", "1-9"), total):
                page = pdf[idx]
                bitmap = page.render(scale=calc_pdf_scale(page, cell_w))
                img = bitmap.to_pil().convert("RGB")
                tmp = os.path.join(tmpdir, f"pdf-{len(items)}.png")
                img.save(tmp)
                items.append({"path": tmp, "label": f"{os.path.basename(p)} p{idx + 1}"})
        else:
            items.append({"path": p, "label": os.path.basename(p)})
    return items


def main():
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        job = json.load(f)

    cols = max(1, min(6, int(job.get("cols", 3))))
    max_width = max(400, min(2400, int(job.get("max_width", 1280))))
    gap = 12
    label_h = 26
    cell_w = (max_width - gap * (cols + 1)) // cols

    items = collect(job, cell_w)
    if not items:
        raise RuntimeError("没有可预览的输入")

    thumbs = []
    for it in items:
        im = Image.open(it["path"]).convert("RGB")
        scale = cell_w / im.width
        tw, th = cell_w, max(1, int(im.height * scale))
        thumbs.append((im.resize((tw, th), Image.LANCZOS), it["label"]))

    rows = (len(thumbs) + cols - 1) // cols
    row_h = max(t[0].height for t in thumbs) + label_h
    height = gap + rows * (row_h + gap)
    canvas = Image.new("RGB", (max_width, height), (245, 245, 247))
    draw = ImageDraw.Draw(canvas)
    font = get_font(16)

    for i, (im, label) in enumerate(thumbs):
        r, c = divmod(i, cols)
        x = gap + c * (cell_w + gap)
        y = gap + r * (row_h + gap)
        canvas.paste(im, (x, y + label_h))
        draw.rectangle([x - 1, y + label_h - 1, x + cell_w, y + label_h + im.height], outline=(200, 200, 205))
        text = f"{i + 1}. {label}"
        if len(text) > 42:
            text = text[:39] + "…"
        draw.text((x + 2, y + 3), text, fill=(32, 32, 36), font=font)

    out = job["out"]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    canvas.save(out, "JPEG", quality=88, optimize=True)
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump(
            {
                "output": out,
                "count": len(thumbs),
                "width": canvas.width,
                "height": canvas.height,
                "items": [
                    {"index": i + 1, "label": t[1], "w": t[0].width, "h": t[0].height}
                    for i, t in enumerate(thumbs)
                ],
            },
            f,
            ensure_ascii=False,
        )


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        sys.stderr.write(f"{type(e).__name__}: {e}\n")
        sys.exit(1)
