import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { resolveConfig } from "../../src/config";
import { detect } from "../../src/detect/detect";
import { entropy, isPlausibleSecret, isSecretName } from "../../src/detect/secrets";
import { restoreText } from "../../src/restore/restore";
import { labels, redact, setup } from "../helpers";

// Deterministic pseudo-random strings in a given alphabet (synthetic, not real keys).
function rnd(seed: number) {
  let x = seed >>> 0;
  return (alphabet: string, n: number) => {
    let out = "";
    for (let i = 0; i < n; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      out += alphabet[x % alphabet.length];
    }
    return out;
  };
}
const r = rnd(42);
const AN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UP = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HEX = "0123456789abcdef";
const B64U = `${AN}_-`;

const SAMPLES: Record<string, string> = {
  "AWS access key id": `AKIA${r(UP, 16)}`,
  "GitHub PAT": `ghp_${r(AN, 36)}`,
  "GitHub OAuth": `gho_${r(AN, 36)}`,
  "GitHub fine-grained": `github_pat_${r(`${AN}_`, 82)}`,
  "GitLab PAT": `glpat-${r(B64U, 20)}`,
  "Slack bot token": `xoxb-${r("0123456789", 12)}-${r("0123456789", 12)}-${r(AN, 24)}`,
  "Slack webhook": `https://hooks.slack.com/services/${r(AN, 9)}/${r(AN, 11)}/${r(AN, 24)}`,
  "Discord webhook": `https://discord.com/api/webhooks/${r("0123456789", 18)}/${r(B64U, 68)}`,
  "Stripe live secret": `sk_live_${r(AN, 24)}`,
  "Stripe restricted": `rk_live_${r(AN, 24)}`,
  "GCP API key": `AIza${r(B64U, 35)}`,
  "Anthropic key": `sk-ant-api03-${r(B64U, 93)}AA`,
  "Claude OAuth token": `sk-ant-oat01-${r(B64U, 80)}`,
  "OpenAI project key": `sk-proj-${r(B64U, 48)}`,
  "OpenAI legacy key": `sk-${r(AN, 20)}T3BlbkFJ${r(AN, 20)}`,
  "NPM token": `npm_${r(AN, 36)}`,
  "PyPI token": `pypi-AgEIcHlwaS5vcmc${r(B64U, 60)}`,
  "SendGrid key": `SG.${r(B64U, 22)}.${r(B64U, 43)}`,
  "Twilio key": `SK${r(HEX, 32)}`,
  "Hugging Face token": `hf_${r("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", 34)}`,
  "DigitalOcean token": `dop_v1_${r(HEX, 64)}`,
  "Shopify token": `shpat_${r(HEX, 32)}`,
  "Azure client secret": `${r(AN, 3)}8Q~${r(`${AN}_~.`, 34)}`,
  "Cloudflare user token": `cfut_${r(B64U, 40)}`,
  "Linear key": `lin_api_${r(AN, 40)}`,
  "Telegram bot token": `${r("123456789", 9)}:AA${r(B64U, 33)}`,
  JWT: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${r(B64U, 43)}`,
};

describe("provider formats (gitleaks rules / Cloudflare DLP entries)", () => {
  const { redactor } = setup();
  for (const [name, secret] of Object.entries(SAMPLES)) {
    test(`${name}: redacted in prose, env, JSON and shell`, async () => {
      for (const wrap of [
        `key ${secret} here`,
        `TOKEN=${secret}`,
        `{"value": "${secret}"}`,
        `curl -u x:${secret} https://x`,
        `'${secret}'`,
      ]) {
        const out = await redact(redactor, wrap);
        expect(out).not.toContain(secret);
        expect(labels(out)).toContain("SECRET");
      }
    });
  }

  test("PEM private keys (raw and JSON-escaped)", async () => {
    const body = `${r("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", 64)}\n${r(AN, 64)}`;
    for (const kind of ["RSA ", "EC ", "OPENSSH ", "ENCRYPTED ", ""]) {
      const pem = `-----BEGIN ${kind}PRIVATE KEY-----\n${body}\n-----END ${kind}PRIVATE KEY-----`;
      const out = await redact(redactor, `cat id_rsa\n${pem}\ndone`);
      expect(out).toMatch(/^cat id_rsa\nPII_SECRET_[a-z]{8}\ndone$/);
    }
    const sa = JSON.stringify({
      type: "service_account",
      private_key: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    });
    const out = await redact(redactor, sa);
    expect(out).not.toContain(body.slice(0, 20));
  });
});

