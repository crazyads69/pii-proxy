import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { restoreJsonFragment, restoreMessage, restoreText, splitHoldback } from "../../src/restore/restore";
import { restoreSse } from "../../src/restore/sse";
import { Vault } from "../../src/vault";
import { KEY } from "../helpers";

const vault = new Vault(KEY);
const NAME = vault.tokenFor("NAME", 'Trần Thị "Bảo" Ngọc\\');
const EMAIL = vault.tokenFor("EMAIL", "bao@gmail.com");
const PHONE = vault.tokenFor("PHONE", "0912 345 678");
const VALUES: Record<string, string> = { [NAME]: 'Trần Thị "Bảo" Ngọc\\', [EMAIL]: "bao@gmail.com", [PHONE]: "0912 345 678" };

const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const startText = (index: number) =>
  ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
const startTool = (index: number) =>
  ev("content_block_start", {
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id: "toolu_1", name: "Write", input: {} },
  });
const textDelta = (index: number, text: string) =>
  ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text } });
const jsonDelta = (index: number, partial_json: string) =>
  ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const stop = (index: number) => ev("content_block_stop", { type: "content_block_stop", index });

function pieces(s: string, sizes: number[]) {
  const out: string[] = [];
  for (let i = 0, k = 0; i < s.length; k++) {
    const n = Math.max(1, sizes[k % sizes.length]);
    out.push(s.slice(i, i + n));
    i += n;
  }
  return out;
}

async function pipe(wire: string, chunkSizes: number[], opts = { text: true, toolInput: true }) {
  const bytes = new TextEncoder().encode(wire);
  const chunks: Uint8Array[] = [];
  for (let i = 0, k = 0; i < bytes.length; k++) {
    const n = Math.max(1, chunkSizes[k % chunkSizes.length]);
    chunks.push(bytes.slice(i, i + n));
    i += n;
  }
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  return new Response(src.pipeThrough(restoreSse(vault, opts))).text();
}

function parse(out: string) {
  const text: Record<number, string> = {};
  const json: Record<number, string> = {};
  const order: string[] = [];
  for (const block of out.split("\n\n").filter(Boolean)) {
    const event = /^event: (.*)$/m.exec(block)![1];
    const data = JSON.parse(/^data: (.*)$/m.exec(block)![1]);
    order.push(event);
    if (event === "content_block_delta" && data.delta.type === "text_delta") text[data.index] = (text[data.index] ?? "") + data.delta.text;
    if (event === "content_block_delta" && data.delta.type === "input_json_delta")
      json[data.index] = (json[data.index] ?? "") + data.delta.partial_json;
  }
  return { text, json, order };
}

describe("restore helpers", () => {
  test("restoreText / restoreJsonFragment / unknown token", () => {
    expect(restoreText(`hi ${EMAIL} PII_NAME_aaaaaaaa`, vault)).toBe("hi bao@gmail.com PII_NAME_aaaaaaaa");
    expect(JSON.parse(`"${restoreJsonFragment(NAME, vault)}"`)).toBe('Trần Thị "Bảo" Ngọc\\');
  });

  test.each([
    ["abc", ["abc", ""]],
    ["abc P", ["abc ", "P"]],
    ["x PII_", ["x ", "PII_"]],
    ["x PII_EMAIL_qkdm", ["x ", "PII_EMAIL_qkdm"]],
    [`x ${EMAIL}`, [`x ${EMAIL}`, ""]],
    ["Pizza", ["Pizza", ""]],
    ["PII_PHONE", ["", "PII_PHONE"]],
  ])("splitHoldback(%p)", (input, expected) => expect(splitHoldback(input)).toEqual(expected as [string, string]));

  test("property: emit+keep === input and keep is a token prefix", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), fc.constantFrom("", "P", "PI", "PII_", "PII_NA", `${EMAIL.slice(0, 20)}`), (s, tail) => {
        const [emit, keep] = splitHoldback(s + tail);
        return emit + keep === s + tail && (keep === "" || /^P(I(I(_([A-Z]{1,16}(_[a-z]{0,7})?)?)?)?)?$/.test(keep));
      }),
    );
  });

  test("restoreMessage (non-streaming): text and tool input restored, thinking untouched", () => {
    const msg = {
      content: [
        { type: "thinking", thinking: `t ${NAME}`, signature: "s" },
        { type: "text", text: `Hi ${NAME}` },
        { type: "tool_use", id: "x", name: "Write", input: { content: [`${EMAIL}`], n: 1 } },
      ],
    };
    restoreMessage(msg, vault, { text: true, toolInput: true });
    expect(msg.content[0].thinking).toBe(`t ${NAME}`);
    expect(msg.content[1].text).toBe('Hi Trần Thị "Bảo" Ngọc\\');
    expect(msg.content[2].input).toEqual({ content: ["bao@gmail.com"], n: 1 });
  });
});

