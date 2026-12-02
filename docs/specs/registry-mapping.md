# Registry mapping

Amends `docs/factoree-sdd.md` §29 and §30, `docs/specs/private-stack-onboarding.md`, `docs/specs/host-credentials.md`, `docs/specs/repository-setup-and-services.md` and `docs/specs/setup-speed-and-history.md`. Closes GitHub issue 126, which superseded issue 118 and pull request 120.

## What it does
A product holds a list of registry mappings in the UI. Each mapping points a private package source that the sandbox cannot reach to a target that it can reach. Factoree applies the mappings inside every sandbox and never commits them: the repository, its pipelines and the pull request keep the private sources. The mapping works for every stack in the ecosystem host list: Node, .NET, Python, Go, Rust, Java and Kotlin, Ruby and PHP.

## Decisions
- A mapping has one of two kinds: a URL prefix to a URL prefix, or a Go module path prefix to a `GOPROXY` URL. — A Go module path is a name, not a URL, so it cannot be rewritten in a file.
- The mappings are a product setting, edited on the product page next to the host credentials. — The product owns its registries and its credentials.
- A URL prefix starts with `https://`, and a source prefix is unique in a product. — Each rewrite must have one result.
- The target host takes its credential from the host credentials of the product and joins egress through them. — The host credential already adds the credential outside the guest.
- A mapped private host is neither a derived host nor an egress entry. — No sandbox connects to it.
- Factoree rejects a mapping whose target prefix occurs in a tracked file of the repository at the base SHA. The setup fails with the file and the prefix. — The reverse map would otherwise change a URL that the repository holds on purpose.
- In every sandbox, after checkout and after any patch is applied, and before the bootstrap, Factoree replaces each source prefix with its target prefix in every tracked text file that holds the source prefix. It finds the files with `git grep -lF`. — One pass covers every stack, lockfile, Dockerfile and script with no list of file names.
- The rewrite applies to the setup proof, the warm snapshot, the work sprite, each check sprite, the base sprite and each set sprite. — Each of them restores packages.
- For a Go mapping, Factoree sets `GOPROXY` to the target followed by the existing value, and adds the module path prefix to `GONOSUMDB` and `GOPRIVATE`, in the env of every exec of that sandbox. — `go.sum` hashes the module content, so the same content from the target passes.
- Before each patch capture, Factoree replaces each target prefix with its source prefix in every changed or new file, and captures after that. After the capture, Factoree applies the forward rewrite again. — The verified patch and the pull request name only the private sources, and a repair attempt still restores from the target.
- A file whose only difference from the base is the rewrite leaves the patch. — The reverse map gives back the base bytes.
- No pre-check per package against the target. The setup proof restores with the mappings, and its result is the evidence. A failed restore fails the setup with the output tail and the mapping in use. — Factoree runs the check and decides from the artefacts. The parsers of pull request 120 are not needed.
- The setup input key includes the mappings of the product. — A setup after a mapping change must not be skipped.
- The setup report lists each mapping that applied, with the count of files it rewrote. — An operator sees that the mapping did its work.
- The implementer, validator and setup prompts state that the registry files show the target sources and that the pull request shows the private sources. — An agent must not "fix" a URL it sees.
- `private-stack-onboarding.md`: a host that resolves to a private address still fails, and its message now names registry mappings as the fix. — The operator learns about the setting at the failure.

## Out
- Edits of repository files outside the sandbox, of pipelines in Azure DevOps or another CI, and of `.factoree/**` for the mapping.
- Publishing or mirroring packages to the target.
- A probe per package of the target.
- Reaching hosts in a private network. alternayte/kiln#35 tracks it for Kiln. Self-hosted E2B needs its own operator change and CIDR egress rules.
- Mappings in the install settings or in `.factoree/config.yaml`.

## How I know it works
- A .NET repository with a private feed in `NuGet.config` and a mapping to a reachable feed passes setup. The setup pull request has no change to `NuGet.config`.
- A Node repository with a private registry in `.npmrc` and `package-lock.json` passes `npm ci` in a work sprite. A run that adds a package publishes a lockfile whose new `resolved` URLs name the private host.
- A Python repository with a Poetry source in `pyproject.toml` restores through the mapping. Its pull request has no `pyproject.toml` change.
- A Go repository with a private module path restores through the `GOPROXY` mapping, and `go.sum` passes.
- A mapping whose target prefix occurs in the repository fails setup and names the file.
- A failed restore through a mapping fails setup with the output tail and the mapping.
- The setup report lists each mapping and its file count.
- A change of a mapping starts a new setup that is not skipped.