describe("credentials in URLs and auth headers", () => {
  const { redactor, vault } = setup();
  test.each([
    "postgres://app:S3cr3t-Pa55@db.internal:5432/core",
    "mongodb+srv://admin:Xk9#mP2vQ@cluster0.abc.mongodb.net/test",
    "redis://:hunter2hunter2@cache:6379/0",
    "https://deploy:ghx8Kq2LmZ7@registry.example.org/v2/",
    "amqps://user:T0pSecret!x@mq.example.com/vhost",
  ])("only the password is replaced: %s", async (url) => {
    const out = await redact(redactor, `DATABASE_URL=${url}`);
    const password = /:\/\/[^:/@]*:([^@]+)@/.exec(url)![1];
    expect(out).not.toContain(password);
    expect(out).toContain(url.split(password)[1].slice(0, 6)); // host part kept
    expect(restoreText(out, vault)).toBe(`DATABASE_URL=${url}`);
  });

  test.each([
    `curl -H "Authorization: Bearer ${r(B64U, 40)}" https://api.x`,
    `Authorization: Basic ${btoa("svc-user:Pa55w0rd-very-secret")}`,
    `headers: { Authorization: \`Token ${r(AN, 40)}\` }`,
  ])("auth header %#", async (s) => {
    expect(labels(await redact(redactor, s))).toContain("SECRET");
  });
});

describe("generic: secret-looking name + plausible value", () => {
  const { redactor } = setup();
  test.each([
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYq3Lm8Xk2Rt", "env, AWS secret"],
    ["export STRIPE_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5", "export"],
    ['client_secret: "8f2Kq9vLm3Xz7Rt1Pw4Yn6Bc"', "yaml quoted"],
    ["client_secret: 8f2Kq9vLm3Xz7Rt1Pw4Yn6Bc", "yaml bare"],
    ['"password": "S3cret!pass"', "json password"],
    ["DB_PASSWORD=Tr0ub4dor&3", "env password"],
    ['jwtSecret := "q8W2e9R4t7Y1u3I6o0P5a2S8"', "go"],
    ["spring.datasource.password=Hk29!vb_Qz", "properties"],
    ["SESSION_COOKIE=s%3AaB9xQ2kL7mN4pR8tV1wY6zC3eF5hJ0", "cookie"],
  ])("%s (%s)", async (s) => expect(labels(await redact(redactor, s))).toEqual(["SECRET"]));

  test.each([
    "const apiKey = process.env.API_KEY;",
    "token: string;",
    "tokenType: 'Bearer'",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal "${…}" placeholder under test
    'password: "${DB_PASSWORD}"',
    "API_KEY=your-api-key-here",
    "SECRET=changeme",
    "password: <password>",
    "maxTokens: 4096",
    'nextPageToken: "abc"',
    "secretName: prod-db-credentials",
    'key: "react-dom"',
    "commit 8f14e45fceea167a5a36dedd4bea2543c6f3b4e1",
    "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "id 550e8400-e29b-41d4-a716-446655440000",
    "const token = await getToken(user)",
    "password_length: 12345678",
    "auth = config.auth.basic",
  ])("not a secret: %s", async (s) => expect(await redact(redactor, s)).toBe(s));

  test("sticky: a secret learned from .env is also replaced where it is used", async () => {
    const value = "Q2xhdWRlUHJveHlTZWNyZXQxMjM0";
    const body = {
      messages: [
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: `APP_SECRET=${value}` }] },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "b", name: "Bash", input: { command: `curl -d secret=${value} localhost` } }],
        },
      ],
    };
    await redactor.redactBody(body);
    expect(JSON.stringify(body)).not.toContain(value);
  });
});

