import {
  brandServiceBindingName,
  type AllowedHttpMethod,
  type BoundRunId,
  type EndpointAccessPolicy,
  type IssuedSurrogateLease,
  type SessionSpendCap,
  type SurrogateCredentialBroker,
  type UpstreamCredentialInjection,
} from "~/domain/security/surrogate-broker.js";

/**
 * docs/specs/surrogate-credential-gateway.md. Turns the plaintext runner environment of a Project
 * into one a sandbox may hold: every model provider credential is replaced by a per-run surrogate
 * token, and the provider base URL is pointed at the out-of-sandbox gateway. The real secret enters
 * the broker and never the returned environment, so a sandboxed process can read only a scoped,
 * revocable token.
 *
 * It is additive. A caller that does not pass the projection through the broker keeps the current
 * behaviour, so nothing changes until an operator enables the gateway for a Project.
 */

export interface BrokeredRunScope {
  readonly runId: BoundRunId;
  readonly role: string;
}

export interface BrokeredEnvironmentOptions {
  /** The origin the sandbox reaches the gateway at, such as `http://gateway.internal:8080`. */
  readonly gatewayOrigin: string;
  readonly ttlMs: number;
  readonly spendCap: SessionSpendCap;
}

export interface BrokeredRunnerEnvironment {
  readonly environment: Record<string, string>;
  readonly leases: readonly IssuedSurrogateLease[];
}

interface ModelAuthVariable {
  readonly variableName: string;
  readonly inject: (secret: string) => UpstreamCredentialInjection;
}

interface ModelBindingSpec {
  readonly bindingName: string;
  /** In preference order. The first one the Project holds supplies the injected credential. */
  readonly authVariables: readonly ModelAuthVariable[];
  readonly baseUrlVariable: string;
  readonly defaultUpstreamOrigin: string;
  readonly policy: EndpointAccessPolicy;
}

const asBearer = (secret: string): UpstreamCredentialInjection => ({ kind: "bearer", secretToken: secret });
const asApiKeyHeader = (secret: string): UpstreamCredentialInjection => ({
  kind: "header",
  headerName: "x-api-key",
  secretValue: secret,
});

const methods = (...names: readonly AllowedHttpMethod[]): ReadonlySet<AllowedHttpMethod> => new Set(names);

/**
 * The providers Factoree runners call. Claude Code reads `ANTHROPIC_AUTH_TOKEN` as a bearer token
 * and `ANTHROPIC_API_KEY` as an `x-api-key` header, and the host from `ANTHROPIC_BASE_URL`.
 */
const MODEL_BINDING_SPECS: readonly ModelBindingSpec[] = [
  {
    bindingName: "anthropic",
    authVariables: [
      { variableName: "ANTHROPIC_AUTH_TOKEN", inject: asBearer },
      { variableName: "ANTHROPIC_API_KEY", inject: asApiKeyHeader },
    ],
    baseUrlVariable: "ANTHROPIC_BASE_URL",
    defaultUpstreamOrigin: "https://api.anthropic.com",
    policy: { allowedMethods: methods("POST", "GET"), allowedPathPrefixes: ["/v1"] },
  },
];

const originOf = (candidate: string | undefined, fallback: string): string => {
  if (candidate === undefined || candidate === "") return fallback;
  try {
    return new URL(candidate).origin;
  } catch {
    return fallback;
  }
};

interface PresentAuthVariable {
  readonly variable: ModelAuthVariable;
  readonly secret: string;
}

const presentAuthVariables = (
  spec: ModelBindingSpec,
  environment: Readonly<Record<string, string>>,
): readonly PresentAuthVariable[] =>
  spec.authVariables.flatMap((variable) => {
    const secret = environment[variable.variableName];
    return secret === undefined || secret === "" ? [] : [{ variable, secret }];
  });

/**
 * Projects one provider's credential if the environment holds it, mutating `environment` in place
 * so the real secret is replaced by the surrogate token and the base URL points at the gateway.
 * Returns the lease, or null when the Project holds no credential for this provider.
 */
const projectModelBinding = (
  spec: ModelBindingSpec,
  environment: Record<string, string>,
  scope: BrokeredRunScope,
  broker: SurrogateCredentialBroker,
  options: BrokeredEnvironmentOptions,
): IssuedSurrogateLease | null => {
  const present = presentAuthVariables(spec, environment);
  const chosen = present[0];
  if (chosen === undefined) return null;

  const upstreamOrigin = originOf(environment[spec.baseUrlVariable], spec.defaultUpstreamOrigin);
  const bindingName = brandServiceBindingName(spec.bindingName);
  broker.registerBinding({
    bindingName,
    upstreamOrigin,
    credential: chosen.variable.inject(chosen.secret),
    policy: spec.policy,
  });

  const lease = broker.mintLease({
    runId: scope.runId,
    role: scope.role,
    bindingName,
    spendCap: options.spendCap,
    ttlMs: options.ttlMs,
  });

  for (const { variable } of present) {
    environment[variable.variableName] = lease.surrogateToken;
  }
  environment[spec.baseUrlVariable] = `${options.gatewayOrigin}/surrogate/${spec.bindingName}`;
  return lease;
};

/**
 * The projected environment a sandbox may hold, plus the leases to revoke when the Run ends. The
 * input is the plaintext runner environment; the output replaces every known model credential with
 * a surrogate token and never carries the real secret.
 */
export const buildBrokeredRunnerEnvironment = (
  plaintextEnvironment: Readonly<Record<string, string>>,
  scope: BrokeredRunScope,
  broker: SurrogateCredentialBroker,
  options: BrokeredEnvironmentOptions,
): BrokeredRunnerEnvironment => {
  const environment: Record<string, string> = { ...plaintextEnvironment };
  const leases: IssuedSurrogateLease[] = [];
  for (const spec of MODEL_BINDING_SPECS) {
    const lease = projectModelBinding(spec, environment, scope, broker, options);
    if (lease !== null) leases.push(lease);
  }
  return { environment, leases };
};
