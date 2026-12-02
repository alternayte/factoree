import type { CommandResult, Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";

/**
 * docs/specs/check-isolation.md. Factoree runs its own git by absolute path, with no user
 * configuration, so a shim on the agent PATH or a config the agent wrote cannot run during a
 * capture or an apply. The repository config can still name a filter or a monitor, so the
 * options below switch those off for every command.
 */
export const TRUSTED_GIT = "/usr/bin/git";

export const TRUSTED_ENVIRONMENT: Record<string, string> = {
  PATH: "/usr/bin:/bin",
  HOME: "/tmp",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  // docs/specs/secret-in-patch.md. The implementer controls `.git`, so a `refs/replace` object it
  // wrote must not change what a capture or a base check reads.
  GIT_NO_REPLACE_OBJECTS: "1",
};

export const TRUSTED_GIT_OPTIONS = [
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.sshCommand=false",
];

/**
 * docs/specs/change-sets.md, DI-21.149. One git command under the trusted binary, options and
 * environment, outside the environment of the sandbox. A caller reads the exit code itself.
 */
export const trustedGit = (sandbox: Sandbox, ref: SandboxRef, args: string[]): Promise<CommandResult> =>
  sandbox.exec(ref, { file: TRUSTED_GIT, args: [...TRUSTED_GIT_OPTIONS, ...args], env: TRUSTED_ENVIRONMENT, isolated: true });

