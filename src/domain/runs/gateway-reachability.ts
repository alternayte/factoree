import type { Sandbox, SandboxRef } from "./sandbox.js";

/** docs/specs/sandbox-url.md. How long the check waits for the gateway to answer. */
const GATEWAY_CHECK_TIMEOUT_SECONDS = 5;

export type GatewayReachability = { reachable: true } | { reachable: false; error: string };

/**
 * docs/specs/sandbox-url.md. One curl from the sandbox to a gateway URL, with the sandbox egress in
 * force. Any HTTP answer proves the network path: the gateway refuses a request without a token,
 * and curl without `--fail` exits 0 on any status. A resolve, connect, TLS or timeout fault exits
 * non-zero, and its message is the error.
 */
export const checkGatewayReachable = async (sandbox: Sandbox, ref: SandboxRef, url: string): Promise<GatewayReachability> => {
  try {
    const result = await sandbox.exec(ref, {
      file: "curl",
      args: ["-sS", "-o", "/dev/null", "-X", "POST", "--max-time", String(GATEWAY_CHECK_TIMEOUT_SECONDS), url],
      timeoutMs: (GATEWAY_CHECK_TIMEOUT_SECONDS + 5) * 1000,
    });
    if (result.exitCode === 0 && !result.timedOut) return { reachable: true };
    const error = result.stderr.trim() || (result.timedOut ? "the check timed out" : `curl exited ${result.exitCode}`);
    return { reachable: false, error: error.slice(0, 500) };
  } catch (error) {
    return { reachable: false, error: String(error).slice(0, 500) };
  }
};
