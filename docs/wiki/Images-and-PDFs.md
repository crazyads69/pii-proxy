# Images and PDFs

When Claude Code reads a `.png`, `.jpg`, `.pdf` or a screenshot, the file goes into the request as base64. Cloudflare DLP can OCR images and scan PDFs, so personal data in a screenshot can block a session just like text.

## Modes (`media`)

| Mode | Behaviour |
|---|---|
| `pass` | forward unchanged, silently |
| `warn` (default without sidecar) | forward unchanged, log `N image(s) + M PDF(s) forwarded unscanned` |
| `block` | refuse the request (HTTP 400) — use when you have no sidecar but must not leak |
| `redact` (default after `setup` with sidecar) | OCR + redact, below |

Images given as `url` or `file_id` sources are not in the request body and are not touched.

## How `redact` works

1. **Text with positions**
   - images: Tesseract 5 (`vie+eng`); dark themes are inverted and 1× screenshots upscaled 2× first;
   - PDFs: the text layer where there is one; scanned pages are rendered at 200 dpi and OCR'd; form-field values and annotations are flattened into the page first.
2. **Detection**: the same detectors, sticky values, vault and actions as text, plus NER, plus **OCR-tolerant rules**:
   - any run of ≥ 9 digits with single or double separators (phones, CCCD, cards, accounts even when a digit was misread and Luhn fails), timestamps excluded;
   - secret lines even when OCR reads `TOKEN` as `T0KEN`; provider tokens split by spaces;
   - e-mails with OCR spacing or a misread `@` (`an. nguyen@gmaiL. com`, `qun.730Ayahoo. com`);
   - table columns under `Họ tên`/`SĐT`/`CCCD` headers, whatever OCR made of the cell.
3. **Redaction**:
   - images: an opaque yellow box over each value with the token written in it;
   - PDFs: true redaction — text under the box is removed from the content stream and image pixels under it are blanked; metadata, XMP, attachments and outlines are removed.
4. **Annotation**: a text block right after the image, `[pii-proxy] Values hidden in the image above: PII_NAME_…, PII_PHONE_…`, so the model has the exact tokens even when it cannot read every letter.

Tokens on images are **the same** as in text: if the prompt says "check customer Trần Thị Bảo Ngọc" and the screenshot shows her name, both become `PII_NAME_ernlpcua`, and an answer using the token is restored to her name.

Results are cached by the SHA-256 of the input: Claude Code re-sends the image every turn and gets identical bytes (prompt cache intact), also after a restart. First redaction ~0.45 s per image (p95 0.6 s), cached turns ~10 ms.

**Fail closed**: if the sidecar is down or errors (including encrypted PDFs, PDFs over 300 pages, images over 80 megapixels), the request is refused with HTTP 503 and nothing is sent.

## OCR engines

| | Tesseract 5 `vie+eng` (default) | RapidOCR PP-OCRv6 small (`OCR_ENGINE=rapidocr`) |
|---|---|---|
| Vietnamese form | CER 3.0%, diacritics kept | CER 7.8%, stacked diacritics lost ("Trần" → "Trn") |
| Dark terminal | CER 6.3% | CER 7.9% |
| Time | 0.25–0.42 s | 1.5–1.8 s |

RapidOCR needs `pii-proxy sidecar setup --extra`.

## Measured leak rate

Random screenshots — 3 fonts, 11–22 px, 5 light/dark themes, 1×/2×, PNG/JPEG, form/JSON/log/table/prose layouts, many value formats — redacted, then read back by **Tesseract and RapidOCR, both colour polarities**. A leak = any real value readable by either.

| Set | Leaked | Ordinary words still readable | p50 / p95 |
|---|---|---|---|
| seed 7 (used while tuning) | 0.5% | 100% | 0.44 / 0.58 s |
| seed 99 | 0 / 418 | 99% | 0.43 / 0.58 s |
| seed 31337 (never used for tuning) | 1 / 416 (0.2%) — fixed since | 99% | 0.45 / 0.62 s |

`bun run e2e:media-robustness 80 <seed>` reproduces it.

## Limits

- Handwriting, rotated or very small text (< ~10 px), low contrast, text over busy backgrounds.
- A lower-case name, or a name whose diacritics *and* surname OCR lost, outside a labelled field or table column.
- Photos of ID cards: text is covered, but the portrait is not.
- Animated GIF/WebP: only the first frame is scanned, so the forwarded image is that frame alone (the animation is dropped).
- PDF pages that have a text layer are read from it; images embedded in such pages (a screenshot pasted into a report) are not OCR'd. Only pages without text (scans) are rendered and OCR'd.
- `media: "warn"` / `"block"` apply to inline (base64) images and PDFs only; `url` and `file_id` sources are not in the request body.

When in doubt, keep `media: "block"` for work that involves real customer screenshots.
