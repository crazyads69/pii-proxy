import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SIDECAR_FILES } from "../sidecar/assets";
import { paths } from "./paths";
import { dim, step } from "./ui";

type Env = Record<string, string | undefined>;

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

export interface PythonInfo {
  exe: string;
  version: [number, number];
}

export function findPython(preferred?: string): PythonInfo | undefined {
  for (const exe of [preferred, "python3", "python"].filter(Boolean) as string[]) {
    const r = spawnSync(exe, ["-c", "import sys;print(sys.version_info[0], sys.version_info[1])"], { encoding: "utf8" });
    if (r.status !== 0) continue;
    const [maj, min] = r.stdout.trim().split(" ").map(Number) as [number, number];
    return { exe, version: [maj, min] };
  }
  return undefined;
}

export function tesseractLangs(): string[] | undefined {
  const r = spawnSync("tesseract", ["--list-langs"], { encoding: "utf8" });
  if (r.status !== 0 && !r.stdout) return undefined;
  return `${r.stdout}`
    .split("\n")
    .slice(1)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function tesseractHint(): string {
  return process.platform === "darwin"
    ? "brew install tesseract tesseract-lang"
    : "sudo apt install tesseract-ocr tesseract-ocr-vie   (Fedora: sudo dnf install tesseract tesseract-langpack-vie)";
}

/** Whether the files on disk match the ones embedded in this binary. */
export function sidecarFilesCurrent(env: Env = process.env): boolean {
  const p = paths(env);
  return Object.entries(SIDECAR_FILES).every(([name, text]) => {
    const f = join(p.sidecarDir, name);
    return existsSync(f) && readFileSync(f, "utf8") === text;
  });
}

export function sidecarInstalled(env: Env = process.env): boolean {
  const p = paths(env);
  return existsSync(p.venvPython) && existsSync(p.sidecarScript);
}

export interface SidecarSetupOptions {
  python?: string;
  /** Also install rapidocr + onnxruntime. */
  extra?: boolean;
  quiet?: boolean;
  /** Pip index/cert settings come from the environment (PIP_INDEX_URL, PIP_CERT, ...). */
  env?: Env;
}

/**
 * Writes the embedded sidecar files to ~/.pii-proxy/sidecar, creates
 * ~/.pii-proxy/venv and installs the requirements. Re-running is cheap: pip
 * runs again only when requirements.txt changed (e.g. after an upgrade).
 */
export function setupSidecar(opts: SidecarSetupOptions = {}): { warnings: string[] } {
  const env = opts.env ?? process.env;
  const p = paths(env);
  const say = (m: string) => {
    if (!opts.quiet) step(m);
  };
  const warnings: string[] = [];

  const py = findPython(opts.python);
  if (!py) throw new Error("python3 not found (3.10+ required). macOS: brew install python; Ubuntu: sudo apt install python3 python3-venv");
  if (py.version[0] < 3 || (py.version[0] === 3 && py.version[1] < 10)) {
    throw new Error(`python ${py.version.join(".")} found; 3.10+ is required`);
  }

  const langs = tesseractLangs();
  if (!langs) warnings.push(`tesseract not found — OCR of images/PDF scans will fail. Install: ${tesseractHint()}`);
  else if (!langs.includes("vie")) warnings.push(`tesseract has no Vietnamese data ('vie'). Install: ${tesseractHint()}`);

  mkdirSync(p.sidecarDir, { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(SIDECAR_FILES)) writeFileSync(join(p.sidecarDir, name), text);
  chmodSync(p.sidecarScript, 0o755);
  say(`sidecar files → ${p.sidecarDir}`);

  if (!existsSync(p.venvPython)) {
    say(`creating virtualenv ${p.venv} (python ${py.version.join(".")})`);
    const r = spawnSync(py.exe, ["-m", "venv", p.venv], { encoding: "utf8", env });
    if (r.status !== 0) {
      throw new Error(`python -m venv failed: ${r.stderr.trim()} (Ubuntu: sudo apt install python3-venv)`);
    }
  }

  const reqs = (SIDECAR_FILES["requirements.txt"] as string) + (opts.extra ? "\nrapidocr>=3.10,<4\nonnxruntime>=1.18\n" : "");
  const stamp = join(p.sidecarDir, ".installed-requirements.sha256");
  const want = sha256(reqs);
  if (!existsSync(stamp) || readFileSync(stamp, "utf8").trim() !== want) {
    const reqFile = join(p.sidecarDir, ".requirements.resolved.txt");
    writeFileSync(reqFile, reqs);
    say("installing Python packages (pillow, pymupdf, underthesea)…");
    const r = spawnSync(p.venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", reqFile], {
      encoding: "utf8",
      env,
      stdio: opts.quiet ? "pipe" : ["ignore", "inherit", "inherit"],
    });
    if (r.status !== 0) {
      throw new Error(
        `pip install failed${r.stderr ? `: ${r.stderr.trim().split("\n").slice(-3).join(" ")}` : ""}. Behind TLS inspection set PIP_CERT to your corporate root (e.g. Cloudflare's installed_cert.pem) and retry.`,
      );
    }
    writeFileSync(stamp, `${want}\n`);
  } else say(dim("Python packages already up to date"));

  const check = spawnSync(p.venvPython, ["-c", "import PIL, pymupdf, underthesea"], { encoding: "utf8", env });
  if (check.status !== 0) throw new Error(`sidecar packages do not import: ${check.stderr.trim().split("\n").at(-1)}`);
  return { warnings };
}
