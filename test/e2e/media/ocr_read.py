"""stdin: JSON list of {data(base64), media_type}; stdout: JSON list of {tesseract, rapidocr} read at 2x."""
import base64, io, json, subprocess, sys
from PIL import Image, ImageOps
from rapidocr import RapidOCR
eng = RapidOCR()
res = []
for it in json.load(sys.stdin):
    im = Image.open(io.BytesIO(base64.b64decode(it["data"]))).convert("RGB")
    im = im.resize((im.width * 2, im.height * 2))
    variants = [im, ImageOps.invert(im)]  # a DLP may try either polarity
    t, r = "", ""
    for v in variants:
        buf = io.BytesIO(); v.save(buf, "PNG")
        t += subprocess.run(["tesseract", "stdin", "stdout", "-l", "vie+eng"], input=buf.getvalue(), capture_output=True).stdout.decode() + "\n"
        r += "\n".join(eng(buf.getvalue()).txts or []) + "\n"
    res.append({"tesseract": t, "rapidocr": r})
print(json.dumps(res, ensure_ascii=False))
