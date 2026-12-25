# Requirements without a check

Amends `docs/factoree-sdd.md` §34 and §40, `docs/specs/pr-comments.md` (the outcome of a human decision), `docs/specs/refiner-agent.md` and `docs/specs/by-eye-criteria-and-selector-recheck.md`.

## What it does
A ticket can state a requirement that no automated check proves, such as "The button has a visible border" or "Do not add a dependency". The implementer now receives each one as work to do. The reviewer receives each one and looks for it in the change. Before, a by-eye criterion reached only the proof pack, so nobody built it.

## Decisions
- A requirement without a check is a stated or implied criterion that the gate does not freeze: a by-eye one, or one that no command, test, request or page can prove. A new criterion is none — Factoree must not invent product behaviour.
- The implementer prompt lists them under "Requirements that no check proves", with the constraints of the ticket — the reviewer could block a change for a constraint that the implementer never saw.
- The reviewer prompt lists them under the same title. The constraints keep their own section there.
- The reviewer reports a high finding when the change holds nothing that meets a requirement, or breaks one. It starts a repair, as each high finding does — the ticket states it, so a change without it is not complete.
- The reviewer reports no finding about the look itself, and none for a requirement that no change of the repository can meet — a person judges the look, and a repair cannot meet the other.
- A requirement without a check never counts as proven. "Needs your eye" and its screenshot stay as they are — an agent opinion is not evidence.
- The decision in the proof pack says "froze no check for" and not "dropped the criterion" — the requirement still applies.
- A request on a pull request that only such requirements answer gets "Factoree pushed <sha12> for this request. No check proves this, so look at it yourself: <requirement>", with 🚀 — the implementer builds it now, so "No change" is false, and "Done" would claim a proof.

## Out
- A trial of a benchmark. The run stores no list of these requirements, so a trial gets only the constraints.
- A judgement of a screenshot by an agent.

## How I know it works
- A ticket that says "The button has a visible border" gives a pull request whose code sets the border, and a screenshot under "Needs your eye" that shows it.
- The proof pack of a ticket that says "Do not add a dependency" says that Factoree froze no check for it, and that the implementer and the reviewer got it.
- A review on a pull request that asks for a visible border gives a commit with the border, and a reply that names the commit and asks the person to look at it.
