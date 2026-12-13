import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FileConfig, resolveConfig } from "../src/config";
import { Redactor } from "../src/redact/redactor";
import { Vault } from "../src/vault";

export const KEY = new Uint8Array(32).fill(7);
export const TOKEN = /PII_([A-Z]+)_[a-z]{8}/g;

export function setup(fc: FileConfig = {}) {
  const cfg = resolveConfig({ log: "quiet", ...fc });
  const vault = new Vault(KEY, { stickyMinLength: cfg.stickyMinLength });
  const redactor = new Redactor(vault, { detectors: cfg.detectors, sticky: cfg.sticky, cacheEntries: 1000, actions: cfg.actions });
  return { cfg, vault, redactor };
}

/** Redact a single string synchronously-ish via the body path. */
export async function redact(redactor: Redactor, text: string) {
  return (await redactor.redactString(text)).text;
}

export function labels(s: string): string[] {
  return [...s.matchAll(TOKEN)].map((m) => m[1]);
}

export function tmpKeyFile() {
  return join(mkdtempSync(join(tmpdir(), "pii-key-")), "hmac.key");
}

/** A realistic Claude Code request body with PII in every place it can appear. */
export function claudeCodeBody() {
  return {
    model: "claude-opus-5-5",
    max_tokens: 32000,
    stream: true,
    metadata: { user_id: '{"device_id":"abc"}' },
    system: [
      { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.346; cc_entrypoint=cli; cch=0912345678;" },
      { type: "text", text: "You are Claude Code. gitStatus: author bao.ngoc.tran@gmail.com", cache_control: { type: "ephemeral" } },
    ],
    tools: [{ name: "Read", description: "Reads a file.", input_schema: { type: "object" } }],
    messages: [
      { role: "user", content: [{ type: "text", text: "Check customer Trần Thị Bảo Ngọc please" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "I will read PII_NAME_zzzzzzzz", signature: "sig" },
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "grep 190366551234 db.csv", description: "find" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [
              {
                type: "text",
                text: `{"fullName":"Trần Thị Bảo Ngọc","cccd":"079198012345","accountNumber":"190366551234","card":"4111 1111 1111 1111"}`,
              },
            ],
          },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo4111111111111111" } },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_2", name: "Write", input: { file_path: "out.json", content: "x", fullName: "Bao Ngoc" } }],
      },
    ],
  };
}

export const BODY_SECRETS = [
  "4111 1111 1111 1111",
  "bao.ngoc.tran@gmail.com",
  "Trần Thị Bảo Ngọc",
  "079198012345",
  "190366551234",
  "Bao Ngoc",
];
