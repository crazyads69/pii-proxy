// media=redact end to end: Claude Code-shaped request with screenshots and a PDF
//   client -> pii-proxy -> mock upstream, with sidecar/server.py doing OCR/PDF work.
// What reaches the upstream is read back like a DLP would (Tesseract + RapidOCR on
// every image, PyMuPDF text/metadata/fields + OCR on every PDF page) and must not
// contain any raw value. Also: same bytes on every turn and after a restart
// (prompt cache), cache hits, fail-closed when the sidecar is down.
// Run: bun run test/e2e/media-e2e.ts
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../../src/config";
import { startProxy } from "../../src/proxy/server";
import { Vault } from "../../src/vault";

const ROOT = join(import.meta.dir, "../..");
const SIDECAR = 18_790;
const MOCK = 19_968;
const PX = 18_759;
const dir = mkdtempSync(join(tmpdir(), "media-e2e-"));
const RAW = JSON.parse(spawnSync("python3", [join(import.meta.dir, "media/make_fixtures.py"), dir], { encoding: "utf8" }).stdout) as Record<
  string,
  string
>;
const b64 = (f: string) => readFileSync(join(dir, f)).toString("base64");

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

function startSidecar(): ChildProcess {
  return spawn("python3", [join(ROOT, "sidecar/server.py")], {
    env: { ...process.env, SIDECAR_PORT: String(SIDECAR) },
    stdio: ["ignore", "ignore", "pipe"],
  });
}
async function waitHealth(url: string) {
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(url)
        .then((r) => r.ok)
        .catch(() => false)
    )
      return true;
    await Bun.sleep(250);
  }
  return false;
}

const bodies: string[] = [];
const mock = Bun.serve({
  port: MOCK,
  hostname: "127.0.0.1",
  async fetch(req) {
    bodies.push(await req.text());
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: "m",
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  },
});

const request = JSON.stringify({
  model: "claude-opus-5-5",
  max_tokens: 1024,
  messages: [
    { role: "user", content: [{ type: "text", text: `Vì sao khách ${RAW.name} bị FAILED? Xem ảnh chụp và biên bản.` }] },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/tmp/form.png" } },
        { type: "tool_use", id: "toolu_2", name: "Read", input: { file_path: "/tmp/doc.pdf" } },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: b64("form.png") } },
            { type: "image", source: { type: "base64", media_type: "image/png", data: b64("terminal.png") } },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64("retina.jpg") } },
          ],
        },
        {
          type: "tool_result",
          tool_use_id: "toolu_2",
          content: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64("doc.pdf") } }],
        },
      ],
    },
  ],
});

const keyFile = join(dir, "k");
const cfg = resolveConfig({
  port: PX,
  upstream: `http://127.0.0.1:${MOCK}`,
  keyFile,
  log: "info",
  media: "redact",
  ocr: { url: `http://127.0.0.1:${SIDECAR}` },
});
const send = () =>
  fetch(`http://127.0.0.1:${PX}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: request });

const sidecar = startSidecar();
if (!(await waitHealth(`http://127.0.0.1:${SIDECAR}/health`))) throw new Error("sidecar did not start");

console.log("=== media=redact: 3 screenshots (light form, dark terminal, 2x JPEG) + PDF (text page, form field, scanned page, metadata)");
let proxy = startProxy(cfg, new Vault(Vault.loadOrCreateKey(keyFile)));
let t0 = performance.now();
const r1 = await send();
const first = performance.now() - t0;
t0 = performance.now();
const r2 = await send();
const second = performance.now() - t0;
await proxy.stop();
proxy = startProxy(cfg, new Vault(Vault.loadOrCreateKey(keyFile)));
const r3 = await send();
await proxy.stop();

check(
  "requests forwarded",
  [r1, r2, r3].every((r) => r.status === 200),
  `${bodies.length} upstream requests`,
);
check(
  "turn 2 re-sends identical bytes (cache hit)",
  bodies[0] === bodies[1],
  `first ${first.toFixed(0)} ms, cached ${second.toFixed(0)} ms`,
);
check("after a proxy restart the media redacts to identical bytes", bodies[0] === bodies[2]);

if (process.env.MEDIA_DUMP) await Bun.write(process.env.MEDIA_DUMP, bodies[0] as string);
const read = spawnSync("python3", [join(import.meta.dir, "media/read_back.py")], {
  input: bodies[0],
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const items = JSON.parse(read.stdout) as Record<string, string | number>[];
const norm = (s: string) => s.normalize("NFC");
const digits = (s: string) => s.replace(/\D/g, "");
for (const it of items) {
  const texts = Object.entries(it)
    .filter(([k]) => !["kind", "media_type", "embedded"].includes(k))
    .map(([, v]) => norm(String(v)));
  const all = texts.join("\n");
  const allDigits = texts.map(digits).join("|");
  const leaked = Object.values(RAW).filter((v) => {
    if (/^[\d ]+$/.test(v)) return allDigits.includes(digits(v));
    return all.includes(norm(v)) || all.includes(norm(v).replace(/\s+/g, ""));
  });
  const painted = (all.match(/PII[_ ][A-Z]+/g) ?? []).length;
  check(
    `${it.kind} ${it.media_type}: no raw value readable by Tesseract/RapidOCR${it.kind === "document" ? "/PDF text/metadata/fields" : ""}`,
    leaked.length === 0,
    leaked.length ? `leaked: ${leaked.join(", ")}` : `${painted} painted labels read back`,
  );
  if (it.kind === "document")
    check("PDF: no attachments, metadata cleared", Number(it.embedded) === 0 && !String(it.metadata).includes(RAW.name as string));
}
const textToken = (JSON.parse(bodies[0] as string).messages[0].content[0].text as string).match(/PII_NAME_[a-z]{8}/)?.[0];
check("the name in the user text is tokenized", Boolean(textToken), textToken);

console.log("\n=== sidecar down");
sidecar.kill("SIGTERM");
await Bun.sleep(500);
bodies.length = 0;
proxy = startProxy({ ...cfg }, new Vault(Vault.loadOrCreateKey(keyFile)));
const fresh = JSON.parse(request);
fresh.messages[2].content[0].content[0].source.data = Buffer.from(readFileSync(join(dir, "form.png")))
  .toString("base64")
  .replace(/A$/, "B"); // uncached bytes
const r4 = await fetch(`http://127.0.0.1:${PX}/v1/messages`, { method: "POST", body: JSON.stringify(fresh) });
await proxy.stop();
check("fail closed: 503 and nothing forwarded", r4.status === 503 && bodies.length === 0, (await r4.text()).slice(0, 140));

mock.stop(true);
rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL MEDIA CHECKS PASSED");
process.exit(failures ? 1 : 0);
