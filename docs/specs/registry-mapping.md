# Registry mapping

Amends `docs/factoree-sdd.md` §29 and §30, `docs/specs/private-stack-onboarding.md`, `docs/specs/host-credentials.md`, `docs/specs/repository-setup-and-services.md` and `docs/specs/setup-speed-and-history.md`. Closes GitHub issue 126, which superseded issue 118 and pull request 120.

## What it does
A product holds a list of registry mappings in the UI. Each mapping points a private package source that the sandbox cannot reach to a target that it can reach. Factoree applies the mappings inside every sandbox and never commits them: the repository, its pipelines and the pull request keep the private sources. The mapping works for every stack in the ecosystem host list: Node, .NET, Python, Go, Rust, Java and Kotlin, Ruby and PHP.

## Decisions
- A mapping has one of two kinds: a URL prefix to a URL prefix, or a Go module path prefix to a `GOPROXY` URL. — A Go module path is a name, not a URL, so it cannot be rewritten in a file.
- The mappings are a product setting, edited on the product page next to the host credentials. — The product owns its registries and its credentials.
- A URL prefix starts with `https://`, and a source prefix is unique in a product. No URL source is a prefix of another URL source, no URL target is a prefix of another URL target, no URL target holds a URL source, and no URL source holds a URL target. — Each rewrite must have one result, and a second forward rewrite or a reverse rewrite must not change a source.
- The target host takes its credential from the host credentials of the product and joins egress through them. — The host credential already adds the credential outside the guest.
- A mapped private host is neither a derived host nor an egress entry. A derived host entry leaves the list only when a URL source starts each URL that the repository names for that entry, or a Go module path prefix covers each module pattern of it. Another entry of the same host stays. — No sandbox connects to a mapped URL, and a feed of the same host that no mapping covers still needs the operator.
- Factoree rejects a mapping whose target prefix occurs in a tracked text file of the repository at the base SHA. A text file holds no NUL byte, and a file that `.gitattributes` marks `-diff` is a text file. Every sandbox checks this before its forward rewrite. The setup fails with the file and the prefix, and a run fails as `CONFIGURATION_INVALID` with the file and the prefix. — The reverse map would otherwise change a URL that the repository holds on purpose.
- In every sandbox, after checkout and after any patch is applied, and before the bootstrap, Factoree replaces each source prefix with its target prefix in every text file that holds the source prefix: each tracked file and each untracked file that no ignore rule matches. It finds the files with `git grep -lF --untracked`, without `-I`, and skips a file that holds a NUL byte. — One pass covers every stack, lockfile, Dockerfile and script with no list of file names. A check sprite applies the patch with `git apply`, which leaves a new file untracked, and git reads a lockfile marked `-diff` as binary.
- The rewrite applies to the setup session sandbox, the setup proof and its warm restore, the warm snapshot, the work sprite, each check sprite, the base sprite, each set sprite and each reset of the in-between check. — Each of them restores packages. The setup agent proves the bootstrap before the proof does.
- Factoree replaces each source prefix with its target prefix in each command string of `.factoree/config.yaml` when it runs the command: the bootstrap, the warm, each verify, the coverage, each probe, the seed and the preview command. The bootstrap key reads the committed form. — Factoree reads the file before the rewrite, and a command that names a private source must reach the target too.
- A run reads the mappings of the product once, at its first read, and stores them on the run. Every sandbox, capture and exec environment of the run uses the stored list. A setup reads them once, in its prompt, and its session and proof use that list. — A change of the product while a run or a setup is open must not change the rewrite between two captures.
- For a Go mapping, Factoree sets `GOPROXY` to the targets followed by the existing value, or by `https://proxy.golang.org,direct`, joined with `|`. It adds the module path prefix to `GONOSUMDB` and `GOPRIVATE`. It sets `GONOPROXY` to the existing `GONOPROXY`, else the existing `GOPRIVATE`, without each pattern that names a mapped module, else `none`. An empty variable counts as unset. Factoree sets these in the env of every exec of that sandbox. — `go.sum` hashes the module content, so the same content from the target passes. Go reads an unset `GONOPROXY` as `GOPRIVATE` and would fetch a mapped module direct. A `|` falls through to the next entry on a 401 or a 403 too, and a `,` only on a 404 or a 410.
- Before each patch capture, each review diff and each review tree fingerprint, Factoree replaces each target prefix with its source prefix in every changed or new file, and reads after that. After the read, Factoree applies the forward rewrite again, also when the reverse rewrite or the read fails. — The verified patch and the pull request name only the private sources, the reviewed files and tree equal the published ones, and a repair attempt still restores from the target.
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