describe("helpers", () => {
  test("entropy", () => {
    expect(entropy("aaaaaaaa")).toBe(0);
    expect(entropy("abcd")).toBe(2);
    expect(entropy("wJalrXUtnFEMI/K7MDENG/bPxRfiCY")).toBeGreaterThan(4);
  });
  test.each([
    ["API_KEY", true],
    ["DB_PASSWORD", true],
    ["clientSecret", true],
    ["x-api-key", true],
    ["access_token", true],
    ["private_key", true],
    ["password", true],
    ["maxTokens", false],
    ["tokenType", false],
    ["keyboard", false],
    ["monkey", false],
  ])("isSecretName(%p) = %p", (n, ok) => expect(isSecretName(n as string)).toBe(ok as boolean));
  test("placeholders and code are never plausible", () => {
    for (const v of [
      "xxxxxxxxxxxxxxxx",
      "********",
      "<YOUR_TOKEN>",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal "${…}" placeholder under test
      "${TOKEN}",
      "process.env.TOKEN",
      "os.environ['X']",
      "config.secrets.api",
    ]) {
      expect(isPlausibleSecret("token", v)).toBe(false);
    }
  });
});

describe("properties", () => {
  test("random high-entropy secrets under secret names never survive", async () => {
    const { redactor } = setup();
    const name = fc.constantFrom("API_KEY", "client_secret", "accessToken", "DB_PASSWORD", "x-api-key", "privateKey", "AUTH_TOKEN");
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/_-".split("");
    const value = fc
      .array(fc.constantFrom(...chars), { minLength: 24, maxLength: 64 })
      .map((a) => a.join(""))
      .filter((v) => entropy(v) >= 3.8);
    const sep = fc.constantFrom("=", ": ", " = ", '": "', "='");
    await fc.assert(
      fc.asyncProperty(name, sep, value, async (n, s, v) => {
        const text = s === '": "' ? `{"${n}${s}${v}"}` : s === "='" ? `${n}${s}${v}'` : `${n}${s}${v}`;
        return !(await redact(redactor, text)).includes(v);
      }),
      { numRuns: Number(process.env.STRESS_RUNS ?? 1000) },
    );
  }, 900_000);

  test("hex digests and UUIDs in ordinary code are left alone", async () => {
    const { redactor } = setup();
    const hex = fc.stringMatching(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/);
    await fc.assert(
      fc.asyncProperty(hex, fc.uuid(), async (h, u) => {
        const s = `git checkout ${h} && echo ${u} > id.txt # sha ${h}`;
        return (await redact(redactor, s)) === s;
      }),
      { numRuns: 300 },
    );
  });
});

describe("generic rule on real source code (false positives found on 32 MB of node_modules + headroom)", () => {
  const cases = [
    "const quantifierTokens = block.substring(1);",
    "return currentToken = scanner.reScanHashToken(isTemplate);",
    "credential = _credential(headers)",
    "tokens_before=tokenizer.count_text(entry.routed.unit.text)",
    "readonly credentials: RequestCredentials;",
    "optimized_tokens=optimized_tokens,",
    "provider_input_tokens=residual_input_tokens,",
    "readonly STENCIL_PASS_DEPTH_PASS: 0x0B96;",
    '"PWD": "/Users/maciej",',
    'var SESSION_TOKEN_HEADER = "x-headroom-session-token";',
    '"Unexpected_token_1068": "予期しないトークンです。コンストラクター、メソッド",',
    'f"EstimatingTokenCounter(chars_per_token={self._fixed_ratio})"',
    'secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",',
    'value: "sk-proj-xxxxxxxxxxxxxxxxxxxx",',
    "aws_access_key_id = AKIAIOSFODNN7EXAMPLE",
  ];
  for (const c of cases)
    test(c, async () => {
      const { redactor } = setup();
      expect(await redact(redactor, c)).toBe(c);
    });

  test("but real values in the same shapes are still caught", async () => {
    const { redactor } = setup();
    for (const s of [
      "API_TOKEN=Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5J",
      'const apiToken = "Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5J";',
      "DB_PASSWORD=Kx9mP2vQLz7",
      'password: "/A/AAAAArcjAHbd9ef9WUldCQpI"',
    ])
      expect(await redact(redactor, s)).toMatch(/PII_SECRET_[a-z]{8}/);
  });
});

