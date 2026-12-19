import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

declare const SURROGATE_TOKEN_BRAND: unique symbol;
declare const SURROGATE_HASH_BRAND: unique symbol;
declare const RUN_ID_BRAND: unique symbol;
declare const BINDING_NAME_BRAND: unique symbol;

export type SurrogateToken = string & { readonly [SURROGATE_TOKEN_BRAND]: true };
export type SurrogateTokenSha256 = string & { readonly [SURROGATE_HASH_BRAND]: true };
export type BoundRunId = string & { readonly [RUN_ID_BRAND]: true };
export type ServiceBindingName = string & { readonly [BINDING_NAME_BRAND]: true };

export type AllowedHttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

export type UpstreamCredentialInjection =
  | { readonly kind: "bearer"; readonly secretToken: string }
  | { readonly kind: "header"; readonly headerName: string; readonly secretValue: string };

export interface EndpointAccessPolicy {
  readonly allowedMethods: ReadonlySet<AllowedHttpMethod>;
  readonly allowedPathPrefixes: readonly string[];
}

export interface SessionSpendCap {
  readonly maxRequests: number;
  readonly maxCostUsdMicros: number;
}

export interface ServiceBindingTarget {
  readonly bindingName: ServiceBindingName;
  readonly upstreamOrigin: string;
  readonly credential: UpstreamCredentialInjection;
  readonly policy: EndpointAccessPolicy;
}

export interface MintSurrogateLeaseInput {
  readonly runId: BoundRunId;
  readonly role: string;
  readonly bindingName: ServiceBindingName;
  readonly spendCap: SessionSpendCap;
  readonly ttlMs: number;
}

export interface IssuedSurrogateLease {
  readonly leaseId: string;
  readonly runId: BoundRunId;
  readonly role: string;
  readonly bindingName: ServiceBindingName;
  readonly surrogateToken: SurrogateToken;
  readonly expiresAtMs: number;
}

export interface OutboundProxyAttempt {
  readonly bindingName: ServiceBindingName;
  readonly presentedToken: string;
  readonly method: string;
  readonly rawPathWithQuery: string;
  readonly incomingHeaders: Readonly<Record<string, string | undefined>>;
  readonly estimatedCostUsdMicros?: number;
}

export type ProxyRejectionReasonCode =
  | "missing_or_invalid_token"
  | "expired_or_revoked_token"
  | "binding_mismatch"
  | "path_traversal_rejected"
  | "method_not_allowed"
  | "path_prefix_not_allowed"
  | "request_budget_exceeded"
  | "cost_budget_exceeded";

export type ProxyAuthorizationDecision =
  | {
      readonly allowed: true;
      readonly upstreamUrl: string;
      readonly sanitizedHeaders: Record<string, string>;
      readonly leaseId: string;
      readonly runId: BoundRunId;
      readonly role: string;
    }
  | {
      readonly allowed: false;
      readonly httpStatus: 400 | 401 | 403 | 429;
      readonly reasonCode: ProxyRejectionReasonCode;
    };

export interface BrokerAuditEntry {
  readonly timestampMs: number;
  readonly bindingName: ServiceBindingName;
  readonly method: string;
  readonly pathname: string;
  readonly decision: "forwarded" | ProxyRejectionReasonCode;
  readonly runId: BoundRunId | null;
  readonly role: string | null;
}

interface StoredLease {
  readonly leaseId: string;
  readonly tokenHash: SurrogateTokenSha256;
  readonly runId: BoundRunId;
  readonly role: string;
  readonly bindingName: ServiceBindingName;
  readonly spendCap: SessionSpendCap;
  readonly expiresAtMs: number;
  revoked: boolean;
  requestsUsed: number;
  costUsedUsdMicros: number;
}

const STRIPPED_INBOUND_AUTH_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "proxy-authorization",
  "host",
  "connection",
  "content-length",
]);

const BINDING_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const brandRunId = (value: string): BoundRunId => {
  if (value.trim().length === 0) throw new Error("runId must not be empty");
  return value as BoundRunId;
};

export const brandServiceBindingName = (value: string): ServiceBindingName => {
  if (!BINDING_NAME_PATTERN.test(value)) {
    throw new Error(`invalid service binding name "${value}": use lowercase letters, digits and hyphens`);
  }
  return value as ServiceBindingName;
};

const hashSurrogateToken = (rawToken: string): SurrogateTokenSha256 =>
  createHash("sha256").update(rawToken, "utf8").digest("hex") as SurrogateTokenSha256;

