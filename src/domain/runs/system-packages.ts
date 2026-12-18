import type { Sandbox, SandboxRef } from "./sandbox.js";

/**
 * docs/specs/system-packages.md. The Debian packages a repository needs beside its mise toolchains,
 * such as a shared library that a native wheel loads. The root-owned helper of the sandbox image
 * installs them, so no repository command and no agent ever holds root (B-2).
 */

/** The helper in the sandbox image. The sudoers rule of the image allows `agent` only this file. */
export const SYSTEM_PACKAGES_HELPER = "/opt/factoree/bin/factoree-system-packages";

/** The Debian archive the helper reads. Only the install step reaches it, never a repository command. */
export const SYSTEM_PACKAGE_HOSTS: readonly string[] = ["deb.debian.org"];

/** The most packages one repository names. The helper refuses more. */
export const SYSTEM_PACKAGES_MAX = 50;

/**
 * A Debian package name (Debian Policy §5.6.1), with no option, path or version. The last character
 * is never `-`, because apt reads `name-` as a removal.
 */
export const SYSTEM_PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]{0,98}[a-z0-9+.]$/;

/** The sorted names with no duplicate, so a reordered list keeps the bootstrap key. */
export const normalizeSystemPackages = (names: readonly string[]): string[] => [...new Set(names)].sort();

/**
 * The script of the install step. With no name it only seals, and a sandbox whose sudo cannot run
 * the helper counts as sealed: the agent cannot run it either.
 */
export const systemPackagesScript = (packages: readonly string[]): string =>
  packages.length === 0
    ? `test ! -x ${SYSTEM_PACKAGES_HELPER} || sudo -n ${SYSTEM_PACKAGES_HELPER} || ! sudo -n -l ${SYSTEM_PACKAGES_HELPER} >/dev/null 2>&1`
    : `test -x ${SYSTEM_PACKAGES_HELPER} || { echo "bootstrap.systemPackages needs the Factoree sandbox image, and this sandbox does not run it" >&2; exit 78; }\n` +
      `exec sudo -n ${SYSTEM_PACKAGES_HELPER} ${packages.join(" ")}`;

export type SystemPackagesOutcome = { installed: true } | { installed: false; reason: string; log: string };

/**
 * docs/specs/system-packages.md, DI-21.482. Installs the packages and seals the sandbox, as one
 * Factoree step. The caller runs it right after the checkout of the base and before the patch, a
 * pull request head or any repository command, so only the base configuration chooses the packages,
 * and nothing that runs later can install one. The caller opens `SYSTEM_PACKAGE_HOSTS` for it when
 * the list is not empty.
 *
 * A provider without the sandbox image has no helper and no sudo, so it seals nothing, and a list
 * that names packages fails: another distribution would read the same names as other packages.
 */
export const installSystemPackages = async (sandbox: Sandbox, ref: SandboxRef, packages: readonly string[]): Promise<SystemPackagesOutcome> => {
  const invalid = packages.find((name) => !SYSTEM_PACKAGE_NAME.test(name));
  if (invalid !== undefined) return { installed: false, reason: `"${invalid}" is not a Debian package name`, log: "" };
  if (!sandbox.capabilities.supportsCustomImage) {
    if (packages.length === 0) return { installed: true };
    return { installed: false, reason: `bootstrap.systemPackages needs the Factoree sandbox image, and the ${sandbox.name} sandbox provider does not run it`, log: "" };
  }
  const result = await sandbox.exec(ref, { file: "sh", args: ["-c", systemPackagesScript(packages)], cwd: "/", timeoutMs: SYSTEM_PACKAGES_TIMEOUT_MS });
  if (!result.timedOut && result.exitCode === 0) return { installed: true };
  const failure = result.timedOut ? `ran longer than ${String(SYSTEM_PACKAGES_TIMEOUT_MS / 60_000)} minutes` : `exited with code ${String(result.exitCode)}`;
  const subject = packages.length === 0 ? "the seal of the system packages" : `the install of the system packages ${packages.join(", ")}`;
  return { installed: false, reason: `${subject} ${failure}`, log: `${result.stdout}\n${result.stderr}`.trim() };
};

/** The longest one install step can take. */
export const SYSTEM_PACKAGES_TIMEOUT_MS = 10 * 60_000;

/**
 * Seals a sandbox that no configuration prepares, before its agent starts: the setup session and
 * the retro sandboxes. A seal that fails leaves the helper open to the agent, so it throws.
 */
export const sealSandbox = async (sandbox: Sandbox, ref: SandboxRef): Promise<void> => {
  const outcome = await installSystemPackages(sandbox, ref, []);
  if (!outcome.installed) throw new Error(`${outcome.reason}: ${outcome.log.slice(0, 500)}`);
};
