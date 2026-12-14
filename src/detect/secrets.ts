// Credentials, API keys and tokens.
//
// Provider formats follow the gitleaks default rules
// (github.com/gitleaks/gitleaks, config/gitleaks.toml) and cover every
// credential entry in Cloudflare DLP's predefined detection entries (AWS key
// ID + secret, Cloudflare cfat_/cfk_/cfut_, Discord and Slack webhooks, GitHub
// PAT, GCP API key, Azure client secret, NPM, OpenAI sk-proj-, PyPI, Slack
// xoxb-, SSH private key, Stripe sk_live_/rk_live_).

export interface SecretRule {
  id: string;
  re: RegExp;
  /** Capture group holding the secret (0 = whole match). */
  group: number;
}

// "Ends here" for tokens whose charset includes "-": next char is not a token char.
const END = "(?![A-Za-z0-9_-])";
const START = "(?<![A-Za-z0-9_-])";

const rule = (id: string, source: string, group = 0, flags = "g"): SecretRule => ({ id, re: new RegExp(source, flags), group });

export const PROVIDER_RULES: readonly SecretRule[] = [
  rule("aws-access-key-id", `\\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\\b`, 1),
  rule("github-pat", `${START}(?:ghp|gho|ghu|ghs|ghr)_[0-9a-zA-Z]{36}${END}`),
  rule("github-fine-grained-pat", `${START}github_pat_\\w{82}${END}`),
  rule("gitlab-pat", `${START}glpat-[\\w-]{20,}${END}`),
  rule("slack-token", `${START}xox[abposer]-(?:[0-9]{10,13}-){1,3}[a-zA-Z0-9-]{8,}`),
  rule("slack-webhook", `(?:https?://)?hooks\\.slack\\.com/(?:services|workflows|triggers)/[A-Za-z0-9+/]{43,56}`),
  rule("discord-webhook", `https?://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/[0-9]{17,20}/[A-Za-z0-9_-]{60,70}`),
  rule("stripe-key", `${START}(?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99}${END}`),
  rule("gcp-api-key", `${START}AIza[\\w-]{35}${END}`),
  rule("anthropic-key", `${START}sk-ant-[a-z]{2,8}\\d{2}-[A-Za-z0-9_-]{20,}`),
  rule("openai-key", `${START}sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}`),
  rule("openai-legacy-key", `${START}sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}${END}`),
  rule("npm-token", `${START}npm_[A-Za-z0-9]{36}${END}`),
  rule("pypi-token", `pypi-AgEIcHlwaS5vcmc[\\w-]{50,1000}`),
  rule("sendgrid-key", `${START}SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}${END}`),
  rule("twilio-key", `${START}SK[0-9a-fA-F]{32}${END}`),
  rule("huggingface-token", `${START}hf_[A-Za-z]{34}${END}`),
  rule("digitalocean-token", `${START}do[opr]_v1_[a-f0-9]{64}${END}`),
  rule("shopify-token", `${START}shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}${END}`),
  rule("azure-client-secret", `(?:^|[\\\\'"\`\\s>=:(,)])([a-zA-Z0-9_~.]{3}\\dQ~[a-zA-Z0-9_~.-]{31,34})(?=$|[\\\\'"\`\\s<),])`, 1),
  rule("cloudflare-token", `${START}cf(?:at|k|ut)_[A-Za-z0-9_-]{20,}${END}`),
  rule("linear-key", `${START}lin_api_[A-Za-z0-9]{40}${END}`),
  rule("doppler-token", `${START}dp\\.(?:pt|st|sa|ct|scim|audit)\\.[A-Za-z0-9]{40,44}${END}`),
  rule("terraform-token", `${START}[A-Za-z0-9]{14}\\.atlasv1\\.[A-Za-z0-9_=-]{60,70}${END}`),
  rule("telegram-bot-token", `${START}[0-9]{8,10}:AA[A-Za-z0-9_-]{33}${END}`),
  rule("jwt", `${START}eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}={0,2}`),
  rule(
    "private-key",
    `-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\\s\\S]{20,}?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----`,
  ),
  // Escaped PEM inside a JSON string (GCP service account "private_key").
  rule(
    "private-key-escaped",
    `-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY-----(?:\\\\n|[A-Za-z0-9+/=])+?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY-----`,
  ),
];

