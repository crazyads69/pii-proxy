// Library entry point (for embedding or tests). The executable is src/cli.ts.
export { type Config, ConfigError, type FileConfig, loadConfig, resolveConfig } from "./config";
export { detect, resolveSpans } from "./detect/detect";
export type { Span } from "./detect/types";
export { HEALTH_PATH, ProxyHandler } from "./proxy/handler";
export { startProxy } from "./proxy/server";
export { Redactor } from "./redact/redactor";
export { restoreJsonFragment, restoreMessage, restoreText } from "./restore/restore";
export { restoreSse } from "./restore/sse";
export { Vault } from "./vault";
