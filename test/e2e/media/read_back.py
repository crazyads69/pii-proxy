"""Reads a request body (stdin) the way a DLP would: OCR every image with two engines, extract PDF text/metadata/fields."""
import base64, io, json, sys, subprocess
import pymupdf
from PIL import Image
from rapidocr import RapidOCR

body = json.load(sys.stdin)
eng = RapidOCR()
out = []
def walk(x):
    if isinstance(x, dict):
        src = x.get("source")
        if x.get("type") in ("image", "document") and isinstance(src, dict) and src.get("type") == "base64":
            out.append((x["type"], src["media_type"], base64.b64decode(src["data"])))
        for v in x.values(): walk(v)
    elif isinstance(x, list):
        for v in x: walk(v)
walk(body)
res = []
for kind, mt, raw in out:
    if kind == "image":
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        big = im.resize((im.width * 2, im.height * 2))
        buf = io.BytesIO(); big.save(buf, "PNG")
        t = subprocess.run(["tesseract", "stdin", "stdout", "-l", "vie+eng"], input=buf.getvalue(), capture_output=True).stdout.decode()
        r = eng(buf.getvalue())
        res.append({"kind": kind, "media_type": mt, "tesseract": t, "rapidocr": "\n".join(r.txts or [])})
    else:
        doc = pymupdf.open(stream=raw, filetype="pdf")
        text = "\n".join(pg.get_text() for pg in doc)
        ocr = ""
        for pg in doc:
            pix = pg.get_pixmap(dpi=200)
            ocr += subprocess.run(["tesseract", "stdin", "stdout", "-l", "vie+eng"], input=pix.tobytes("png"), capture_output=True).stdout.decode()
        fields = [w.field_value for pg in doc for w in (pg.widgets() or [])]
        res.append({"kind": kind, "media_type": mt, "text": text, "ocr": ocr, "metadata": json.dumps(doc.metadata, ensure_ascii=False), "xmp": doc.get_xml_metadata(), "fields": json.dumps(fields, ensure_ascii=False), "embedded": doc.embfile_count()})
print(json.dumps(res, ensure_ascii=False))
