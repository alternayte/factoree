import { describe, expect, it } from "vitest";
import {
  containsServiceCredentialFormat,
  ForbiddenServiceCredentialError,
  guardEnvironmentAgainstServiceCredentials,
} from "~/domain/security/service-credential-formats.js";

describe("service credential formats", () => {
  it("detects service credential formats that a model-provider name test misses", () => {
    const samples = [
      "postgresql://app_user:s3cr3tPass@db.internal:5432/records",
      "DefaultEndpointsProtocol=https;AccountName=acmestagingblobs;AccountKey=abcdEFGH1234abcdEFGH1234abcdEFGH1234abcd==;EndpointSuffix=core.windows.net",
      "Endpoint=sb://acme.servicebus.windows.net/;SharedAccessKeyName=send;SharedAccessKey=abcdEFGH1234abcdEFGH1234abcd=",
      "https://acme.blob.core.windows.net/c/x?sv=2023-11-03&ss=b&sig=abcdEFGH1234abcdEFGH1234abcd%2B",
      "-----BEGIN RSA PRIVATE KEY-----",
      "AKIAIOSFODNN7EXAMPLE",
      "sk-lf-00000000-0000-0000-0000-000000000000",
    ];
    for (const sample of samples) expect(containsServiceCredentialFormat(sample)).toBe(true);
  });

  it("allows local emulator and loopback values that are not real secrets", () => {
    expect(containsServiceCredentialFormat("postgresql://postgres:postgres@localhost:5432/app")).toBe(false);
    expect(
      containsServiceCredentialFormat(
        "DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;",
      ),
    ).toBe(false);
  });

  it("throws a named error identifying the offending environment variable", () => {
    expect(() =>
      guardEnvironmentAgainstServiceCredentials({
        DATABASE_URL: "postgresql://app_user:s3cr3tPass@db.internal:5432/records",
      }),
    ).toThrow(ForbiddenServiceCredentialError);

    try {
      guardEnvironmentAgainstServiceCredentials({ STORAGE: "AKIAIOSFODNN7EXAMPLE" });
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenServiceCredentialError);
      expect((error as ForbiddenServiceCredentialError).variableName).toBe("STORAGE");
      expect((error as ForbiddenServiceCredentialError).formatName).toBe("aws-access-key-id");
    }
  });

  it("passes an environment of ordinary values", () => {
    expect(() =>
      guardEnvironmentAgainstServiceCredentials({ GOPROXY: "https://proxy.example", LANG: "C.UTF-8" }),
    ).not.toThrow();
  });
});
