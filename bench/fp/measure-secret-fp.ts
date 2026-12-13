// Usage: bun run bench/fp/measure-secret-fp.ts <dir|file>...  (point it at secret-free code, e.g. node_modules)
// How many false positives would a "standalone high-entropy string" detector raise
// on real secret-free code, versus how many prefix-less secrets it would catch?
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { resolveConfig } from "../../src/config";
import { detect } from "../../src/detect/detect";

const roots = process.argv.slice(2);
const EXT = new Set([".ts", ".js", ".mjs", ".cjs", ".py", ".json", ".md", ".lock", ".toml", ".yaml", ".yml", ".txt", ".map"]);
const files: string[] = [];
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p);
    else if (st.size < 8_000_000 && (EXT.has(extname(n)) || n === "bun.lock")) files.push(p);
  }
};
for (const r of roots) statSync(r).isDirectory() ? walk(r) : files.push(r);

const entropy = (s: string) => {
  const f = new Map<string, number>();
  for (const c of s) f.set(c, (f.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of f.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
};
const CAND = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{20,}(?![A-Za-z0-9_+/=-])/g;
const mixed = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);
const VARIANTS = {
  "aggressive: len>=20, entropy>=3.5, a-z+A-Z+0-9": (s: string) => s.length >= 20 && mixed(s) && entropy(s) >= 3.5,
  "strict: len>=32, entropy>=4.5, a-z+A-Z+0-9, no / or .": (s: string) =>
    s.length >= 32 && !/[/.]/.test(s) && mixed(s) && entropy(s) >= 4.5,
  "hex: 32+ hex chars (Mailgun/Datadog-style keys)": (s: string) => /^[0-9a-f]{32,}$/i.test(s),
};
const stats = Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, { hits: 0, samples: [] as string[] }]));
const cfg = resolveConfig({ keyFile: "/tmp/pii-proxy-fp.key" }).detectors;
let current = 0;
const currentSamples: string[] = [];
let bytes = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  bytes += text.length;
  for (const m of text.matchAll(CAND)) {
    const s = m[0];
    for (const [k, fn] of Object.entries(VARIANTS)) {
      if (fn(s)) {
        stats[k]!.hits++;
        if (stats[k]!.samples.length < 6 && Math.random() < 0.002)
          stats[k]!.samples.push(`${s.slice(0, 44)}  (${f.split("/").slice(-2).join("/")})`);
      }
    }
  }
  for (const sp of detect(text, {
    ...cfg,
    name: false,
    keys: false,
    labels: false,
    context: false,
    card: false,
    cccd: false,
    phone: false,
    email: false,
    vehicleAndInsurance: false,
    location: false,
  })) {
    if (sp.type !== "SECRET") continue;
    current++;
    if (currentSamples.length < 8) currentSamples.push(`${sp.value.slice(0, 40)}  (${f.split("/").slice(-2).join("/")})`);
  }
}
const mb = bytes / 1e6;
console.log(`corpus: ${files.length} files, ${mb.toFixed(1)} MB of secret-free code/config/lockfiles\n`);
for (const [k, v] of Object.entries(stats)) {
  console.log(`${k}\n  false positives: ${v.hits} (${(v.hits / mb).toFixed(1)}/MB)`);
  for (const s of v.samples) console.log(`    e.g. ${s}`);
}
console.log(`\ncurrent pii-proxy secrets detector (prefix/URL/auth/name rules)\n  hits: ${current} (${(current / mb).toFixed(2)}/MB)`);
for (const s of currentSamples) console.log(`    ${s}`);

// recall on prefix-less secrets placed with no hinting name
const rnd = (alpha: string, n: number) => Array.from({ length: n }, () => alpha[Math.floor(Math.random() * alpha.length)]).join("");
const A62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const kinds: Record<string, () => string> = {
  "random alnum 32": () => rnd(A62, 32),
  "random alnum 40": () => rnd(A62, 40),
  "base64 32 bytes": () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  "hex 32": () => rnd("0123456789abcdef", 32),
};
console.log('\nrecall on 1000 prefix-less secrets each, in `curl -d \'{"x":"<secret>"}\'` (no hinting name):');
for (const [name, gen] of Object.entries(kinds)) {
  const row = [`  ${name.padEnd(16)}`];
  const vals = Array.from({ length: 1000 }, gen);
  for (const [k, fn] of Object.entries(VARIANTS)) row.push(`${k.split(":")[0]} ${vals.filter((v) => fn(v)).length / 10}%`);
  const cur =
    vals.filter((v) => detect(`curl -d '{"x":"${v}"}'`, { ...cfg, keys: false, name: false }).some((s) => s.type === "SECRET")).length / 10;
  row.push(`current ${cur}%`);
  console.log(row.join(" | "));
}
