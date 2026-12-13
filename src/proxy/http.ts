import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";

const REQUEST_DROP = [
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "accept-encoding",
  "content-encoding",
  "upgrade",
  "proxy-connection",
];
const RESPONSE_DROP = ["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"];

/** Headers to send upstream: everything except hop-by-hop and encoding headers. */
export function upstreamHeaders(h: Headers): Headers {
  const out = new Headers(h);
  for (const k of REQUEST_DROP) out.delete(k);
  return out;
}

/** Headers to return: the body is re-framed (and already decompressed by fetch). */
export function clientHeaders(h: Headers): Headers {
  const out = new Headers(h);
  for (const k of RESPONSE_DROP) out.delete(k);
  return out;
}

/** Anthropic-shaped error body, so Claude Code renders it like an API error. */
export function apiError(status: number, message: string): Response {
  const type = status === 400 ? "invalid_request_error" : "api_error";
  return Response.json({ type: "error", error: { type, message } }, { status });
}

export function decodeBody(bytes: Uint8Array, contentEncoding: string | null): string {
  const enc = (contentEncoding ?? "").trim().toLowerCase();
  let raw = bytes;
  if (enc === "gzip" || enc === "x-gzip") raw = gunzipSync(bytes);
  else if (enc === "br") raw = brotliDecompressSync(bytes);
  else if (enc === "deflate") raw = inflateSync(bytes);
  else if (enc === "zstd") raw = zstdDecompressSync(bytes);
  else if (enc && enc !== "identity") throw new Error(`unsupported content-encoding: ${enc}`);
  return new TextDecoder().decode(raw);
}