describe("SSE stream", () => {
  const textIn = `Khách ${NAME} <${EMAIL}>, sđt ${PHONE}. Unknown PII_NAME_aaaaaaaa stays. Ends with P`;
  const textOut = textIn.replace(/PII_[A-Z]+_[a-z]{8}/g, (t) => VALUES[t] ?? t);
  const jsonIn = JSON.stringify({ file_path: "/tmp/out.txt", content: `name=${NAME}\nemail=${EMAIL}` });
  const jsonOut = { file_path: "/tmp/out.txt", content: `name=${VALUES[NAME]}\nemail=bao@gmail.com` };

  const wire = (deltaSizes: number[]) =>
    ev("message_start", { type: "message_start", message: { id: "m", content: [] } }) +
    ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }) +
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: `think ${NAME}` } }) +
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "abc" } }) +
    stop(0) +
    startText(1) +
    pieces(textIn, deltaSizes)
      .map((t) => textDelta(1, t))
      .join("") +
    ev("ping", { type: "ping" }) +
    stop(1) +
    startTool(2) +
    pieces(jsonIn, deltaSizes)
      .map((t) => jsonDelta(2, t))
      .join("") +
    stop(2) +
    ev("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }) +
    ev("message_stop", { type: "message_stop" });

  test("property: any delta split x any network chunking restores exactly", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 8 }),
        fc.array(fc.integer({ min: 1, max: 64 }), { minLength: 1, maxLength: 8 }),
        async (deltaSizes, netSizes) => {
          const out = await pipe(wire(deltaSizes), netSizes);
          const p = parse(out);
          expect(p.text[1]).toBe(textOut);
          expect(JSON.parse(p.json[2])).toEqual(jsonOut);
          expect(out).toContain(`think ${NAME}`); // thinking not restored
          expect(p.order.at(-1)).toBe("message_stop");
          expect(p.order.filter((e) => e === "ping")).toHaveLength(1);
          // every block's last delta precedes its stop
          expect(p.order.lastIndexOf("content_block_delta")).toBeLessThan(p.order.indexOf("message_delta"));
        },
      ),
      { numRuns: 150 },
    );
  });

  test("non-content events pass through byte-identical", async () => {
    const w =
      ev("ping", { type: "ping" }) +
      ev("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        safeguard_results: [{ id: "toolu_9", verdict: "allow" }],
      }) +
      ev("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    expect(await pipe(w, [3])).toBe(w);
  });

  test("restore disabled -> stream unchanged", async () => {
    const w = startText(0) + textDelta(0, `x ${EMAIL}`) + stop(0);
    expect(await pipe(w, [5], { text: false, toolInput: false })).toBe(w);
  });

  test("CRLF framing, including \\r\\n split across chunks", async () => {
    const w = (startText(0) + textDelta(0, `hi ${EMAIL}`) + stop(0)).replace(/\n/g, "\r\n");
    for (const n of [1, 2, 3, 7]) expect(parse(await pipe(w, [n])).text[0]).toBe("hi bao@gmail.com");
  });

  test("upstream cut mid-block releases the held-back tail", async () => {
    const w = startText(0) + textDelta(0, "abc PII_EM");
    expect(parse(await pipe(w, [4])).text[0]).toBe("abc PII_EM");
  });

  test("interleaved blocks keep separate holdback state", async () => {
    const w =
      startText(0) +
      startTool(1) +
      textDelta(0, "a PII_EM") +
      jsonDelta(1, '{"x":"PII_') +
      textDelta(0, EMAIL.slice(6)) +
      jsonDelta(1, `${EMAIL.slice(4)}"}`) +
      stop(0) +
      stop(1);
    const p = parse(await pipe(w, [9]));
    expect(p.text[0]).toBe("a bao@gmail.com"); // token split across two text deltas
    expect(JSON.parse(p.json[1])).toEqual({ x: "bao@gmail.com" });
  });

  test("throughput: 10k deltas", async () => {
    const w =
      startText(0) +
      Array.from({ length: 10_000 }, (_, i) => textDelta(0, i % 50 === 0 ? ` ${EMAIL} ` : "lorem ipsum ")).join("") +
      stop(0);
    const t0 = performance.now();
    const p = parse(await pipe(w, [4096]));
    expect(p.text[0]).toContain("bao@gmail.com");
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
