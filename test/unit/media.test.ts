import { afterAll, describe, expect, test } from "bun:test";
import { resolveConfig } from "../../src/config";
import { buildText, ocrSpans, toMasks } from "../../src/media/ocr";
import { startProxy } from "../../src/proxy/server";
import { walkRequest } from "../../src/redact/walker";
import { Vault } from "../../src/vault";
import { KEY } from "../helpers";

const line = (...words: string[]) => {
  let x = 0;
  return {
    words: words.map((text) => {
      const box: [number, number, number, number] = [x, 0, x + text.length * 10, 20];
      x += text.length * 10 + 10;
      return { text, box };
    }),
  };
};

describe("buildText / toMasks", () => {
  test("word offsets and proportional boxes", () => {
    const t = buildText([line("Email:", "bao@gmail.com"), line("SĐT:", "0912", "345", "678")]);
    expect(t.text).toBe("Email: bao@gmail.com\nSĐT: 0912 345 678");
    const masks = toMasks(t, [
      { start: 7, end: 20, text: "PII_EMAIL_aaaaaaaa" },
      { start: 26, end: 38, text: "PII_PHONE_bbbbbbbb" },
    ]);
    expect(masks).toEqual([
      { box: [70, 0, 200, 20], label: "PII_EMAIL_aaaaaaaa" },
      { box: [50, 0, 170, 20], label: "PII_PHONE_bbbbbbbb" },
    ]);
  });

  test("a value inside one OCR word gets a slice of the word's box", () => {
    const t = buildText([line("user=an@x.vn")]);
    const [m] = toMasks(t, [{ start: 5, end: 12, text: "T" }]);
    expect(m?.box).toEqual([50, 0, 120, 20]);
  });

  test("a value across lines gets one box per line, label on the first", () => {
    const t = buildText([line("12", "Lê", "Lợi,"), line("Quận", "1")]);
    const masks = toMasks(t, [{ start: 0, end: t.text.length, text: "PII_ADDRESS_x" }]);
    expect(masks.map((m) => m.label)).toEqual(["PII_ADDRESS_x", ""]);
  });
});

describe("OCR-tolerant rules", () => {
  const found = (s: string) => [...new Set(ocrSpans(s).map((x) => `${x.type}:${x.value}`))];
  test("digit runs survive misread digits and separators", () => {
    expect(found("phone: 9987654321")).toEqual(["ID:9987654321"]);
    expect(found("CCCD 901 203 004 567 ok")).toEqual(["ID:901 203 004 567"]);
    expect(found("at 2026-12-12 09:00:11 and 12/12/2026 10:30")).toEqual([]);
    expect(found("2026-12-12T09:00:11Z phone=0912345678")).toEqual(["ID:0912345678"]);
  });
  test("secret lines with 0/O confusion, and split provider tokens", () => {
    expect(found("GTTHUB_T0KEN=ghp_ Zq3Lm8Xk2Rt 7Vn4Pw9Yb1Cd6EfOGh5J k7Mn2Q")[0]).toBe(
      "SECRET:ghp_ Zq3Lm8Xk2Rt 7Vn4Pw9Yb1Cd6EfOGh5J k7Mn2Q",
    );
    expect(found("echo ghp_ Zq3Lm8Xk2Rt 7Vn4Pw9Yb1 done")).toContain("SECRET:ghp_ Zq3Lm8Xk2Rt 7Vn4Pw9Yb1");
    expect(found("API_KEY = process.env.API_KEY")).toEqual([]);
    expect(found("password: changeme")).toEqual([]);
  });
  test("e-mails with OCR spacing and misreads", () => {
    expect(found("Email: trang. 757@acme. vn")).toEqual(["EMAIL:trang. 757@acme. vn"]);
    expect(found('"email": “qun.631@gmaiL. com",')).toEqual(["EMAIL:qun.631@gmaiL. com"]);
    expect(found("meet at 10:00 @ room. Next")).toEqual([]);
    expect(found("(SĐT 0393.978.469, email qun. 730Ayahoo. com)")).toContain("EMAIL:qun. 730Ayahoo. com");
    expect(found("Email: dng.894(@acme. vn")).toContain("EMAIL:dng.894(@acme. vn");
    expect(found("(SĐT 0717454042, email trang. 956@yahoo .. com)")).toContain("EMAIL:trang. 956@yahoo .. com");
    expect(found("Email notifications: enabled for all users")).toEqual([]);
  });
  test("ordinary text is left alone", () => {
    expect(found("Trạng thái: FAILED (EKYC_FACE_MISMATCH) tại verifyFace src/ekyc/face.ts:88:13")).toEqual([]);
  });
});

describe("walker media items", () => {
  test("inline images and PDFs are exposed; URL/file sources are not", () => {
    const body = {
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
            { type: "image", source: { type: "url", url: "https://x/y.png" } },
            {
              type: "tool_result",
              tool_use_id: "t",
              content: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: "BBBB" } }],
            },
            { type: "document", source: { type: "file", file_id: "f" } },
          ],
        },
      ],
    };
    const { mediaItems, media } = walkRequest(body);
    // only inline media counts for media=warn|block: URL/file sources are not in the body the DLP sees
    expect(media).toEqual({ images: 1, pdfs: 1 });
    expect(mediaItems.map((m) => [m.kind, m.mediaType, m.data])).toEqual([
      ["image", "image/jpeg", "AAAA"],
      ["pdf", "application/pdf", "BBBB"],
    ]);
    mediaItems[0]?.set("CCCC", "image/png");
    expect(body.messages[0]?.content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "CCCC" } });
  });
});

