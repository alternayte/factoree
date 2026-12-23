import { hostCredentialTestDecides, hostCredentialTestPath, HostCredentialTestError, type HostCredentialTest, type HostCredentialTester } from "~/domain/products/host-credential-health.js";
import type { HostCredential } from "~/domain/products/host-credentials.js";
import { publicGet, type HttpGet } from "~/adapters/http/public-get.js";
import { checkRegistryLogin } from "./registry-login-check.js";

const TIMEOUT_MS = 10_000;

/** The fault of a request that got no answer. Its code names no header, so no secret can reach it. */
const faultOf = (error: unknown): string => {
  if (!(error instanceof Error)) return "the request failed";
  if (error.name === "NonPublicAddressError") return error.message;
  if (error.name === "AbortError" || error.name === "TimeoutError") return "no answer in time";
  const code = (error as NodeJS.ErrnoException).code;
  return code === undefined ? "the request failed" : `the request failed with ${code}`;
};

/**
 * docs/specs/host-credential-health.md, DI-21.584. Sends one GET with the header under the path prefix of
 * the credential. A 401 is a refusal, but not at `/` of a host whose paths Factoree does not know. A 2xx or
 * a 404 is an answer behind the login. Every other answer, a 403 and a redirect included, says nothing
 * certain about the secret.
 */
export const testHeaderCredential = async (credential: HostCredential, secret: string, get: HttpGet = publicGet): Promise<HostCredentialTest> => {
  let status: number;
  try {
    const url = new URL(`https://${credential.host}${hostCredentialTestPath(credential)}`);
    const answer = await get(url.href, {
      headers: { [credential.headerName ?? "Authorization"]: secret },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = answer.status;
  } catch (error) {
    return { result: "undecided", answer: faultOf(error) };
  }
  const answer = `answered ${String(status)}`;
  if ((status >= 200 && status < 300) || status === 404) return { result: "accepted", answer };
  if (!hostCredentialTestDecides(credential)) return { result: "undecided", answer: `${answer}. A path prefix lets Factoree test this credential` };
  return { result: status === 401 ? "refused" : "undecided", answer };
};

/** The scheduled test of a registry login: the check of a save, to public addresses only. */
export const testRegistryCredential = async (credential: HostCredential, secret: string, get: HttpGet = publicGet): Promise<HostCredentialTest> => {
  try {
    await checkRegistryLogin(credential.host, credential.username ?? "", secret, get);
    return { result: "accepted", answer: "accepted the login" };
  } catch (error) {
    if (!(error instanceof HostCredentialTestError)) return { result: "undecided", answer: faultOf(error) };
    return { result: error.refused ? "refused" : "undecided", answer: error.message };
  }
};

export const hostCredentialTester: HostCredentialTester = {
  header: (credential, secret) => testHeaderCredential(credential, secret),
  registry: (credential, secret) => testRegistryCredential(credential, secret),
};
