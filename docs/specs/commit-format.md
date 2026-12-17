# Commit format

Amends `docs/factoree-sdd.md` §46 step 9, `docs/specs/pr-body-for-humans.md` (the title), `docs/specs/pr-live-state.md` (commit messages) and `docs/specs/repository-setup-and-services.md` (the setup agent and the setup report).

## What it does
A repository sets the format of Factoree pull request titles and commit subjects in `.factoree/config.yaml`. A team that uses conventional commits, release-please, semantic-release, commitlint, gitmoji or a key prefix gets titles and commits that its tools parse. The setup agent writes the format from the repository's own evidence. The refiner freezes the change type with the validation contract, and the reviewer marks a breaking change.

## Decisions
- `.factoree/config.yaml` takes an optional `commits` key: `subject` (a template), `types` (a rename map), `maxLength` and `scopes` (a path map). With no key, the subject is `{title} ({key})`, as today. — A convention belongs to the repository, and nothing changes for a repository without the key.
- The template placeholders are `{type}`, `{scope}`, `{title}` and `{key}`. The parser refuses an unknown placeholder and a template with no `{title}`. — An invalid template fails at config load, not as a wrong title.
- `{type}` takes a value from `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style` and `revert`. `types` renames a value, such as `feat: "✨"`, and adds none. — One vocabulary for the refiner. The rename covers gitmoji and similar formats.
- `scopes` maps a path glob to a scope. Factoree fills `{scope}` when all changed files match one scope. Otherwise it leaves the scope out and drops the empty `()`. — release-please splits packages by path, so the scope is a label only, and a path map is deterministic.
- `maxLength` caps the subject. The default is 120. Factoree cuts `{title}` first. — commitlint rules cap the header length, and the current cap is 120.
- Factoree builds the title and each commit subject. An agent never writes them. — An agent claim is never evidence, and AT-35 needs a deterministic commit.
- The PR title and the first commit subject are the same string. — A GitHub squash of one commit uses the commit subject. A squash of two or more commits uses the PR title. release-please reads commits only.
- When the template contains `{type}`, the refiner proposes the type as a determined proposal. A Linear label rule comes first: Bug gives `fix`, Feature gives `feat`. Otherwise the refiner cites a ticket sentence. The type freezes with the validation contract. — The type sets the release bump, so it needs a cited source, and a frozen type keeps the title stable across pushes.
- With no label rule and no cited sentence, the type is `chore`, and the run decision says that a human sets the type in the title before the merge. — `chore` starts no release, so a guess never ships a wrong version.
- The fresh reviewer outputs `breaking` as data, with a cited path and line range in a changed public interface. Factoree drops a citation that is not in the diff. For a breaking change Factoree adds `!` after the type, and a `BREAKING CHANGE: <reason>` paragraph before the trailers. — The reviewer reads the whole change. release-please and semantic-release read both marks.
- A change set freezes one type for the run. The reviewer marks breaking per target. — The work item is one, and each target has its own interface.
- A follow-up commit keeps the frozen type and adds ` (contract revision N)` when the repository allows squash. Otherwise its type is `chore`. Factoree reads the allowed merge methods as the L4 gate does (DI-21.106). — With squash only one commit reaches main. With merge commits a second `feat` repeats the changelog line.
- Setup commits, skill proposal commits and bring-current merge commits use `chore` when the template contains `{type}`. — `chore` starts no release.
- A failed-run draft uses the frozen type. With no frozen contract it uses the default subject. — A draft with no contract has no cited type.
- The trailers and the `Run ID:` body lines stay as DI-21.403 fixes them. — Both release tools ignore footers they do not know.
- The setup agent writes `commits` from commitlint config files, `release-please-config.json`, semantic-release config files and the subjects of the last 100 non-merge commits on the default branch. It copies `scope-enum` to `scopes` names and the commitlint header length to `maxLength`. The setup report names each file and the commit count it used. — Setup does what it can, and a human reviews the evidence in the setup pull request.
- A repository that is already set up keeps its subjects until a human adds the key or a new setup run writes it. — The default is the current behaviour, so nothing breaks.

## Out
- Detection of the format at each publication.
- A product setting for the format.
- Types outside the conventional list.
- `Release-As` and other release-tool footers.
- Changes to GitHub repository merge settings.

## How I know it works
- c-dash has `commits: { subject: "{type}: {title} ({key})" }`. A delegated FAC issue with the Bug label opens a PR titled `fix: <issue title> (FAC-NN)`, and its commit subject is the same.
- The run page shows the frozen type with the label rule or the cited ticket sentence.
- A change that removes an exported function gives `feat!: ...` and a `BREAKING CHANGE:` paragraph, and the reviewer output cites the line.
- After a squash merge on c-dash, `npx release-please release-pr --dry-run` lists the change in the changelog.
- A config with `subject: "{kind}: {title}"` fails the config load with a message that names `{kind}`.
- A setup run on a repository with `commitlint.config.js` and `release-please-config.json` proposes a `commits` key, and the setup report names both files.