/** `scheme://user:PASSWORD@host` — only the password is a secret. */
export const URL_CREDENTIALS = /\b(?:[a-z][a-z0-9+.-]{1,20}):\/\/[^\s:/@'"`]{0,128}:([^\s@'"`/]{1,256})@[^\s/'"`]/gi;

/** `Authorization: Bearer xyz`, `-H "Authorization: Basic …"`, `Token xyz`. */
export const AUTH_SCHEME = /(?<![\w-])(?:Bearer|Basic|Token|Bot)\s+([A-Za-z0-9._~+/=-]{16,})/g;

/**
 * `NAME = value`, `NAME: value`, `"name": "value"`, `export NAME=value`,
 * `name := value`. Group 2 = name, group 4 = value (quoted or bare).
 */
export const ASSIGNMENT =
  /(?:(["'])|(?<![A-Za-z0-9_$-]))([A-Za-z_$][\w$.-]{0,80})\1?[ \t]*(?::=|=>|=|:)[ \t]*(["'`]?)([^\s"'`,;)}\]<>]{6,512})\3/g;

const NAME_HINT =
  /passw(?:or)?d|passwd|pwd|secret|token|credential|creds|privatekey|apikey|accesskey|authkey|signingkey|encryptionkey|masterkey|clientkey|appkey|sessionid|sessionkey|sessiontoken|cookie|bearer|connectionstring|dsn|webhookurl/;
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|SECRET|TOKEN|PASSWORD|PASS|PWD|CREDENTIALS?)$/;
/** Names that contain a hint word but are not credentials. */
const NAME_EXCLUDE =
  /^(?:tokentype|tokenurl|tokenendpoint|token|nexttoken|nextpagetoken|pagetoken|tokenizer|secretname|secretref|passwordpolicy|passwordlength|passwordhint|cookiename|cookiepath|cookiedomain)$/;
/**
 * "tokens" (plural) is an LLM/lexer count or list (input_tokens, tokens_before,
 * quantifierTokens); names ending in these words describe a secret, not hold one.
 */
const NAME_EXCLUDE_PART =
  /tokens|tokeniz|(?:header|name|type|field|prefix|suffix|path|file|dir|len|length|count|size|expiresat|expiresin|expiry|expiration|ttl|limit|budget|ratio|endpoint|schema|format|pattern|regex|policy|hint|label|kind|mode|ms|seconds|lastused|lastchanged|changed|updated|created|resetat|date|time|(?<!webhook)url|uri)$|pertoken|cost/;

export function isSecretName(name: string): boolean {
  if (ENV_NAME.test(name)) return true;
  const n = name.toLowerCase().replace(/[_\-.$\s]/g, "");
  return NAME_HINT.test(n) && !NAME_EXCLUDE.test(n) && !NAME_EXCLUDE_PART.test(n);
}

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const PLACEHOLDER =
  /^(?:x+|\*+|\.+|-+|_+|0+|<[^>]*>|\{\{.*\}\}|\$\{.*\}|\$[A-Z_]+|%\w+%|null|none|undefined|true|false|string|number|required|optional|redacted|changeme|change_me|password|secret|token|example|sample|dummy|placeholder|todo|tbd)$/i;
/**
 * Placeholder text inside a value. Anchored or long enough that random
 * high-entropy secrets practically never contain it (a bare "xxx" or "your"
 * would match ~1 in 10^4 random 64-char keys).
 */
const PLACEHOLDER_PART =
  /^(?:your|my)[_-][a-z]+(?:[_-][a-z]+)*$|^(?:your|my)(?:api|secret|token|key|pass|app|client|access|private|own|real)|[_-](?:here|goes[_-]here)$|\*{3,}|<[^>]+>|changeme|change[_-]me|placeholder|\.{3}|…|replace[_-]?me|example|^\{[A-Za-z_]|\$\{|\{\{|process\.env|import\.meta\.env|os\.environ|getenv\(|env\(|secrets\.|vault:|ssm:|arn:aws:secretsmanager/i;
/** "sk_live_xxxxxxxxxxxx", "XXXX-XXXX-XXXX": masked or template keys. */
const MOSTLY_X = /(?:x{8,}|X{8,})|^(?:[xX]{2,}[-_.]?){3,}$/;

/** a.b.c member access / qualified identifiers are code, not values. */
const DOTTED_IDENTIFIER = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?$/;
/** camelCase / PascalCase / snake_case / kebab-case words: an identifier, not a random key. */
const WORDS =
  /^_*(?:[a-z]{2,}|[A-Z][a-z]+|[A-Z]{2,}(?=[A-Z][a-z]))(?:[A-Z][a-z]+|[A-Z]{2,}(?=[A-Z][a-z]|$)|\d+)*$|^_*[a-z][a-z\d]+(?:[_-][a-z\d]+)+$|^_*[A-Z][A-Z\d]+(?:_[A-Z\d]{2,})+$/;
/**
 * Identifier made of real words: WORDS shape, every word of 3+ letters has a
 * vowel (acronyms up to 5 capitals excepted) and digits only as a short suffix.
 * Random keys sometimes fit WORDS (`AAAAALsps0HeGs…`) but almost never this.
 */
function isWordy(v: string): boolean {
  if (!WORDS.test(v)) return false;
  const parts = v
    .replace(/^_+/, "")
    .split(/[_-]|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=\D)(?=\d)|(?<=\d)(?=\D)/)
    .filter(Boolean);
  // real names rarely have several 1-2 letter words or several digit groups
  if (parts.filter((p) => /^[A-Za-z]{1,2}$/.test(p)).length > 1) return false;
  if (parts.filter((p) => /^\d+$/.test(p)).length > 1) return false;
  return parts.every((p, i) => {
    if (/^\d+$/.test(p)) return p.length <= 4 && (i === parts.length - 1 || p.length <= 2);
    if (/^[A-Z]{2,5}$/.test(p)) return true;
    return p.length < 3 || /[aeiouy]/i.test(p);
  });
}

/** Operators and literals from (minified) code: `=null||t.prev==`, `e.x??`, ISO dates, UUIDs. */
const CODE_OPS = /^[=!<>?|&]|\|\||&&|\?\?|\?\.|==|=>/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `io.example/subscriptionId`, `org/model-name`: namespaced identifiers. */
const NAMESPACED = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\/[\w.-]+$/;

/** Filesystem paths (`PWD=/Users/me/app`). */
const PATH =
  /^(?:~|\.{1,2}|\/(?:Users|home|root|var|tmp|opt|usr|etc|srv|mnt|private|Volumes|workspace|workspaces|app|data|run))\/[\w.@-]*(?:\/[\w.@-]+)*\/?$|^[A-Za-z]:\\/;

/** `https://user:pass@host`, `a:b@`, `user:xyz@` in docs and examples. */
export function isDocPassword(value: string): boolean {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {}
  return (
    value.length < 4 ||
    /^\d{1,5}$/.test(value) || // a port: `http://localhost:8787@…`
    /\s/.test(decoded) ||
    /[[\]{}()<>]/.test(value) ||
    /^(?:pass|passwd|password|pwd|secret|xyz|abc|foo|bar|baz|qux|test|user|admin|changeme)$/i.test(value) ||
    PLACEHOLDER.test(value) ||
    PLACEHOLDER_PART.test(value)
  );
}

/** Placeholder / template text where a secret value would go. */
export function isPlaceholderSecret(value: string): boolean {
  const v = value.trim();
  return PLACEHOLDER.test(v) || PLACEHOLDER_PART.test(v) || MOSTLY_X.test(v) || /EXAMPLE/i.test(v);
}

/** Documentation/template keys: `AKIAIOSFODNN7EXAMPLE`, `sk-proj-xxxxxxxx`. */
export function isTemplateKey(value: string): boolean {
  return MOSTLY_X.test(value) || /EXAMPLE/i.test(value);
}

/**
 * Whether a value assigned to a secret-looking name is plausibly a real
 * secret. Password-type names accept short, low-entropy values; token/key
 * names need ≥16 characters and ≥3.5 bits/char (the gitleaks generic rule
 * threshold) so hashes in identifiers, enum values and words are not hit.
 */
export function isPlausibleSecret(name: string, value: string, quoted = true): boolean {
  const v = value.trim();
  // Secrets are printable ASCII; localized strings and code are not secrets.
  if (/[^\x21-\x7e]/.test(v)) return false;
  if (PLACEHOLDER.test(v) || PLACEHOLDER_PART.test(v) || DOTTED_IDENTIFIER.test(v) || MOSTLY_X.test(v) || PATH.test(v)) return false;
  if (CODE_OPS.test(v) || ISO_DATE.test(v)) return false;
  const passwordName = /passw|pwd/i.test(name) || /PASS$/.test(name);
  const keyName = passwordName || /key|secret|cred/i.test(name);
  // A UUID under a *token* name is an id (ChangeToken, ClientRequestToken);
  // under key/secret names it can be a real key (Heroku API keys are UUIDs).
  if (UUID.test(v)) return keyName;
  if (!passwordName && (/[()[\]{}]/.test(v) || NAMESPACED.test(v) || isWordy(v))) return false;
  // `passwordIsHexKey`, `super-secret`: words without a digit are names/labels
  if (passwordName && isWordy(v) && !/\d/.test(v)) return false;
  // a plain URL is an endpoint; credentials inside URLs have their own rule
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/webhook|dsn|connection/i.test(name)) return false;
  if (!quoted) {
    // An unquoted value in source code is an expression, identifier or literal:
    // `token = block.substring(1)`, `credentials: RequestCredentials`, `0x0B96`.
    if (/[([{]/.test(v) || /^0x[0-9a-f]+$/i.test(v)) return false;
    if (isWordy(v) && !/\d/.test(v)) return false;
  }
  // Already redacted. In serialized JSON the token is followed by an escape (`PII_SECRET_x\nNEXT=`).
  if (/^PII_[A-Z]{1,16}_[a-z]{8}(?:$|\\)/.test(v) || v.startsWith("[REDACTED_")) return false;
  const passwordish = /passw|pwd|pass$|PASS$/.test(name) || /passw|pwd/.test(name.toLowerCase());
  if (passwordish) return v.length >= 6 && entropy(v) >= 2.0 && !/^[a-z]+$/.test(v);
  return v.length >= 16 && entropy(v) >= 3.5;
}
