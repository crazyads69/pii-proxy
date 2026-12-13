import { TOKEN_PREFIX, tokenRegex } from "../token";
import type { Vault } from "../vault";

export interface RestoreOptions {
  /** Restore tokens in text blocks shown to the user. */
  text: boolean;
  /** Restore tokens in tool_use input, so tools act on real values. */
  toolInput: boolean;
}

/**
 * Longest suffix of a chunk that could be the start of a token split across
 * two streaming deltas ("P", "PII_", "PII_EMAIL_qkdm", ...). A complete token
 * never matches because the suffix part is capped at 7 letters.
 */
const PARTIAL_TOKEN_TAIL = /P(?:I(?:I(?:_(?:[A-Z]{1,16}(?:_[a-z]{0,7})?)?)?)?)?$/;
const MAX_PARTIAL = 28;

export function restoreText(s: string, vault: Vault): string {
  if (!s.includes(TOKEN_PREFIX)) return s;
  return s.replace(tokenRegex(), (t) => vault.valueOf(t) ?? t);
}

/** For raw JSON text (`input_json_delta.partial_json`): the value is JSON-escaped. */
export function restoreJsonFragment(s: string, vault: Vault): string {
  if (!s.includes(TOKEN_PREFIX)) return s;
  return s.replace(tokenRegex(), (t) => {
    const v = vault.valueOf(t);
    return v === undefined ? t : JSON.stringify(v).slice(1, -1);
  });
}

/** Splits `pending` into a part safe to emit and a tail to hold back. */
export function splitHoldback(pending: string): [emit: string, keep: string] {
  // A held-back tail starts with "P" and is at most "PII_" + 16 + "_" + 7 = 28
  // chars, so only the last 28 chars can matter.
  const i = pending.lastIndexOf("P");
  if (i === -1 || pending.length - i > MAX_PARTIAL) return [pending, ""];
  const m = PARTIAL_TOKEN_TAIL.exec(pending.slice(Math.max(0, pending.length - MAX_PARTIAL)));
  if (!m) return [pending, ""];
  const cut = pending.length - m[0].length;
  return [pending.slice(0, cut), pending.slice(cut)];
}

export function restoreDeep<T>(v: T, vault: Vault): T {
  if (typeof v === "string") return restoreText(v, vault) as T;
  if (Array.isArray(v)) return v.map((x) => restoreDeep(x, vault)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = restoreDeep(x, vault);
    return out as T;
  }
  return v;
}

/**
 * Non-streaming `/v1/messages` response. Thinking blocks are not restored:
 * their signature covers the tokenized text the model produced.
 */
export function restoreMessage(msg: unknown, vault: Vault, opts: RestoreOptions): unknown {
  if (!msg || typeof msg !== "object" || !Array.isArray((msg as { content?: unknown }).content)) return msg;
  for (const block of (msg as { content: Record<string, unknown>[] }).content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && opts.text && typeof block.text === "string") {
      block.text = restoreText(block.text, vault);
    } else if ((block.type === "tool_use" || block.type === "server_tool_use") && opts.toolInput) {
      block.input = restoreDeep(block.input, vault);
    }
  }
  return msg;
}
