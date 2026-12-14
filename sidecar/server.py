#!/usr/bin/env python3
"""
Local ML sidecar for pii-proxy: NER for text, OCR + redaction for images and PDFs.
Binds to 127.0.0.1 only. Never logs request content (only counts and timings).

  GET  /health
  POST /detect        {"texts": [...], "threshold": 0.6}
                      -> {"results": [[{"start","end","label","score"}], ...]}
  POST /ocr/image     {"data": "<base64>", "media_type": "image/png"}
                      -> {"width","height","lines": [{"words": [{"text","box":[x0,y0,x1,y1],"conf"}]}]}
  POST /render/image  {"data","media_type","masks": [{"box":[...], "label":"PII_NAME_abcdefgh"}]}
                      -> {"data","media_type"}       (boxes painted black, label written inside)
  POST /pdf/words     {"data": "<base64 pdf>"}
                      -> {"pages": [{"ocr": bool, "lines": [...]}]}  (PDF points; scanned pages are OCR'd)
  POST /pdf/redact    {"data", "masks": [{"page","box","label"}]}
                      -> {"data"}   (text under each box removed from the content stream,
                                     image pixels under it blanked, metadata/attachments dropped)

NER backends (NER_BACKEND):
  underthesea  (default) CRF Vietnamese NER shipped inside the PyPI wheel; PER only, with
               post-filters (honorific/label prefixes stripped, capitalized syllables only)
  hf           transformers token-classification model (NER_MODEL)
  gliner       GLiNER span model with zero-shot labels (NER_MODEL, NER_LABELS)
  dummy        runs of 2-4 Capitalized words; protocol tests only
  off          /detect returns no spans

OCR engines (OCR_ENGINE):
  tesseract    (default) Tesseract 5 LSTM, OCR_LANGS=vie+eng
  rapidocr     PP-OCRv6 small ONNX models shipped inside the rapidocr wheel
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("SIDECAR_PORT", os.environ.get("NER_PORT", "8790")))
NER_BACKEND = os.environ.get("NER_BACKEND", "underthesea")
NER_MODEL = os.environ.get("NER_MODEL", "NlpHUST/ner-vietnamese-electra-base")
NER_LABELS = [s.strip() for s in os.environ.get("NER_LABELS", "person,full name").split(",") if s.strip()]
CHUNK_CHARS = int(os.environ.get("NER_CHUNK_CHARS", "1200"))
DEVICE = os.environ.get("NER_DEVICE", "cpu")
OCR_ENGINE = os.environ.get("OCR_ENGINE", "tesseract")
OCR_LANGS = os.environ.get("OCR_LANGS", "vie+eng")
OCR_MAX_PIXELS = int(os.environ.get("OCR_MAX_PIXELS", str(16_000_000)))
PDF_OCR_DPI = int(os.environ.get("PDF_OCR_DPI", "200"))
MAX_BODY = int(os.environ.get("SIDECAR_MAX_BODY", str(64 * 1024 * 1024)))
PDF_MAX_PAGES = int(os.environ.get("PDF_MAX_PAGES", "300"))
# Decoded-image ceiling: refuses decompression bombs (a few KB of PNG that expand to gigabytes).
IMAGE_MAX_PIXELS = int(os.environ.get("IMAGE_MAX_PIXELS", str(80_000_000)))
PROTOCOL = 1  # bumped when the HTTP API changes; checked by `pii-proxy doctor`

_ner_lock = threading.Lock()  # model objects are not thread-safe
_ocr_sem = threading.Semaphore(max(1, (os.cpu_count() or 2) - 1))


def log(msg: str) -> None:
    sys.stderr.write(f"[sidecar] {msg}\n")


# ============================================================== NER

def chunk(text: str, size: int):
    """Split on line boundaries into <= size char windows, keeping offsets."""
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + size)
        if end < len(text):
            nl = text.rfind("\n", start + size // 2, end)
            sp = text.rfind(" ", start + size // 2, end)
            cut = nl if nl != -1 else sp
            if cut != -1:
                end = cut + 1
        out.append((start, text[start:end]))
        start = end
    return out


UPPER = "A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝĂĐĨŨƠƯẠ-Ỹ"
SYLLABLE = re.compile(rf"^[{UPPER}][a-zà-ỹđ]*$")
VI_MARK = re.compile(r"[à-ỹđÀ-ỸĐ]")
# Words that precede a name; the CRF often folds them into the entity.
HONORIFIC = {
    "anh", "chị", "em", "ông", "bà", "cô", "chú", "bác", "bạn", "cậu", "dì", "thầy", "con", "cháu",
    "khách", "hàng", "khách hàng", "user", "username", "log", "ticket", "mr", "mrs", "ms", "kh", "nv",
    "tên", "là", "họ", "của", "cho", "gửi", "từ", "với",
}
HONORIFIC_BEFORE = re.compile(
    r"(?:\b(?:anh|chị|em|ông|bà|cô|chú|bác|bạn|thầy|tên(?:\s+là)?|mình\s+là|tôi\s+là|họ\s+tên)\s*:?\s*)$", re.I
)
# Capitalized words that are not names in technical text.
NOT_NAMES = {
    "Log", "Ticket", "Error", "Warning", "Info", "Debug", "User", "Admin", "Test", "Acme",
    "Claude", "Code", "Api", "Http", "Json", "Null", "True", "False", "None", "Status", "Failed", "Done",
    "Khách", "Hàng", "Phường", "Quận", "Huyện", "Tỉnh", "Thành", "Phố", "Đường", "Số", "Tên", "Họ",
}


def _strip(s: str) -> str:
    s = unicodedata.normalize("NFD", s.lower())
    return "".join(c for c in s if unicodedata.category(c) != "Mn").replace("đ", "d")


# Vietnamese syllable: optional initial consonant, 1-3 vowels, optional final consonant.
# English words ("Face", "Portal", "Zero") fail it.
VI_SYLLABLE = re.compile(r"^(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])?[aeiouy]{1,3}(?:ch|ng|nh|[cmnpt])?$")
# Vietnamese family names: a closed set (common and rare). A 2+ syllable PER span must start with one,
# so Title Case common nouns ("Hệ Thống Bảo Trì", "Doanh Thu Quý Ba") are not names.
SURNAMES = {_strip(x) for x in """
Nguyễn Trần Lê Phạm Hoàng Huỳnh Vũ Võ Phan Đặng Bùi Đỗ Hồ Ngô Dương Lý Đinh Trịnh Trương Lương Đoàn Lâm Tô Tạ Châu Đào
Vương Kiều Quách Lưu Tăng Triệu Phùng Đàm Mạc Diệp Thân Từ Nghiêm Khúc Hứa Lục Hà Thái Doãn Khổng Tôn Bạch Lạc Mai Cao
Âu Ninh Giang Chu Chử Lã La Ông Nông Bế Khương Tiêu Văn Kim Quan Hàn Đồng Cù Đậu Giáp Hầu Kha Lò Mẫn Sầm Ung Vi Viên
Yên Phí Lại Thạch Trình Tống Liêu Lục Mã Hạ Hồng Thi Đường Đoạn Lăng Ôn Văn Tất Tiết Uông Khiếu Nhữ Mạch Ngụy Bành
""".split()}


class Underthesea:
    name = "underthesea-crf (ner_crf_2017_10_12)"

    def __init__(self):
        from underthesea import ner  # noqa

        self.ner = ner
        self.ner("Khởi động.")  # load the CRF once

    def predict(self, chunks, threshold):
        out = []
        for c in chunks:
            ents = []
            try:
                tagged = self.ner(c)
            except Exception:  # noqa: BLE001 - underthesea fails on some inputs; no spans then
                out.append([])
                continue
            pos, cur = 0, None
            for word, _pos, _chunk, tag in tagged:
                m = re.compile(r"\s+".join(re.escape(p) for p in word.split())).search(c, pos)
                if not m:
                    cur = None
                    continue
                pos = m.end()
                if tag.startswith("B-"):
                    cur = {"label": tag[2:], "start": m.start(), "end": m.end()}
                    ents.append(cur)
                elif tag.startswith("I-") and cur and cur["label"] == tag[2:]:
                    cur["end"] = m.end()
                else:
                    cur = None
            out.append([e for e in (self.clean(c, e) for e in ents if e["label"] == "PER") if e])
        return out

    @staticmethod
    def clean(text: str, e: dict):
        """Keep the trailing run of Capitalized syllables; drop prefixes like 'Khách hàng'."""
        words = list(re.finditer(r"\S+", text[e["start"] : e["end"]]))
        keep = []
        for w in reversed(words):
            t = w.group().strip(",.;:()\"'")
            if not SYLLABLE.match(t) or t in NOT_NAMES or t.lower() in HONORIFIC:
                break
            keep.append(w)
        if not keep:
            return None
        keep.reverse()
        start = e["start"] + keep[0].start()
        end = e["start"] + keep[-1].end()
        while end > start and text[end - 1] in ",.;:()\"'":
            end -= 1
        value = text[start:end]
        syl = [_strip(w.group().strip(",.;:()\"'")) for w in keep]
        if not all(VI_SYLLABLE.match(x) for x in syl):
            return None
        after_honorific = bool(HONORIFIC_BEFORE.search(text[max(0, start - 16) : start]))
        if len(keep) > 1 and syl[0] not in SURNAMES and not after_honorific:
            return None
        if len(keep) == 1:
            # one syllable: only with Vietnamese diacritics or right after an honorific ("anh Trí")
            if not (VI_MARK.search(value) or after_honorific):
                return None
        return {"start": start, "end": end, "label": "PER", "score": 0.9 if len(keep) > 1 else 0.75}


class Dummy:
    name = "dummy"
    RE = re.compile(r"(?<!\w)(?:[A-ZÀ-Ỹ][a-zà-ỹ]+(?:[ \t]+[A-ZÀ-Ỹ][a-zà-ỹ]+){1,3})(?!\w)")

    def predict(self, chunks, threshold):
        return [[{"start": m.start(), "end": m.end(), "label": "PERSON", "score": 0.9} for m in self.RE.finditer(c)] for c in chunks]


class Off:
    name = "off"

    def predict(self, chunks, threshold):
        return [[] for _ in chunks]


class HF:
    def __init__(self):
        from transformers import pipeline  # noqa

        self.name = NER_MODEL
        self.pipe = pipeline("token-classification", model=NER_MODEL, aggregation_strategy="simple", device=DEVICE)

    def predict(self, chunks, threshold):
        res = self.pipe(chunks, batch_size=8)
        if chunks and isinstance(res, list) and res and isinstance(res[0], dict):
            res = [res]
        return [
            [
                {"start": int(e["start"]), "end": int(e["end"]), "label": str(e.get("entity_group") or e.get("entity")), "score": float(e["score"])}
                for e in ents
                if e.get("start") is not None and float(e["score"]) >= threshold
            ]
            for ents in res
        ]


class Gliner:
    def __init__(self):
        from gliner import GLiNER  # noqa

        self.name = NER_MODEL
        self.model = GLiNER.from_pretrained(NER_MODEL)

    def predict(self, chunks, threshold):
        out = []
        for c in chunks:
            ents = self.model.predict_entities(c, NER_LABELS, threshold=threshold)
            out.append([{"start": int(e["start"]), "end": int(e["end"]), "label": str(e["label"]).upper().replace(" ", "_"), "score": float(e["score"])} for e in ents])
        return out


def load_ner():
    return {"underthesea": Underthesea, "dummy": Dummy, "off": Off, "gliner": Gliner, "hf": HF}[NER_BACKEND]()


NER = None


def detect(texts, threshold):
    flat, owners = [], []
    for ti, t in enumerate(texts):
        for off, c in chunk(t, CHUNK_CHARS):
            flat.append(c)
            owners.append((ti, off))
    with _ner_lock:
        preds = NER.predict(flat, threshold) if flat else []
    results = [[] for _ in texts]
    for (ti, off), ents in zip(owners, preds):
        for e in ents:
            results[ti].append({**e, "start": e["start"] + off, "end": e["end"] + off})
    return results


# ============================================================== OCR

def decode_image(data: str):
    from PIL import Image

    raw = base64.b64decode(data, validate=True)
    Image.MAX_IMAGE_PIXELS = IMAGE_MAX_PIXELS
    im = Image.open(io.BytesIO(raw))
    if im.width * im.height > IMAGE_MAX_PIXELS:
        raise ValueError("image too large")
    im.load()
    return im


def ocr_input(im):
    """Grayscale, dark themes inverted, small text upscaled. Returns (image, scale)."""
    from PIL import ImageOps

    g = ImageOps.grayscale(im.convert("RGB"))
    # dark terminal / IDE themes: Tesseract wants dark text on light background
    hist = g.histogram()
    mean = sum(i * n for i, n in enumerate(hist)) / max(1, sum(hist))
    if mean < 110:
        g = ImageOps.invert(g)
    scale = 1.0
    w, h = g.size
    if w < 1600 and w * h * 4 <= OCR_MAX_PIXELS:
        scale = 2.0  # 1x screenshots: ~12px glyphs are below Tesseract's sweet spot
    elif w * h > OCR_MAX_PIXELS:
        scale = (OCR_MAX_PIXELS / (w * h)) ** 0.5
    if scale != 1.0:
        from PIL import Image

        g = g.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    return g, scale


def tesseract_words(img_gray, scale):
    buf = io.BytesIO()
    img_gray.save(buf, format="PNG")
    p = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", OCR_LANGS, "--psm", "3", "tsv"],
        input=buf.getvalue(),
        capture_output=True,
        timeout=120,
    )
    if p.returncode != 0:
        raise RuntimeError(f"tesseract exit {p.returncode}")
    lines: dict[tuple, list] = {}
    order = []
    for row in p.stdout.decode("utf-8", "replace").splitlines()[1:]:
        f = row.split("\t")
        if len(f) < 12 or f[0] != "5":
            continue
        text = unicodedata.normalize("NFC", f[11]).strip()
        if not text:
            continue
        key = (int(f[2]), int(f[3]), int(f[4]))
        if key not in lines:
            lines[key] = []
            order.append(key)
        x, y, w, h = (int(v) / scale for v in f[6:10])
        lines[key].append({"text": text, "box": [round(x, 1), round(y, 1), round(x + w, 1), round(y + h, 1)], "conf": float(f[10])})
    return [{"words": lines[k]} for k in order]


_rapid = None


def rapidocr_words(img_gray, scale):
    global _rapid
    import numpy as np

    if _rapid is None:
        from rapidocr import RapidOCR

        _rapid = RapidOCR()
    r = _rapid(np.array(img_gray.convert("RGB")), return_word_box=True)
    out = []
    for words in r.word_results or []:
        line = []
        for text, conf, box in words:
            xs, ys = [p[0] for p in box], [p[1] for p in box]
            line.append({"text": unicodedata.normalize("NFC", text), "box": [min(xs) / scale, min(ys) / scale, max(xs) / scale, max(ys) / scale], "conf": float(conf) * 100})
        if line:
            out.append({"words": line})
    return out


def ocr_lines(im):
    g, scale = ocr_input(im)
    with _ocr_sem:
        return rapidocr_words(g, scale) if OCR_ENGINE == "rapidocr" else tesseract_words(g, scale)


def ocr_image(req):
    im = decode_image(req["data"])
    # Animated GIF/WebP: only the first frame is OCR'd; the caller re-encodes it alone
    # (render drops the other frames), so unscanned frames are never forwarded.
    frames = getattr(im, "n_frames", 1)
    return {"width": im.width, "height": im.height, "frames": frames, "lines": ocr_lines(im)}


_FONT_CACHE: dict[int, object] = {}


def font(size: int):
    from PIL import ImageFont

    size = max(6, min(64, size))
    if size not in _FONT_CACHE:
        try:
            _FONT_CACHE[size] = ImageFont.load_default(size=size)
        except TypeError:  # Pillow < 10.1
            _FONT_CACHE[size] = ImageFont.load_default()
    return _FONT_CACHE[size]


def paint(draw, box, label, pad=2):
    x0, y0, x1, y1 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad
    # opaque highlighter box: hides the value completely, keeps the token easy to read
    draw.rectangle([x0, y0, x1, y1], fill=(255, 230, 0), outline=(0, 0, 0))
    if not label:
        return
    size = int(y1 - y0) - 2
    f = font(size)
    while size > 6 and draw.textlength(label, font=f) > (x1 - x0) - 4:
        size -= 1
        f = font(size)
    draw.text((x0 + 2, y0 + max(0, ((y1 - y0) - size) / 2) - 1), label, font=f, fill=(0, 0, 0))


FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP", "image/gif": "PNG"}


def render_image(req):
    from PIL import ImageDraw

    im = decode_image(req["data"])
    media_type = req.get("media_type", "image/png")
    fmt = FORMATS.get(media_type, "PNG")
    out_type = "image/png" if fmt == "PNG" else media_type
    im = im.convert("RGBA" if fmt == "PNG" and im.mode in ("RGBA", "LA", "P") else "RGB")
    d = ImageDraw.Draw(im)
    for m in req.get("masks", []):
        paint(d, m["box"], m.get("label", ""))
    buf = io.BytesIO()
    # deterministic encoders: same input -> same bytes, so the prompt cache prefix holds
    if fmt == "JPEG":
        im.save(buf, format="JPEG", quality=92)
    elif fmt == "WEBP":
        im.save(buf, format="WEBP", quality=92)
    else:
        im.save(buf, format="PNG")
    return {"data": base64.b64encode(buf.getvalue()).decode(), "media_type": out_type}


# ============================================================== PDF

def open_pdf(data: str):
    import pymupdf

    doc = pymupdf.open(stream=base64.b64decode(data, validate=True), filetype="pdf")
    if doc.needs_pass:
        raise ValueError("encrypted PDF")
    if doc.page_count > PDF_MAX_PAGES:
        raise ValueError("too many pages")
    # form field values and annotation text become page content, so they are seen and redacted
    doc.bake(annots=True, widgets=True)
    return doc


def pdf_words(req):
    import pymupdf
    from PIL import Image

    doc = open_pdf(req["data"])
    pages = []
    for page in doc:
        words = page.get_text("words", sort=True)
        chars = sum(len(w[4]) for w in words)
        if chars < 20 and page.get_images():
            # scanned page: OCR a rendering, map pixel boxes back to PDF points
            pix = page.get_pixmap(dpi=PDF_OCR_DPI)
            im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            k = 72 / PDF_OCR_DPI
            lines = [{"words": [{**w, "box": [v * k for v in w["box"]]} for w in ln["words"]]} for ln in ocr_lines(im)]
            pages.append({"ocr": True, "lines": lines})
            continue
        by_line: dict[tuple, list] = {}
        order = []
        for x0, y0, x1, y1, text, block, line, _wn in words:
            key = (block, line)
            if key not in by_line:
                by_line[key] = []
                order.append(key)
            by_line[key].append({"text": unicodedata.normalize("NFC", text), "box": [x0, y0, x1, y1], "conf": 100.0})
        pages.append({"ocr": False, "lines": [{"words": by_line[k]} for k in order]})
    _ = pymupdf
    return {"pages": pages}


def pdf_redact(req):
    import pymupdf

    doc = open_pdf(req["data"])
    by_page: dict[int, list] = {}
    for m in req.get("masks", []):
        by_page.setdefault(int(m["page"]), []).append(m)
    for pno, masks in by_page.items():
        page = doc[pno]
        for m in masks:
            r = pymupdf.Rect(m["box"]) + (-1, -1, 1, 1)
            page.add_redact_annot(r, text=m.get("label") or None, fontname="cour", fontsize=0, fill=(1, 0.9, 0), text_color=(0, 0, 0), align=0)
        # removes the text under the boxes from the content stream and blanks image pixels there
        page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
    # metadata, XMP, attachments and outlines can carry PII and are not visible text
    doc.set_metadata({})
    doc.del_xml_metadata()
    for name in list(doc.embfile_names()):
        doc.embfile_del(name)
    doc.set_toc([])
    out = doc.tobytes(garbage=3, deflate=True, no_new_id=True)
    return {"data": base64.b64encode(out).decode()}


# ============================================================== HTTP

ROUTES = {"/ocr/image": ocr_image, "/render/image": render_image, "/pdf/words": pdf_words, "/pdf/redact": pdf_redact}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):  # never log request content
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": NER is not None, "protocol": PROTOCOL, "ner": NER_BACKEND, "nerModel": getattr(NER, "name", NER_BACKEND), "ocr": OCR_ENGINE, "ocrLangs": OCR_LANGS})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        n = int(self.headers.get("content-length", "0"))
        if n > MAX_BODY:
            return self._json(413, {"error": "too large"})
        try:
            req = json.loads(self.rfile.read(n))
            t0 = time.perf_counter()
            if self.path == "/detect":
                texts = req.get("texts") or []
                results = detect(texts, float(req.get("threshold", 0.6)))
                log(f"detect {len(texts)} texts, {sum(map(len, texts))} chars, {sum(map(len, results))} spans, {(time.perf_counter() - t0) * 1000:.0f}ms")
                return self._json(200, {"results": results})
            fn = ROUTES.get(self.path)
            if not fn:
                return self._json(404, {"error": "not found"})
            res = fn(req)
            log(f"{self.path} {len(req.get('data', ''))} b64 chars, {len(req.get('masks', []))} masks, {(time.perf_counter() - t0) * 1000:.0f}ms")
            return self._json(200, res)
        except Exception as e:  # noqa: BLE001
            log(f"{self.path} error {type(e).__name__}")
            self._json(500, {"error": type(e).__name__})


if __name__ == "__main__":
    t0 = time.perf_counter()
    NER = load_ner()
    log(f"ner={NER_BACKEND} ({getattr(NER, 'name', '')}) ocr={OCR_ENGINE} langs={OCR_LANGS} loaded in {time.perf_counter() - t0:.1f}s, listening on 127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
