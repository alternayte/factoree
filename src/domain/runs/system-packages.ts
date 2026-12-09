/**
 * docs/specs/system-packages.md. The Debian packages a repository needs beside its mise toolchains,
 * such as a shared library that a native wheel loads. The root-owned helper of the sandbox image
 * installs them, so no agent ever holds root (B-2).
 */

/** The helper in the sandbox image. The sudoers rule of the image allows `agent` only this file. */
export const SYSTEM_PACKAGES_HELPER = "/opt/factoree/bin/factoree-system-packages";

/** The Debian archive the helper reads. Only the bootstrap phase reaches it. */
export const SYSTEM_PACKAGE_HOSTS: readonly string[] = ["deb.debian.org"];

/** The most packages one repository names. The helper refuses more. */
export const SYSTEM_PACKAGES_MAX = 50;

/** A Debian package name (Debian Policy §5.6.1), with no option, path or version. */
export const SYSTEM_PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]{1,99}$/;

/** The sorted names with no duplicate, so a reordered list keeps the bootstrap key. */
export const normalizeSystemPackages = (names: readonly string[]): string[] => [...new Set(names)].sort();

/**
 * The bootstrap command that installs the packages first. Every bootstrap path runs it: a run, a
 * check sprite, a set check and the setup proof. A sandbox without the helper fails it with a
 * reason, because only the Factoree sandbox image holds the helper.
 */
export const withSystemPackages = (command: string | null, packages: readonly string[]): string | null => {
  if (packages.length === 0) return command;
  const install =
    `test -x ${SYSTEM_PACKAGES_HELPER} || { echo "bootstrap.systemPackages needs the Factoree sandbox image, and this sandbox does not run it" >&2; exit 78; }\n` +
    `sudo -n ${SYSTEM_PACKAGES_HELPER} ${packages.join(" ")} || exit $?`;
  return command === null ? install : `${install}\n${command}`;
};

/**
 * Seals the system packages of a sandbox once its bootstrap ran and before any agent starts. A
 * sandbox image older than the helper has nothing to seal.
 */
export const SEAL_SYSTEM_PACKAGES_SCRIPT = `test ! -x ${SYSTEM_PACKAGES_HELPER} || sudo -n ${SYSTEM_PACKAGES_HELPER} --seal`;
