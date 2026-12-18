# OpenSpec design record

Amends `docs/specs/openspec.md`: its decision "The schema has `proposal.md` and spec deltas only" and its Out line "`design.md`, `tasks.md` or any other file in Factoree's changes".

## What it does
A Factoree OpenSpec change holds a `design.md` when the run decided something beyond the proposal. Factoree renders it from data that froze with the validation contract, under the section names of the OpenSpec `spec-driven` schema, so Factoree changes and team changes read the same in `openspec/changes/archive/`. A run that decided nothing beyond the proposal writes no `design.md`. No agent writes the file.

## Decisions
- The Factoree schema gets a `design` artifact that requires `proposal`. `apply.requires` does not name it. — With the OpenSpec CLI 2.4.1, a change without `design.md` then validates with `--strict` and archives, so the file stays optional.
- The sections are those of `spec-driven`, filled only from frozen data. Factoree omits an empty section, and it never writes Migration Plan or Open Questions. — One shape across the archive, and no invented text.
  - Context: each frozen context item of the change's own repository of class `machine_readable_contract`, `accepted_adr` or `architecture_documentation`, as `owner/repo path@sha7`. The goal sits under Goals only, so no line repeats. — A repository's history names no file of another repository.
  - Goals / Non-Goals: the goal as the goal, and each criterion not built as a non-goal.
  - Decisions: each decision Factoree took before the contract froze, as the sentence the proof pack shows: the refiner's answers, the implied criteria, the target choice and the merge order. The commit type stays out: it is mechanical, and it would put a `design.md` on nearly every run.
  - Risks / Trade-offs: the visual evidence gap Factoree accepted, each criterion dropped because no automated check proves it, and each spec requirement Factoree did not write.
- Factoree writes `design.md` only when Context holds a context item, or Goals / Non-Goals holds a non-goal, or Decisions or Risks / Trade-offs holds a line. — A missing `design.md` then means the run decided nothing beyond the proposal, and the rule is a count.
- The design data freezes inside the OpenSpec change and hashes with the contract. A decision after the freeze, such as a repair or an outside-set decision, stays out. — The contract hash covers every line of the file.
- Each list holds at most 10 lines, and each line at most 300 characters. A cut list ends with "and <n> more". — The lean rule of `docs/specs/openspec.md`.
- A PR follow-up run merges `design.md` per section: the earlier lines first, then the new lines, with each duplicate line once, and the limits apply again. The new goal replaces the earlier goal, and a context file keeps its newest SHA. — One pull request gives one archive entry.
- The `design` instruction of the schema tells a human to write `design.md` only when a decision, a non-goal or a risk needs a record, with the same sections and the ASD-STE100 writing rules of the schema. — A team that uses the Factoree schema gets the same record.
- A schema change is a new shipped version. A repository with the earlier version is read-only for OpenSpec until its next setup run proposes the new one. — `docs/specs/openspec.md` already treats a schema that differs as read-only.

## Out
- `tasks.md`.
- Migration Plan, Open Questions and considered alternatives.
- Any text an agent writes for `design.md`.
- A decision taken after the contract froze.

## How I know it works
- A run with a refiner answer in a repository with the Factoree schema archives a change whose `design.md` holds that answer under Decisions, and `openspec validate <change> --strict` passed before the archive.
- A run with no context item of an authority class, no non-goal, no decision and no risk archives a change with no `design.md`.
- A PR follow-up run that takes a new decision archives one change whose Decisions list holds the earlier and the new decision.
- After the setup run that proposes the new schema merges, `openspec status --change <name>` on a team change without `design.md` shows design as ready, not as blocking apply.