// ------------------------------------------------------------ handler with a fake sidecar
const calls: string[] = [];
let sidecarDown = false;
const sidecar = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    calls.push(path);
    if (sidecarDown) return new Response("down", { status: 500 });
    const body = (await req.json()) as { masks?: { label: string }[]; data?: string };
    if (path === "/ocr/image") {
      const data = (body as { data?: string }).data ?? "";
      // "QU5J…": an animated image whose scanned first frame holds nothing
      if (data.startsWith("QU5J")) return Response.json({ frames: 3, lines: [line("Hello", "world")] });
      if (data.startsWith("U1RJ")) return Response.json({ frames: 1, lines: [line("Hello", "world")] });
      return Response.json({ lines: [line("Họ", "và", "tên:", "Trần", "Thị", "Bảo", "Ngọc"), line("SĐT:", "0912345678")] });
    }
    if (path === "/render/image")
      return Response.json({ data: `REDACTED:${body.masks?.map((m) => m.label).join("|")}`, media_type: "image/png" });
    if (path === "/pdf/words") return Response.json({ pages: [{ lines: [line("CCCD:", "079198012345")] }] });
    if (path === "/pdf/redact") return Response.json({ data: `PDF:${body.masks?.map((m) => m.label).join("|")}` });
    return new Response("?", { status: 404 });
  },
});
const seen: string[] = [];
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    seen.push(await req.text());
    return Response.json({ ok: true });
  },
});
const proxies: { stop(): Promise<void> }[] = [];
afterAll(async () => {
  for (const p of proxies) await p.stop();
  sidecar.stop(true);
  upstream.stop(true);
});
function proxy(media: "redact" | "warn") {
  const p = startProxy(
    resolveConfig({
      port: 0,
      upstream: `http://127.0.0.1:${upstream.port}`,
      log: "quiet",
      media,
      ocr: { url: `http://127.0.0.1:${sidecar.port}` },
    }),
    new Vault(KEY),
  );
  proxies.push(p);
  return `http://127.0.0.1:${p.server.port}`;
}
const req = (data = "SU1H") =>
  JSON.stringify({
    model: "m",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Khách Trần Thị Bảo Ngọc" },
          { type: "image", source: { type: "base64", media_type: "image/png", data } },
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: "UERG" } },
        ],
      },
    ],
  });

describe("media=redact", () => {
  test("images and PDFs are replaced; tokens match the text's tokens", async () => {
    seen.length = 0;
    calls.length = 0;
    const base = proxy("redact");
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body: req() });
    expect(r.status).toBe(200);
    const sent = JSON.parse(seen[0] as string);
    const textToken = (sent.messages[0].content[0].text as string).match(/PII_NAME_[a-z]{8}/)?.[0];
    const blocks = sent.messages[0].content as { type: string; text?: string; source?: { data: string } }[];
    expect(blocks.map((b) => b.type)).toEqual(["text", "image", "text", "document", "text"]);
    expect(blocks[2]?.text).toMatch(/^\[pii-proxy\] Values hidden in the image above: PII_NAME_[a-z]{8}, PII_PHONE_[a-z]{8}$/);
    expect(blocks[4]?.text).toMatch(/^\[pii-proxy\] Values hidden in the document above: PII_ID_[a-z]{8}$/);
    const img = blocks[1]?.source?.data as string;
    expect(img.startsWith("REDACTED:")).toBe(true);
    expect(img).toContain(textToken as string);
    expect(img).toMatch(/PII_PHONE_[a-z]{8}/);
    expect(blocks[3]?.source?.data).toMatch(/^PDF:PII_ID_[a-z]{8}$/);
    expect(calls).toEqual(["/ocr/image", "/render/image", "/pdf/words", "/pdf/redact"]);
  });

  test("an animated image is re-rendered (other frames dropped) even when its first frame holds nothing", async () => {
    calls.length = 0;
    seen.length = 0;
    const base = proxy("redact");
    const one = (data: string) =>
      JSON.stringify({
        model: "m",
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/gif", data } }] }],
      });
    await fetch(`${base}/v1/messages`, { method: "POST", body: one("QU5JTUFURUQ") });
    expect(calls).toEqual(["/ocr/image", "/render/image"]);
    expect(JSON.parse(seen[0] as string).messages[0].content[0].source).toEqual({
      type: "base64",
      media_type: "image/png",
      data: "REDACTED:",
    });
    calls.length = 0;
    await fetch(`${base}/v1/messages`, { method: "POST", body: one("U1RJTEw") });
    expect(calls).toEqual(["/ocr/image"]); // a still image with nothing found is forwarded unchanged
  });

  test("the second turn is served from the cache with identical bytes", async () => {
    seen.length = 0;
    calls.length = 0;
    const base = proxy("redact");
    await fetch(`${base}/v1/messages`, { method: "POST", body: req("QUJD") });
    await fetch(`${base}/v1/messages`, { method: "POST", body: req("QUJD") });
    expect(seen[0]).toBe(seen[1] as string);
    expect(calls.filter((c) => c === "/ocr/image")).toHaveLength(1);
  });

  test("fails closed when the sidecar errors", async () => {
    seen.length = 0;
    sidecarDown = true;
    const base = proxy("redact");
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body: req("WFla") });
    sidecarDown = false;
    expect(r.status).toBe(503);
    expect(seen).toHaveLength(0);
  });

  test("media=warn does not call the sidecar", async () => {
    calls.length = 0;
    const base = proxy("warn");
    await fetch(`${base}/v1/messages`, { method: "POST", body: req("Wlpa") });
    expect(calls).toHaveLength(0);
  });
});
