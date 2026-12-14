import { normalizeKey } from "../detect/keys";

export type Scope = "system" | "user" | "assistant" | "tool_result";

/** A string inside the request body that is prompt content. */
export interface Slot {
  get(): string;
  set(value: string): void;
  scope: Scope;
  /** Normalized parent key when the string is a structured field value. */
  key?: string;
}

export interface WalkResult {
  slots: Slot[];
  /**
   * Content that is forwarded unchanged on purpose (tool definitions,
   * unknown blocks). The guard scans it so a leak there is at least reported.
   */
  untouched: string[];
  /** Inline (base64) images and PDFs, i.e. media whose bytes are in the body the DLP sees. URL/file sources are not counted. */
  media: { images: number; pdfs: number };
  /** Inline (base64) media, which is what the DLP sees in the body. */
  mediaItems: MediaItem[];
}

/** A base64 image or PDF inside the body; `set` replaces its data in place. */
export interface MediaItem {
  kind: "image" | "pdf";
  mediaType: string;
  data: string;
  set(data: string, mediaType: string): void;
  /** Inserts a text block right after this media block (same content array). */
  annotate(text: string): void;
}

/** Claude Code's attribution block; api.anthropic.com strips it positionally. */
const ATTRIBUTION_PREFIX = "x-anthropic-billing-header";

/** Block types that are forwarded byte-for-byte and never inspected. */
const OPAQUE_BLOCKS: ReadonlySet<string> = new Set([
  "thinking", // signed; the model only ever saw tokens
  "redacted_thinking",
]);

/**
 * Collects every prompt string in an Anthropic Messages request body.
 *
 * Left untouched on purpose: `tools`, thinking blocks (signature), media,
 * server tool results (encrypted), ids, `cache_control`, `metadata`, and the
 * attribution block (first `system` block).
 */
export function walkRequest(body: unknown): WalkResult {
  const slots: Slot[] = [];
  const untouched: string[] = [];
  const media = { images: 0, pdfs: 0 };
  const mediaItems: MediaItem[] = [];
  if (!isObject(body)) return { slots, untouched, media, mediaItems };
  const inline = (kind: MediaItem["kind"], src: unknown, block: unknown, siblings: unknown[] | undefined) => {
    if (!isObject(src) || src.type !== "base64" || typeof src.data !== "string") return;
    if (kind === "pdf") media.pdfs++;
    else media.images++;
    mediaItems.push({
      annotate: (text) => {
        if (!siblings) return;
        const at = siblings.indexOf(block);
        if (at !== -1) siblings.splice(at + 1, 0, { type: "text", text });
      },
      kind,
      mediaType: typeof src.media_type === "string" ? src.media_type : kind === "pdf" ? "application/pdf" : "image/png",
      data: src.data,
      set: (data, mediaType) => {
        src.data = data;
        src.media_type = mediaType;
      },
    });
  };

  const field = (obj: Record<string, unknown> | unknown[], key: string | number, scope: Scope, parentKey?: string) => {
    const container = obj as Record<string | number, unknown>;
    if (typeof container[key] !== "string" || container[key] === "") return;
    slots.push({
      get: () => container[key] as string,
      set: (v) => {
        container[key] = v;
      },
      scope,
      key: parentKey,
    });
  };

  const value = (parent: Record<string, unknown> | unknown[], key: string | number, scope: Scope, parentKey?: string) => {
    const v = (parent as Record<string | number, unknown>)[key];
    if (typeof v === "string") field(parent, key, scope, parentKey);
    else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) value(v, i, scope, parentKey);
    else if (isObject(v)) for (const k of Object.keys(v)) value(v, k, scope, normalizeKey(k));
  };

  const block = (b: unknown, scope: Scope, siblings?: unknown[]) => {
    if (!isObject(b) || typeof b.type !== "string") return;
    if (OPAQUE_BLOCKS.has(b.type)) return;
    switch (b.type) {
      case "image":
        // Pixels cannot be redacted here; the DLP may OCR them.
        inline("image", b.source, b, siblings);
        return;
      case "text":
        field(b, "text", scope);
        return;
      case "tool_use":
      case "server_tool_use":
        value(b, "input", scope);
        return;
      case "tool_result":
        if (typeof b.content === "string") field(b, "content", "tool_result");
        else if (Array.isArray(b.content)) for (const c of b.content) block(c, "tool_result", b.content);
        return;
      case "document": {
        const src = b.source;
        if (isObject(src) && src.type === "text") field(src, "data", scope);
        else if (isObject(src) && src.type !== "content") {
          inline("pdf", src, b, siblings);
        } else if (isObject(src) && src.type === "content" && Array.isArray(src.content)) for (const c of src.content) block(c, scope);
        field(b, "context", scope);
        field(b, "title", scope);
        return;
      }
      case "search_result":
        if (Array.isArray(b.content)) for (const c of b.content) block(c, scope);
        field(b, "title", scope);
        return;
      default:
        // Server tool results are encrypted/opaque; anything else new: redact a
        // top-level `text`, report the rest to the guard.
        if (b.type.endsWith("_tool_result")) return;
        field(b, "text", scope);
        untouched.push(JSON.stringify({ ...b, text: undefined }));
    }
  };

  if (typeof body.system === "string") field(body, "system", "system");
  else if (Array.isArray(body.system)) {
    body.system.forEach((b, i) => {
      if (i === 0 && isObject(b) && typeof b.text === "string" && b.text.startsWith(ATTRIBUTION_PREFIX)) return;
      block(b, "system");
    });
  }

  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (!isObject(msg)) continue;
      const scope: Scope = msg.role === "assistant" ? "assistant" : msg.role === "system" ? "system" : "user";
      if (typeof msg.content === "string") field(msg, "content", scope);
      else if (Array.isArray(msg.content)) for (const b of msg.content) block(b, scope, msg.content);
    }
  }

  if (Array.isArray(body.tools) && body.tools.length > 0) untouched.push(JSON.stringify(body.tools));
  return { slots, untouched, media, mediaItems };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
