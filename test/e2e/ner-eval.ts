// Does the NER sidecar add recall over the built-in name regexes, and at what false-positive cost?
// Labeled synthetic set: person names in 8 contexts + sentences with no person (capitalized product,
// place and tech words). Run: bun run test/e2e/ner-eval.ts [n-per-kind=60]
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { resolveConfig } from "../../src/config";
import { detect } from "../../src/detect/detect";
import type { Span } from "../../src/detect/types";
import { NerClient } from "../../src/ner/client";

const N = Number(process.argv[2] ?? 60);
const PORT = 18_793;
let seed = 11;
const rnd = () => {
  seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)] as T;
const SUR = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Võ", "Đặng", "Bùi", "Đỗ", "Ngô", "Dương", "Lý"];
const RARE = ["Quách", "Kiều", "Mạc", "Lương", "Tôn", "Thái", "Lạc", "Âu", "Khúc", "Diệp", "Ninh", "Tăng", "Giang"];
const MID = ["Văn", "Thị", "Minh", "Ngọc", "Đức", "Thanh", "Hữu", "Quốc", "Thu", "Kim", "Gia"];
const GIV = [
  "An",
  "Bình",
  "Châu",
  "Dũng",
  "Hà",
  "Khoa",
  "Linh",
  "Nam",
  "Phúc",
  "Quân",
  "Tâm",
  "Vy",
  "Hưng",
  "Trang",
  "Yến",
  "Tuấn",
  "Trí",
  "Nghi",
  "Huệ",
];
const strip = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");
const full = () => `${pick(SUR)} ${pick(MID)} ${pick(GIV)}`;

type Case = { kind: string; text: string; gold?: string };
const POS: Record<string, () => Case> = {
  "full name, common surname": () => {
    const n = full();
    return {
      kind: "",
      text: pick([`Khách hàng ${n} báo lỗi eKYC.`, `Gửi email cho ${n} trước 5h.`, `${n} đã xác thực thành công.`]),
      gold: n,
    };
  },
  "rare surname": () => {
    const n = `${pick(RARE)} ${pick(MID)} ${pick(GIV)}`;
    return { kind: "", text: pick([`Khách hàng ${n} báo lỗi eKYC.`, `Ticket của ${n} chưa xử lý.`, `Hồ sơ ${n} bị từ chối.`]), gold: n };
  },
  "given name after honorific": () => {
    const g = pick(GIV);
    return { kind: "", text: pick([`nhờ anh ${g} kiểm tra lại log`, `chị ${g} vừa gọi tổng đài`, `Em đã báo bạn ${g} rồi.`]), gold: g };
  },
  "lowercase full name": () => {
    const n = full().toLowerCase();
    return { kind: "", text: pick([`chuyển cho ${n} 5 triệu`, `tên khách là ${n} nhé`]), gold: n };
  },
  "no diacritics": () => {
    const n = strip(full());
    return { kind: "", text: pick([`Customer ${n} failed liveness check.`, `Khach hang ${n} bao loi`]), gold: n };
  },
  "English sentence": () => {
    const n = full();
    return { kind: "", text: pick([`Please ask ${n} to re-upload the ID card.`, `Assigned to ${n} yesterday.`]), gold: n };
  },
  UPPERCASE: () => {
    const n = full().toUpperCase();
    return { kind: "", text: pick([`NGƯỜI NHẬN: ${n}`, `CHỦ TÀI KHOẢN ${n}`]), gold: n };
  },
  "inside log line": () => {
    const n = full();
    return { kind: "", text: `2026-12-12T09:01:11Z INFO ekyc.verify customer="${n}" result=FAILED`, gold: n };
  },
};
const NEG = [
  "Deploy Acme Portal lên Cloud Run sau khi merge PR.",
  "Lỗi Face Mismatch xảy ra nhiều ở Hà Nội và Đà Nẵng.",
  "Admin Portal và Billing Portal dùng chung Next.js App Router.",
  "Chi nhánh Phường Bến Thành, Quận 1 mở cửa lúc 8h.",
  "Cập nhật Strapi lên bản mới, kiểm tra Redis Cache.",
  "Gọi API Vertex AI qua Cloudflare Zero Trust.",
  "Thông báo: Hệ Thống Bảo Trì Từ 22h Đến 23h.",
  "Error: Connection Refused When Calling Payment Service",
  "Đọc Nghị Định 356 về Bảo Vệ Dữ Liệu Cá Nhân.",
  "Chạy Unit Test và Integration Test trước Release.",
  "Mở Visual Studio Code rồi chạy Bun Test.",
  "Báo Cáo Doanh Thu Quý Ba gửi Ban Giám Đốc.",
];

const cases: Case[] = [];
for (const [kind, gen] of Object.entries(POS)) for (let i = 0; i < N; i++) cases.push({ ...gen(), kind });
for (let i = 0; i < N * 2; i++) cases.push({ kind: "no person", text: pick(NEG) });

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
const cfg = resolveConfig({ keyFile: "/tmp/ner-eval.key", ner: { enabled: true, url: `http://127.0.0.1:${PORT}` } });
const ner = new NerClient(cfg.ner!);
const t0 = performance.now();
const nerSpans = await ner.detect(cases.map((c) => c.text));
const nerMs = performance.now() - t0;
sidecar.kill("SIGTERM");

const covered = (spans: Span[], c: Case) => {
  const at = c.text.indexOf(c.gold as string);
  const end = at + (c.gold as string).length;
  // all characters of the name are inside NAME/redacted spans
  return (
    spans.some((s) => s.start <= at && s.end >= end) ||
    spans.filter((s) => s.start < end && s.end > at).reduce((n, s) => n + Math.min(end, s.end) - Math.max(at, s.start), 0) >= end - at
  );
};
const rows = new Map<string, { n: number; regex: number; both: number }>();
cases.forEach((c, i) => {
  const regex = detect(c.text, cfg.detectors).filter((s) => !s.protect && s.type !== "TOKEN");
  const names = (spans: Span[]) => spans.filter((s) => s.type === "NAME" || s.type === "PERSON");
  const both = [...regex, ...(nerSpans[i] ?? [])];
  const r = rows.get(c.kind) ?? { n: 0, regex: 0, both: 0 };
  r.n++;
  if (c.gold) {
    if (covered(regex, c)) r.regex++;
    if (covered(both, c)) r.both++;
  } else {
    if (names(regex).length) r.regex++;
    if (names(both).length) r.both++;
  }
  rows.set(c.kind, r);
});
console.log(`NER: ${cfg.ner!.url} — ${cases.length} sentences in ${nerMs.toFixed(0)} ms\n`);
console.log("| context | n | regex only | regex + NER |");
console.log("|---|---|---|---|");
for (const [k, r] of rows) {
  const pct = (x: number) => `${((100 * x) / r.n).toFixed(0)}%`;
  console.log(`| ${k}${k === "no person" ? " (false positive rate)" : " (recall)"} | ${r.n} | ${pct(r.regex)} | ${pct(r.both)} |`);
}
