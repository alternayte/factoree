# System packages

Amends `docs/factoree-sdd.md` §15 and §29 and `docs/specs/repository-setup-and-services.md`.

## What it does
A repository whose build or tests load a library or a tool that mise cannot install, such as a shared library that a native module links, names its Debian packages in `bootstrap.systemPackages`. Factoree installs them as root in a step of its own, right after the checkout of the base and before a patch, a pull request head or any repository command, in every sandbox that a configuration prepares: a work sprite, a check sprite, a set check, a triage sprite, a bring-current sprite, a base sprite, a build-ahead and the setup proof. The same step seals the sandbox, so no repository command and no agent can ever install a package. The agents keep running as `agent` with no root (B-2).

## Decisions
- `bootstrap.systemPackages` is a list of at most 50 Debian package names. A name must match Debian Policy §5.6.1 and must not end with `-`, which apt reads as a removal, so no option, path, version, release, architecture or removal reaches apt. The list is sorted with no duplicate, so a reordered list keeps the bootstrap key.
- The sandbox image holds a root-owned helper, `/opt/factoree/bin/factoree-system-packages`, and a sudoers rule that lets `agent` run that file and nothing else. sudo resets the environment, so no `APT_CONFIG` or proxy setting reaches the helper. The helper checks names in the C locale. Kiln and E2B run every command as `agent`, Kiln has no root exec, and a template setup runs before Factoree reads the repository.
- Before it installs, the helper checks that each name is exactly a real or a virtual package of the archive. apt-get reads an unknown name that holds a `.` as a regular expression, so a typo could install hundreds of packages.
- The helper reads only its own sources list, the Debian archive of the image's release over HTTPS, signed by the archive keyring of the image. A repository cannot add a source, and the Docker and mise sources of the image take no part.
- Every call of the helper seals the sandbox, also a call with no name and a call that fails. A sealed helper accepts only the names it sealed with, and installs nothing new (exit 77). So the first call, which Factoree makes, is the only one that can install.
- Factoree makes that call right after it reads `.factoree/config.yaml` of the base, before a pull request head, a patch, the registry mappings, the compose stack or the bootstrap. Only the base configuration chooses the packages, and no code of the change runs before the seal. A change set installs the union of its targets' lists in one call. A set that restores only its first target's snapshot starts without it when another target names a package that snapshot did not install, because the sealed helper refuses the new name.
- `deb.debian.org` is open only during that call, beside the repository hosts. It never joins the bootstrap allow list, the ecosystem host list or the agent phase. A repository command cannot reach the archive.
- The list joins the bootstrap key when it is not empty, so a change of the list starts a build-ahead, and a configuration without the field keeps its key.
- A warm snapshot holds the seal and the names it sealed with. A fork of it makes the same call, which passes with no network, also for a virtual package name that dpkg does not list. A virtual name that several packages provide has no install candidate in apt, so the install fails and the repository names the real package.
- The helper installs with `--no-install-recommends` and removes the package lists after, so the sandbox disk holds what the repository named, and nothing else.
- With no name, the call only seals. A sandbox whose sudo cannot run the helper counts as sealed, because the agent cannot run it either.
- Factoree seals every other sandbox that an agent uses before the agent starts: the setup session and the retro and self retro sandboxes. The setup agent cannot try a package in its session. It writes the name, and the proof installs it in a fresh sandbox with the same step and reports a failed install as a failed bootstrap part.
- On a sandbox provider without the sandbox image, Fly Sprites and the local adapter, a list that names packages fails the preparation with a reason, because another distribution reads the same names as other packages. A list with no name seals nothing there.
- A failed install of a named list is a configuration fault, so a retry does not repeat it. A failed seal with no list is a fault of the sandbox.

## Out
- Packages from another source: a PPA, a vendor repository or a `.deb` file.
- A version pin. The image's release decides the version, and a new image may move it.
- Root for a repository command, a post-install script of the repository, or any package after the seal.
- A package that the setup agent installs in its session.
- Fly Sprites and the local adapter.

## How I know it works
- `tests/unit/factoree-config.test.ts`, `tests/unit/project-runtime-config.test.ts`, `tests/unit/sandbox-manager-warm-snapshot.test.ts` and `tests/unit/system-packages-helper.test.ts` pass. The sandbox manager test pins the install and the seal before the patch and the bootstrap.
- The CI job `system-packages` runs `tests/sandbox/system-packages.sh` as `agent` in a container that `sandbox/setup-system-packages.sh` sets up on the image's base: a failed install still seals; two packages install, one of them a virtual name with one provider, and seal; the same names pass again; a new name exits 77; a call with no name seals a fresh sandbox; a trailing `-`, an option or an upper-case name exits 64; any other sudo command and an environment variable through sudo are refused; apt-get fails without root; the agent cannot remove the seal.
- A Kiln run and an E2B run of a repository with `bootstrap.systemPackages` load the installed library in their verify commands, and their check sprites start sealed.
- `just verify` passes.
