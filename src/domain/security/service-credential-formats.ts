export interface ServiceCredentialFormatMatch {
  readonly formatName: ServiceCredentialFormatName;
  readonly previewPrefix: string;
}

export type ServiceCredentialFormatName =
  | "uri-embedded-password"
  | "azure-storage-account-key"
  | "azure-shared-access-key"
  | "azure-sas-signature"
  | "pem-private-key"
  | "aws-access-key-id"
  | "langfuse-secret-key";

interface ServiceCredentialRule {
  readonly name: ServiceCredentialFormatName;
  readonly pattern: RegExp;
  readonly isSafeEmulatorMatch?: (matchedText: string) => boolean;
}

const AZURITE_WELL_KNOWN_ACCOUNT = /AccountName=devstoreaccount1\b/i;

const LOCAL_LOOPBACK_URI_PASSWORD =
  /^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:(?:postgres|password|local|test|guest)@(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

const SERVICE_CREDENTIAL_RULES: readonly ServiceCredentialRule[] = [
  {
    name: "uri-embedded-password",
    pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql):\/\/[^:/@\s]*:[^@\s]{4,}@[^\s"']+/i,
    isSafeEmulatorMatch: (matchedText) => LOCAL_LOOPBACK_URI_PASSWORD.test(matchedText),
  },
  {
    name: "azure-storage-account-key",
    pattern: /DefaultEndpointsProtocol=https?;[^\s"']*AccountKey=[A-Za-z0-9+/]{24,}={0,2}/i,
    isSafeEmulatorMatch: (matchedText) => AZURITE_WELL_KNOWN_ACCOUNT.test(matchedText),
  },
  {
    name: "azure-shared-access-key",
    pattern: /Endpoint=sb:\/\/[^\s"']+;SharedAccessKeyName=[^;\s"']+;SharedAccessKey=[A-Za-z0-9+/]{20,}={0,2}/i,
  },
  {
    name: "azure-sas-signature",
    pattern: /[?&]sv=\d{4}-\d{2}-\d{2}&[^\s"']*[?&]sig=[A-Za-z0-9%+/]{24,}/i,
  },
  {
    name: "pem-private-key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    name: "aws-access-key-id",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: "langfuse-secret-key",
    pattern: /\bsk-lf-[A-Za-z0-9-]{20,}/,
  },
];

export const findServiceCredentialFormatMatches = (text: string): ServiceCredentialFormatMatch[] => {
  const matches: ServiceCredentialFormatMatch[] = [];
  for (const rule of SERVICE_CREDENTIAL_RULES) {
    const globalPattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes("i") ? "gi" : "g");
    for (const found of text.matchAll(globalPattern)) {
      const matchedText = found[0];
      if (rule.isSafeEmulatorMatch?.(matchedText) === true) continue;
      matches.push({
        formatName: rule.name,
        previewPrefix: matchedText.slice(0, 8),
      });
    }
  }
  return matches;
};

export const containsServiceCredentialFormat = (value: string): boolean =>
  findServiceCredentialFormatMatches(value).length > 0;

export class ForbiddenServiceCredentialError extends Error {
  constructor(
    readonly variableName: string,
    readonly formatName: ServiceCredentialFormatName,
  ) {
    super(
      `Environment variable "${variableName}" carries credential format "${formatName}". ` +
        "Keep real service credentials outside the sandbox: use local compose fakes or bind the service behind the surrogate gateway.",
    );
    this.name = "ForbiddenServiceCredentialError";
  }
}

export const guardEnvironmentAgainstServiceCredentials = (environment: Readonly<Record<string, string>>): void => {
  for (const [variableName, value] of Object.entries(environment)) {
    const [firstMatch] = findServiceCredentialFormatMatches(value);
    if (firstMatch !== undefined) {
      throw new ForbiddenServiceCredentialError(variableName, firstMatch.formatName);
    }
  }
};
