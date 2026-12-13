// The sidecar's files are embedded in the binary so `pii-proxy sidecar setup` and
// `pii-proxy upgrade` always write the version that matches the proxy.
import requirements from "../../sidecar/requirements.txt" with { type: "text" };
import serverPy from "../../sidecar/server.py" with { type: "text" };

export const SIDECAR_FILES: Readonly<Record<string, string>> = {
  "server.py": serverPy,
  "requirements.txt": requirements,
};
