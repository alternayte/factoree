# System packages

Amends `docs/factoree-sdd.md` §15 and §29 and `docs/specs/repository-setup-and-services.md`.

## What it does
A repository whose build or tests load a library or a tool that mise cannot install, such as a shared library that a native module links, names its Debian packages in `bootstrap.systemPackages`. Factoree installs them as root before the bootstrap command, in every sandbox that runs the bootstrap: a work sprite, a check sprite, a set check, a build-ahead and the setup proof. Before any agent starts in a run sandbox, Factoree seals the sandbox, so an agent can never install a package. The agents keep running as `agent` with no root (B-2).

## Decisions
- `bootstrap.systemPackages` is a list of at most 50 Debian package names. A name must match Debian Policy §5.6.1, so no option, path, version, release or architecture reaches apt. The list is sorted with no duplicate, so a reordered list keeps the bootstrap key.
- The sandbox image holds a root-owned helper, `/opt/factoree/bin/factoree-system-packages`, and a sudoers rule that lets `agent` run that file and nothing else. sudo resets the environment, so no `APT_CONFIG` or proxy setting reaches the helper — Kiln and E2B run every command as `agent`, Kiln has no root exec, and a template setup runs before Factoree reads the repository.
- The helper reads only its own sources list, the Debian archive of the image's release over HTTPS, signed by the archive keyring of the image. A repository cannot add a source, and the Docker and mise sources of the image take no part.
- Factoree prefixes the bootstrap command with the helper call, so the packages are part of the bootstrap command everywhere it is shown, run and keyed — every bootstrap path then installs them with no new phase, and a change of the list changes the bootstrap key and starts a build-ahead.
- `deb.debian.org` joins the bootstrap allow list when the list is not empty, and the ecosystem host list. It never joins the agent phase — the archive accepts no upload, and the agents keep the product ceiling.
- The helper installs with `--no-install-recommends` and removes the package lists after — the sandbox disk holds what the repository named, and nothing else.
- A name that is already installed passes with no network, so the bootstrap after a warm restore stays a no-op.
- `SandboxManager.prepareIn` seals the system packages after the bootstrap and the seed, before the warm snapshot and before any agent. A sealed helper installs nothing new and names the field to change. The snapshot keeps the seal, so each fork starts sealed. An image without the helper has nothing to seal.
- A check sprite reads the configuration of the base before it applies the patch, so a patch cannot choose the packages of its own check.
- The setup session sandbox is not sealed when it starts cold, so the setup agent can try a name. A session restored from a warm snapshot is sealed, and the setup agent writes the names anyway: the proof installs them in a fresh sandbox.
- On a sandbox provider without the sandbox image, Fly Sprites and the local adapter, a bootstrap with system packages fails with exit code 78 and says that it needs the sandbox image — a Sprite runs another distribution, so the same names would install other packages.

## Out
- Packages from another source: a PPA, a vendor repository or a `.deb` file.
- A version pin. The image's release decides the version, and a new image may move it.
- Root for a repository command, a post-install script of the repository, or any package after the seal.
- Fly Sprites and the local adapter.

## How I know it works
- `tests/unit/factoree-config.test.ts`, `tests/unit/project-runtime-config.test.ts`, `tests/unit/sandbox-manager-warm-snapshot.test.ts` and `tests/unit/system-packages-helper.test.ts` pass.
- In a container of the image's base with the helper and the sudoers rule, as `agent`: two packages install; a second call passes with no network; an option, a path, a version, an upper-case name or no name exits 64; `APT_CONFIG` through sudo is refused; any other sudo command asks for a password; after `--seal` an installed name passes and a new one exits 77.
- A Kiln run of a repository with `bootstrap.systemPackages` loads the installed library in its verify commands, and its check sprite starts sealed.
- `just verify` passes.