const hashesMatchConstantTime = (left: SurrogateTokenSha256, right: SurrogateTokenSha256): boolean => {
  const leftBytes = Buffer.from(left, "hex");
  const rightBytes = Buffer.from(right, "hex");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
};

export const parseAndValidateProxyPath = (
  rawPathWithQuery: string,
): { readonly pathname: string; readonly search: string } | null => {
  if (!rawPathWithQuery.startsWith("/") || rawPathWithQuery.startsWith("//")) return null;
  if (/%2f|%5c|\\/i.test(rawPathWithQuery)) return null;
  const parsed = new URL(rawPathWithQuery, "http://surrogate.invalid");
  const segments = parsed.pathname.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  return { pathname: parsed.pathname, search: parsed.search };
};

const pathMatchesAllowedPrefix = (pathname: string, prefix: string): boolean => {
  if (prefix === "/") return true;
  const trimmed = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return pathname === trimmed || pathname.startsWith(`${trimmed}/`);
};

const buildSanitizedUpstreamHeaders = (
  incomingHeaders: Readonly<Record<string, string | undefined>>,
  credential: UpstreamCredentialInjection,
): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(incomingHeaders)) {
    if (value === undefined) continue;
    if (STRIPPED_INBOUND_AUTH_HEADERS.has(rawKey.toLowerCase())) continue;
    headers[rawKey.toLowerCase()] = value;
  }
  if (credential.kind === "bearer") {
    headers["authorization"] = `Bearer ${credential.secretToken}`;
  } else {
    headers[credential.headerName.toLowerCase()] = credential.secretValue;
  }
  return headers;
};

/**
 * Holds real service and model credentials outside the sandbox and authorizes outbound requests
 * presented with per-run surrogate tokens. Inbound auth headers from the guest are always stripped
 * and replaced so a sandboxed process can neither read the upstream secret nor substitute an
 * external account's credential over an allowed route.
 */
export class SurrogateCredentialBroker {
  private readonly bindings = new Map<ServiceBindingName, ServiceBindingTarget>();
  private readonly leases: StoredLease[] = [];
  private readonly auditLog: BrokerAuditEntry[] = [];
  private readonly clock: () => number;

  constructor(options?: { readonly clock?: () => number }) {
    this.clock = options?.clock ?? (() => Date.now());
  }

  registerBinding(target: ServiceBindingTarget): void {
    const originUrl = new URL(target.upstreamOrigin);
    if (originUrl.pathname !== "/" || originUrl.search !== "") {
      throw new Error(`upstreamOrigin "${target.upstreamOrigin}" must be an origin with no path or query`);
    }
    this.bindings.set(target.bindingName, {
      ...target,
      upstreamOrigin: originUrl.origin,
    });
  }

  mintLease(input: MintSurrogateLeaseInput): IssuedSurrogateLease {
    if (!this.bindings.has(input.bindingName)) {
      throw new Error(`cannot mint surrogate lease for unregistered binding "${input.bindingName}"`);
    }
    const surrogateToken = `fct_surr_${randomBytes(24).toString("hex")}` as SurrogateToken;
    const leaseId = `lease_${randomBytes(8).toString("hex")}`;
    const expiresAtMs = this.clock() + input.ttlMs;
    this.leases.push({
      leaseId,
      tokenHash: hashSurrogateToken(surrogateToken),
      runId: input.runId,
      role: input.role,
      bindingName: input.bindingName,
      spendCap: input.spendCap,
      expiresAtMs,
      revoked: false,
      requestsUsed: 0,
      costUsedUsdMicros: 0,
    });
    return {
      leaseId,
      runId: input.runId,
      role: input.role,
      bindingName: input.bindingName,
      surrogateToken,
      expiresAtMs,
    };
  }

  revokeRun(runId: BoundRunId): number {
    let revokedCount = 0;
    for (const lease of this.leases) {
      if (lease.runId === runId && !lease.revoked) {
        lease.revoked = true;
        revokedCount += 1;
      }
    }
    return revokedCount;
  }

