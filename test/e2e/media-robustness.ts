// Leak rate of media=redact on N random screenshots (fonts, sizes 11-22 px, light/dark
// themes, 1x/2x, PNG/JPEG, form/JSON/log/table/prose layouts, many value formats).
// Each redacted image is read back with Tesseract and RapidOCR, both polarities.
// A leak = any raw value (digits compared without separators) readable by either.
// Run: bun run test/e2e/media-robustness.ts [n=80] [seed=7]
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../../src/config";
import { MediaRedactor } from "../../src/media/redactor";
import { Redactor } from "../../src/redact/redactor";
import type { MediaItem } from "../../src/redact/walker";
import { Vault } from "../../src/vault";

const N = Number(process.argv[2] ?? 80);
const SEED = Number(process.argv[3] ?? 7);
const PORT = 18_791;
const dir = mkdtempSync(join(tmpdir(), "media-rob-"));
interface Fixture {
  file: string;
  media_type: string;
  values: string[];
  benign: string[];
  layout: string;
  size: number;
  scale: number;
  font: string;
  dark: boolean;
}
const fx = JSON.parse(
  spawnSync("python3", [join(import.meta.dir, "media/make_random.py"), dir, String(N), String(SEED)], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  }).stdout,
) as Fixture[];

const sidecar: ChildProcess = spawn("python3", [join(import.meta.dir, "../../sidecar/server.py")], {
  env: { ...process.env, SIDECAR_PORT: String(PORT) },
  stdio: "ignore",
});
for (let i = 0; i < 120; i++) {
  if (
    await fetch(`http://127.0.0.1:${PORT}/health`)
      .then((r) => r.ok)
      .catch(() => false)
  )
    break;
  await Bun.sleep(250);
}

const cfg = resolveConfig({ keyFile: join(dir, "k"), media: "redact", ocr: { url: `http://127.0.0.1:${PORT}` } });
const vault = new Vault(Vault.loadOrCreateKey(join(dir, "k")));
const media = new MediaRedactor(
  new Redactor(vault, { detectors: cfg.detectors, sticky: true, cacheEntries: 1000, actions: cfg.actions }),
  cfg.ocr,
);

const out: { data: string; media_type: string }[] = [];
const times: number[] = [];
for (const f of fx) {
  const item: MediaItem = {
    kind: "image",
    mediaType: f.media_type,
    data: readFileSync(f.file).toString("base64"),
    annotate() {},
    set(data, mt) {
      this.data = data;
      this.mediaType = mt;
    },
  };
  const t = performance.now();
  await media.redact([item]);
  times.push(performance.now() - t);
  out.push({ data: item.data, media_type: item.mediaType });
}
sidecar.kill("SIGTERM");

const read = JSON.parse(
  spawnSync("python3", [join(import.meta.dir, "media/ocr_read.py")], { input: JSON.stringify(out), encoding: "utf8", maxBuffer: 1 << 28 })
    .stdout,
) as { tesseract: string; rapidocr: string }[];

const digits = (s: string) => s.replace(/\D/g, "");
let values = 0;
let leaks = 0;
let benign = 0;
let benignKept = 0;
const leakRows: string[] = [];
fx.forEach((f, i) => {
  const r = read[i] as { tesseract: string; rapidocr: string };
  const text = `${r.tesseract}\n${r.rapidocr}`.normalize("NFC");
  const textDigits = text.split(/\n/).map(digits).join("|");
  const compact = text.replace(/\s+/g, "");
  for (const v of f.values) {
    values++;
    const numeric = /^[+\d .-]+$/.test(v);
    const hit = numeric ? textDigits.includes(digits(v).replace(/^84/, "")) : text.includes(v) || compact.includes(v.replace(/\s+/g, ""));
    if (hit) {
      leaks++;
      leakRows.push(`r${i} ${f.layout} ${f.font} ${f.size}px x${f.scale} ${f.dark ? "dark" : "light"} ${f.media_type}: ${v}`);
    }
  }
  for (const b of f.benign) {
    benign++;
    if (text.includes(b)) benignKept++;
  }
});
times.sort((a, b) => a - b);
console.log(`${N} screenshots (seed ${SEED}), ${values} PII/secret values`);
console.log(`  leaked (readable by Tesseract or RapidOCR after redaction): ${leaks} (${((100 * leaks) / values).toFixed(1)}%)`);
for (const l of leakRows) console.log(`    ${l}`);
console.log(`  ordinary words still readable (not over-masked): ${benignKept}/${benign} (${((100 * benignKept) / benign).toFixed(0)}%)`);
console.log(
  `  redaction time per image: p50 ${times[Math.floor(times.length / 2)]?.toFixed(0)} ms, p95 ${times[Math.floor(times.length * 0.95)]?.toFixed(0)} ms`,
);
rmSync(dir, { recursive: true, force: true });
process.exit(leaks ? 1 : 0);
