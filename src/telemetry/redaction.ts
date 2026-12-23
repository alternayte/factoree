import { globalCredentialValuePatterns } from "~/domain/security/credential-formats.js";
import { EventLoopPause } from "./event-loop.js";

const REDACTED = "[REDACTED]";

const SENSITIVE_KEYS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "access_token",
  "refresh_token",
  "accesstoken",
  "refreshtoken",
  "apikey",
  "api_key",
  "token",
  "secret",
  "password",
]);

// The provider credential formats come from the one shared list. See
// `src/domain/security/credential-formats.ts`. The bearer-header pattern stays here, because it
// is a log-line shape, not a provider credential value format.
const PATTERNS: RegExp[] = [
  ...globalCredentialValuePatterns(),
  /Bearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
];

/**
 * Matches the userinfo of a URL. A clone URL of a private repository carries an access token
 * here, and that token is not a Project secret, so no secret list can catch it. The host stays
 * readable, because an operator needs it to understand the failure.
 *
 * The scheme is a lookbehind, so it is read only where `://` ends. With the scheme in front, each
 * letter of a long word starts a new scan of the rest of the word, which is quadratic (DI-21.592).
 */
const URL_USERINFO = /(?<=[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+@/g;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class Redactor {
  private readonly secrets = new Set<string>();

  constructor(secrets: Iterable<string> = []) {
    for (const secret of secrets) this.addSecret(secret);
  }

  addSecret(value: string): void {
    // Four characters is the floor. A shorter value would redact ordinary words out of every
    // log line. A Project secret shorter than four characters is a configuration fault, not a
    // redaction fault.
    if (value.length < 4) return;
    this.secrets.add(value);
    // DI-21.594. An agent CLI writes JSON events, where a quote, a backslash or a line break of a
    // secret is escaped, so the plain value never matches there. A JSON file that a tool printed
    // is escaped twice.
    const escaped = JSON.stringify(value).slice(1, -1);
    this.secrets.add(escaped);
    this.secrets.add(JSON.stringify(escaped).slice(1, -1));
  }

  /**
   * Redacts one string. A caller that must keep the class of an error uses this method and
   * writes the result back into the message of that error.
   */
  redactText(value: string): string {
    return this.redactString(value);
  }

  /**
   * DI-21.592. `redactText` for a large text in the API, with the same result. Each rule reads the
   * whole text, so no secret can cross a border. The event loop runs between the rules and
   * between the matches of a rule.
   */
  async redactLargeText(value: string): Promise<string> {
    const pause = new EventLoopPause();
    let output = value;
    for (const [pattern, replacement] of this.rules()) {
      const parts: string[] = [];
      let from = 0;
      for (const match of output.matchAll(pattern)) {
        parts.push(output.slice(from, match.index), replacement);
        from = match.index + match[0].length;
        if (pause.due()) await pause.rest();
      }
      if (from > 0) output = parts.join("") + output.slice(from);
      if (pause.due()) await pause.rest();
    }
    return output;
  }

  redact<T>(value: T): T {
    return this.walk(value) as T;
  }

  private walk(value: unknown): unknown {
    if (typeof value === "string") return this.redactString(value);
    if (Array.isArray(value)) return value.map((item) => this.walk(item));
    if (value instanceof Error) {
      const error = new Error(this.redactString(value.message));
      error.name = value.name;
      if (value.stack) error.stack = this.redactString(value.stack);
      return error;
    }
    if (value !== null && typeof value === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        output[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : this.walk(item);
      }
      return output;
    }
    return value;
  }

  private redactString(value: string): string {
    let output = value;
    for (const [pattern, replacement] of this.rules()) output = output.replace(pattern, replacement);
    return output;
  }

  /** Every global pattern with its replacement, in order. No pattern matches an empty text. */
  private *rules(): Generator<[RegExp, string]> {
    yield [URL_USERINFO, `${REDACTED}@`];
    for (const secret of this.secrets) yield [new RegExp(escapeRegExp(secret), "g"), REDACTED];
    for (const pattern of PATTERNS) yield [pattern, REDACTED];
  }
}
