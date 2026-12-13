/** Tiny argv parser: `--flag`, `--key value`, `--key=value`, `--no-flag`, positionals, and `--` passthrough. */
export interface Args {
  _: string[];
  rest: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set(["config", "c", "port", "python", "version", "ca", "lines", "home"]);

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], rest: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2) as [string, string | undefined];
      if (v !== undefined) out.flags[k] = v;
      else if (k.startsWith("no-")) out.flags[k.slice(3)] = false;
      else if (VALUE_FLAGS.has(k) && i + 1 < argv.length) out.flags[k] = argv[++i] as string;
      else out.flags[k] = true;
    } else if (a === "-c" && i + 1 < argv.length) out.flags.config = argv[++i] as string;
    else if (a === "-h") out.flags.help = true;
    else if (a === "-v") out.flags.version = true;
    else if (a === "-y") out.flags.yes = true;
    else out._.push(a);
  }
  return out;
}

export const str = (v: string | boolean | undefined): string | undefined => (typeof v === "string" ? v : undefined);
