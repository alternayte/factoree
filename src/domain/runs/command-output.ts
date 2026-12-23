/**
 * docs/specs/host-credential-health.md, DI-21.580. The full output of a failed command, beside the error
 * whose message holds only its tail. A weak map and not a property holds it: the output is not redacted,
 * and a logger or the Temporal failure converter must never write it with the error. A reader redacts it.
 */
const outputs = new WeakMap<Error, string>();

/** An error that says `failure` and the tail of the output, and carries the full output. */
export const withCommandOutput = <T extends Error>(error: T, failure: string, result: { stdout: string; stderr: string }): T => {
  outputs.set(error, `${failure}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}\n`);
  return error;
};

/** The full output of the command that the error reports, or undefined when the error carries none. */
export const commandOutputOf = (error: unknown): string | undefined => (error instanceof Error ? outputs.get(error) : undefined);
