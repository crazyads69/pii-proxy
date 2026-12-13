import type { Vault } from "../vault";
import { type RestoreOptions, restoreJsonFragment, restoreText, splitHoldback } from "./restore";

type BlockKind = "text" | "json" | "other";

interface BlockState {
  kind: BlockKind;
  /** Possible token prefix held back from the previous delta. */
  pending: string;
}

const encoder = new TextEncoder();

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function flushDelta(index: number, st: BlockState, vault: Vault): string {
  if (!st.pending) return "";
  const delta =
    st.kind === "text"
      ? { type: "text_delta", text: restoreText(st.pending, vault) }
      : { type: "input_json_delta", partial_json: restoreJsonFragment(st.pending, vault) };
  st.pending = "";
  return frame("content_block_delta", { type: "content_block_delta", index, delta });
}

/**
 * Restores tokens in an Anthropic Messages SSE stream.
 *
 * Only `text_delta` (text blocks) and `input_json_delta` (tool_use blocks) are
 * rewritten. A token can be split across deltas, so a possible token prefix at
 * the end of a delta is held back and emitted with the next delta of the same
 * block, or right before its `content_block_stop`. Every other event — ping,
 * message_*, thinking/signature deltas, safeguard results, unknown future
 * events — is forwarded unchanged as soon as it is complete.
 */
export function restoreSse(vault: Vault, opts: RestoreOptions): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const blocks = new Map<number, BlockState>();
  let buf = "";

  const handle = (raw: string): string => {
    const passthrough = `${raw}\n\n`;
    if (!raw.includes("content_block_")) return passthrough; // fast path: ping, message_*
    let event = "";
    const dataLines: string[] = [];
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (!event.startsWith("content_block_")) return passthrough;

    let data: { index?: number; content_block?: Record<string, unknown>; delta?: Record<string, unknown> };
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      return passthrough;
    }
    const index = data.index;
    if (typeof index !== "number") return passthrough;

    if (event === "content_block_start") {
      const type = data.content_block?.type;
      const kind: BlockKind =
        type === "text" && opts.text ? "text" : (type === "tool_use" || type === "server_tool_use") && opts.toolInput ? "json" : "other";
      blocks.set(index, { kind, pending: "" });
      const initial = data.content_block?.text;
      if (kind === "text" && typeof initial === "string" && initial.includes("PII_") && data.content_block) {
        data.content_block.text = restoreText(initial, vault);
        return frame(event, data);
      }
      return passthrough;
    }

    const st = blocks.get(index);
    if (event === "content_block_delta") {
      const d = data.delta;
      if (!st || st.kind === "other" || !d) return passthrough;
      const field =
        st.kind === "text" && d.type === "text_delta"
          ? "text"
          : st.kind === "json" && d.type === "input_json_delta"
            ? "partial_json"
            : undefined;
      if (!field || typeof d[field] !== "string") return passthrough;
      const [emit, keep] = splitHoldback(st.pending + (d[field] as string));
      st.pending = keep;
      if (!emit) return "";
      d[field] = field === "text" ? restoreText(emit, vault) : restoreJsonFragment(emit, vault);
      return frame(event, data);
    }

    if (event === "content_block_stop") {
      const out = st ? flushDelta(index, st, vault) : "";
      blocks.delete(index);
      return out + passthrough;
    }
    return passthrough;
  };

  const drain = (final: boolean): string => {
    // "\r\n" split across chunks stays as a trailing "\r" until the "\n" arrives
    if (buf.includes("\r\n")) buf = buf.replace(/\r\n/g, "\n");
    let out = "";
    let start = 0;
    for (let i = buf.indexOf("\n\n"); i !== -1; i = buf.indexOf("\n\n", start)) {
      const raw = buf.slice(start, i);
      start = i + 2;
      if (raw.trim()) out += handle(raw);
    }
    buf = buf.slice(start);
    if (final) {
      if (buf.trim()) out += handle(buf.replace(/\n+$/, ""));
      buf = "";
      // Upstream ended mid-block: release anything held back.
      for (const [index, st] of blocks) out += flushDelta(index, st, vault);
      blocks.clear();
    }
    return out;
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      const out = drain(false);
      if (out) controller.enqueue(encoder.encode(out));
    },
    flush(controller) {
      buf += decoder.decode();
      const out = drain(true);
      if (out) controller.enqueue(encoder.encode(out));
    },
  });
}