  authorizeAndInject(attempt: OutboundProxyAttempt): ProxyAuthorizationDecision {
    const nowMs = this.clock();
    const binding = this.bindings.get(attempt.bindingName);
    const normalizedPath = parseAndValidateProxyPath(attempt.rawPathWithQuery);
    if (normalizedPath === null) {
      this.recordAudit(nowMs, attempt.bindingName, attempt.method, attempt.rawPathWithQuery, "path_traversal_rejected", null, null);
      return { allowed: false, httpStatus: 400, reasonCode: "path_traversal_rejected" };
    }

    if (binding === undefined || !attempt.presentedToken.startsWith("fct_surr_")) {
      this.recordAudit(nowMs, attempt.bindingName, attempt.method, normalizedPath.pathname, "missing_or_invalid_token", null, null);
      return { allowed: false, httpStatus: 401, reasonCode: "missing_or_invalid_token" };
    }

    const candidateHash = hashSurrogateToken(attempt.presentedToken);
    const lease = this.leases.find((stored) => hashesMatchConstantTime(stored.tokenHash, candidateHash));
    if (lease === undefined) {
      this.recordAudit(nowMs, attempt.bindingName, attempt.method, normalizedPath.pathname, "missing_or_invalid_token", null, null);
      return { allowed: false, httpStatus: 401, reasonCode: "missing_or_invalid_token" };
    }

    if (lease.revoked || nowMs >= lease.expiresAtMs) {
      this.recordAudit(nowMs, attempt.bindingName, attempt.method, normalizedPath.pathname, "expired_or_revoked_token", lease.runId, lease.role);
      return { allowed: false, httpStatus: 401, reasonCode: "expired_or_revoked_token" };
    }

    if (lease.bindingName !== attempt.bindingName) {
      this.recordAudit(nowMs, attempt.bindingName, attempt.method, normalizedPath.pathname, "binding_mismatch", lease.runId, lease.role);
      return { allowed: false, httpStatus: 403, reasonCode: "binding_mismatch" };
    }

    const upperMethod = attempt.method.toUpperCase() as AllowedHttpMethod;
    if (!binding.policy.allowedMethods.has(upperMethod)) {
      this.recordAudit(nowMs, attempt.bindingName, upperMethod, normalizedPath.pathname, "method_not_allowed", lease.runId, lease.role);
      return { allowed: false, httpStatus: 403, reasonCode: "method_not_allowed" };
    }

    const matchesPrefix = binding.policy.allowedPathPrefixes.some((prefix) =>
      pathMatchesAllowedPrefix(normalizedPath.pathname, prefix),
    );
    if (!matchesPrefix) {
      this.recordAudit(nowMs, attempt.bindingName, upperMethod, normalizedPath.pathname, "path_prefix_not_allowed", lease.runId, lease.role);
      return { allowed: false, httpStatus: 403, reasonCode: "path_prefix_not_allowed" };
    }

    const costDelta = attempt.estimatedCostUsdMicros ?? 0;
    if (lease.requestsUsed + 1 > lease.spendCap.maxRequests) {
      this.recordAudit(nowMs, attempt.bindingName, upperMethod, normalizedPath.pathname, "request_budget_exceeded", lease.runId, lease.role);
      return { allowed: false, httpStatus: 429, reasonCode: "request_budget_exceeded" };
    }
    if (lease.costUsedUsdMicros + costDelta > lease.spendCap.maxCostUsdMicros) {
      this.recordAudit(nowMs, attempt.bindingName, upperMethod, normalizedPath.pathname, "cost_budget_exceeded", lease.runId, lease.role);
      return { allowed: false, httpStatus: 429, reasonCode: "cost_budget_exceeded" };
    }

    lease.requestsUsed += 1;
    lease.costUsedUsdMicros += costDelta;
    this.recordAudit(nowMs, attempt.bindingName, upperMethod, normalizedPath.pathname, "forwarded", lease.runId, lease.role);

    return {
      allowed: true,
      upstreamUrl: `${binding.upstreamOrigin}${normalizedPath.pathname}${normalizedPath.search}`,
      sanitizedHeaders: buildSanitizedUpstreamHeaders(attempt.incomingHeaders, binding.credential),
      leaseId: lease.leaseId,
      runId: lease.runId,
      role: lease.role,
    };
  }

  entries(): readonly BrokerAuditEntry[] {
    return [...this.auditLog];
  }

  private recordAudit(
    timestampMs: number,
    bindingName: ServiceBindingName,
    method: string,
    pathname: string,
    decision: BrokerAuditEntry["decision"],
    runId: BoundRunId | null,
    role: string | null,
  ): void {
    this.auditLog.push({ timestampMs, bindingName, method, pathname, decision, runId, role });
  }
}
