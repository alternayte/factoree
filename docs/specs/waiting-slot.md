# Waiting slot

Amends `docs/specs/unattended-runs.md` (the human wait), `docs/specs/sandbox-provider-spillover.md` (the held slots), DI-15.13 (the run slot), DI-21.515 and DI-21.516.

## What it does
A run that asks a question in Linear no longer blocks other work. While it waits, it gives back its run slot and its sandbox slots. Its work sprite stays, so a quick answer continues fast, but another run that needs the room can take that sprite. After the answer the run is first in line for the next free slot.

## Decisions
- When a run starts to wait for an answer, it gives back its run slot and the sandbox slots that hold no sandbox. — A person who thinks uses no capacity, and two open questions stopped a product with a limit of 2.
- The rule covers each question that a run asks after it has a work sprite. A run that asks earlier holds no slot. — There is nothing to give back.
- The work sprite of a waiting run stays, and it counts as free room for a run. — A restart from the sprite is faster than a new one, and no timer is needed.
- A run that needs room takes the sandboxes in this order: retained sandboxes, work sprites of waiting runs, background work. — A waiting run loses only a clone, and background work loses a paid agent session.
- A run takes the work sprite of a waiting run only when that makes enough room for it. — A sprite must not go for nothing.
- A test review, an error investigation, a QA sweep, a trial and a setup never take the work sprite of a waiting run. — Background work waits behind runs.
- After the answer the run claims a run slot again. The queue keeps its order by the time of delegation, so the run goes ahead of each run that was delegated later. It never passes `maxConcurrentRuns`. — The oldest work ends first, and no path goes around a limit.
- The run then takes its three sandbox slots again. Its work sprite can still be taken until it has them. — Two answered runs that each keep one sandbox could otherwise wait for each other for ever.
- The run first asks the provider that has its work sprite. When that provider has no room and another has, the run moves there, and Factoree deletes the old sprite. — No check ran yet, so no result depends on the provider.
- When the work sprite is gone, Factoree prepares a new one at the same base SHA. — No implementation exists yet, so nothing is lost.
- The time in the queue after the answer moves the run deadline and goes into `waitedMs`, as each slot wait does. — A full install is not a slow agent.
- A question still waits at most 24 hours. — A later reply starts a follow-up run on the newest code, and an upgrade that must wait for open runs waits at most one day for a question.
- Kiln, E2B and Sprites get the same rule, with no pause function. — Each provider can delete a sandbox and make a new one.
- A trial of a benchmark keeps its slots. — It asks no person.

## Out
- A setting for the 24 hours.
- A pause of the work sprite at the provider by Factoree.
- A slot for an answered run above `maxConcurrentRuns`.
- A limit on the number of runs that wait for an answer.

## How I know it works
- With `maxConcurrentRuns` 2 and two runs in `WAITING_FOR_INPUT`, a third ticket starts at once and opens its pull request.
- An answer while both run slots are in use shows "Queued" in Linear, and the run starts before a run that was delegated after it.
- An answer with free slots continues the run in the same work sprite.
- When a third run took the work sprite of a waiting run, the answered run says in Linear that it prepares a new one, and it opens its pull request.
