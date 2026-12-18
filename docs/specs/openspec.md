# OpenSpec

Amends `docs/factoree-sdd.md` §8, §15, §22, §24, §35 and §44, and `docs/specs/context-authority-and-cited-conflicts.md`.

## What it does
A repository that has an `openspec/` folder gives its current specs to the refiner as context. When the repository also holds the Factoree schema, each run adds one OpenSpec change that the refiner proposes before the validation contract freezes. Factoree renders that change from the frozen contract and archives it into `openspec/specs/` before patch capture, so the pull request carries the updated spec and its archive entry. A repository without OpenSpec gets none of this. A "Use OpenSpec" button on the repository row of the product page starts a setup run that proposes OpenSpec with the Factoree schema.

## Decisions
- Factoree detects OpenSpec by `openspec/` at the repository root. — OpenSpec cannot move that folder.
- `openspec/specs/**/spec.md` is `architecture_documentation`. Archived changes and other open changes are `documentation`. — A merge accepts a spec. History and drafts never enter a context conflict.
- The refiner proposes the spec deltas as data: ADDED, MODIFIED and REMOVED requirements per capability, each with its scenarios. They freeze and hash with the validation contract. — The spec then states exactly what the run had to do, not what an agent says it did.
- Each ADDED or MODIFIED scenario cites one frozen criterion. A criterion does not have to become a requirement. A new criterion never enters a delta. — Build and migration criteria are not product behaviour. Scope stays as the contract froze it.
- Factoree renders the change in code from the frozen data, writes it into the work sprite after the implementer ends, runs `openspec archive -y --json` and then captures the patch. — No agent writes a spec file.
- The implementer gets `openspec/**` as read-only paths. The verifier refuses a patch that changes `openspec/**` other than through the rendered change. — A repair must not bend the spec to fit the code.
- Each Factoree change sets `schema: factoree` in its `.openspec.yaml`. The schema has `proposal.md` and spec deltas only. The team's own changes keep their schema. — Only a schema Factoree owns lets every file come from frozen data. Spec files share one format, so the archive merge is the same for both.
- Factoree owns `openspec/schemas/factoree/`. A run compares it with the version of the running release. On a difference, Factoree only reads OpenSpec for that repository, records a run event, and the next setup run proposes the shipped version. — Factoree ignores the templates, so an edit would change nothing without a signal.
- A team customizes through `context`, `rules.specs` and `rules.proposal` in `openspec/config.yaml`. The refiner gets them. — These are OpenSpec's own settings.
- The "Use OpenSpec" button starts a setup run. Factoree itself, not the setup agent, adds `openspec/schemas/factoree/`, and `openspec/config.yaml` with `schema: factoree` and the empty folders when the repository has no config. An existing OpenSpec repository uses the same button to add the schema. Until the setup pull request merges, Factoree only reads. — Setup does what it can, and a human reviews it.
- The setup agent writes no initial spec. Each run adds the requirements its contract freezes. — Every requirement in the spec traces to a checked contract.
- Each requirement and scenario follows ASD-STE100 writing rules in the refiner prompt. The refiner output check refuses and returns to the refiner a delta that breaks these limits:
  - A requirement statement is one sentence with SHALL or MUST, at most 25 words.
  - A scenario has at most 5 steps, each one line of at most 20 words.
  - A requirement has at most 4 scenarios.
  - No step repeats the requirement statement.
  - No text uses a word on the filler list in the refiner prompt version, such as "robust", "seamless", "comprehensive", "leverage" or "ensure that".
  - — A prompt alone is an agent claim. A limit Factoree counts is a fact.
- `proposal.md` is a fixed render: the work item link, one Why sentence from the ticket, and the list of requirement names per capability. No other prose. — A human reads the change in seconds.
- A run with no behaviour criteria writes its change with `skip_specs: true`. — The history still shows every run.
- A pull request holds one change, named `<issue key>-<slug>`. A PR follow-up run that freezes a new contract renders that change again. On a base conflict in `openspec/`, Factoree renders and archives again on the new base. — One merged pull request gives one archive entry, and the deltas are data, so the merge is deterministic.
- In a change set, each target with OpenSpec gets its own change. — Each repository has its own spec.
- The sandbox image pins one OpenSpec CLI version. A release moves the pin. — A repository pin must not silently break the renderer.
- The work sprite runs `openspec validate <change> --strict` before the archive, and the check sprite runs `openspec validate <capability> --type spec --strict` on each main spec the archive wrote. A failure is a Factoree defect and spends no repair. — No agent wrote the files. A spec the run did not touch is the team's, and its faults must not fail the run.
- A failed-run draft carries the change unarchived. — Nobody verified its intent.

## Out
- A spec location other than `openspec/` at the repository root, and OpenSpec stores. A separate spec repository uses the `github_repository` context source.
- Any spec tool other than OpenSpec.
- An unarchived change as run input in place of the ticket.
- `design.md`, `tasks.md` or any other file in Factoree's changes.
- Initial specs written from existing code.

## How I know it works
- A run on a repository with `openspec/specs/billing/spec.md` freezes that file as an `architecture_documentation` context item.
- After the "Use OpenSpec" setup pull request merges, a run's pull request holds `openspec/changes/archive/<date>-<issue key>-<slug>/` and the updated `openspec/specs/`, and `openspec validate <capability> --type spec --strict` passes on its head for each spec it changed.
- Each scenario in that change names a criterion of the frozen validation contract in the proof pack.
- An implementer patch that edits `openspec/specs/**` fails verification.
- A refiner delta with a 40-word requirement statement does not freeze.
- An edit to `openspec/schemas/factoree/schema.yaml` makes the next run read-only for OpenSpec and records a run event.
- A run on a repository with no `openspec/` folder adds no file under `openspec/`.
