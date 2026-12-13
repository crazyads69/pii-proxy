const color = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code: number) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
export const green = wrap(32);
export const yellow = wrap(33);
export const red = wrap(31);
export const dim = wrap(2);
export const bold = wrap(1);

export type Level = "ok" | "warn" | "fail" | "info";
export interface Check {
  level: Level;
  name: string;
  detail?: string;
  fix?: string;
}

const MARK: Record<Level, string> = { ok: green("✔"), warn: yellow("!"), fail: red("✘"), info: dim("•") };

export function printCheck(c: Check): void {
  console.log(`${MARK[c.level]} ${c.name}${c.detail ? dim(` — ${c.detail}`) : ""}`);
  if (c.fix && c.level !== "ok") console.log(`    ${dim("→")} ${c.fix}`);
}

export function step(msg: string): void {
  console.log(`${bold("›")} ${msg}`);
}