describe("generic rule on 761 MB of installed Python + JS packages (second round)", () => {
  const cases = [
    "readonly password: URLPatternComponentResult;",
    "def _refresh(self, credential_cache_key: _VertexCredentialCacheKey):",
    "credentials: _VertexCredentialsObject,",
    'PROXY_TOKEN_ENV = "HEADROOM_PROXY_TOKEN"',
    '"input_token": "ExclusiveStartKey",',
    '"ClientRequestToken": "a8ca07e4-61ec-4399-99f4-19853801bcd5",',
    '"PasswordLastUsed": "2016-09-08T21:47:36Z",',
    "(t.prevToken==`;`||t.prevToken==null||t.prevToken==`.`)",
    'google_client_secret:e.google_client_secret??"",',
    'SUBSCRIPTION_ID_META_KEY = "io.modelcontextprotocol/subscriptionId"',
    'ArizePhoenixPromptManager(api_key="your-arize-phoenix-token")',
    '"x-litellm-api-key": "Bearer YOUR_LITELLM_API_KEY"',
    "MadhanKumar/HarryPotter-Bot Madhour/gpt2-eli5",
    "postgres://user:pass@localhost/db and https://a:b@example.org",
  ];
  for (const c of cases)
    test(c, async () => {
      const { redactor } = setup();
      expect(await redact(redactor, c)).toBe(c);
    });

  test("real values with the same names are still caught", async () => {
    const { redactor } = setup();
    for (const s of [
      'HEROKU_API_KEY="a8ca07e4-61ec-4399-99f4-19853801bcd5"',
      'DB_PASSWORD="Password2024!"',
      "DB_PASSWORD=Hunter2024",
      'password: "P@ss(w0rd)!"',
      "postgres://app:Kx9mP2vQ@db:5432/core",
      "Authorization: Bearer abc123DEF456ghi789JKL",
    ])
      expect(await redact(redactor, s)).toMatch(/PII_SECRET_[a-z]{8}/);
  });
});

describe("generic rule (third round)", () => {
  for (const c of [
    "'password_is_hex_key': 'passwordIsHexKey',",
    'USERNAME_PASSWORD = "profile-username-password"',
    "sessionId: capturedTransport?.sessionId,",
    "output_cost_per_token:e.litellm_params?.output_cost_per_token",
    'DEFAULT_TOKEN_EXCHANGE_URL = "https://api.github.com/copilot_internal/v2/token"',
    '"PurchaseToken": "eyJ2IjoiMSIsInMiOjEsImMiOi...",',
    'url = "https://jo%40email.com:a%20secret@example.org"',
    "lookalikes such as http://localhost:8787@evil.example",
    'self.tile_global_token = "tile_y_separator_token"',
  ])
    test(c, async () => {
      const { redactor } = setup();
      expect(await redact(redactor, c)).toBe(c);
    });
  test("real webhook URL under a webhook name is still caught", async () => {
    const { redactor } = setup();
    expect(await redact(redactor, 'ALERT_WEBHOOK_URL="https://hooks.acme-alerts.net/T0A1B2C3/Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6"')).toMatch(
      /PII_SECRET_[a-z]{8}/,
    );
  });
});

describe("redacted .env inside serialized JSON", () => {
  const opts = resolveConfig({}, { PII_PROXY_HOME: "/nonexistent" }).detectors;
  const unprotected = (t: string) => detect(t, opts).filter((s) => !s.protect);
  test("a token followed by a JSON escape is not a new secret (re-scan of upstream bodies)", () => {
    const json = JSON.stringify({ text: "GITHUB_TOKEN=PII_SECRET_wotckzhj\nGITLAB_TOKEN=PII_SECRET_lyouwnoh\nDB_URL=x" });
    expect(unprotected(json)).toEqual([]);
  });
  test("a real secret in the same JSON shape is still caught", () => {
    const json = JSON.stringify({ text: "GITHUB_TOKEN=Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5\nNEXT=1" });
    expect(unprotected(json).map((s) => s.type)).toEqual(["SECRET"]);
  });
});
