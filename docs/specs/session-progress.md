# Session progress

Amends SDD section 50 (long activities) and docs/specs/factory-floor.md. Closes issue 242.

## What it does
Linear marks an agent session as stale after about 30 minutes with no activity. The issue then shows that the agent stopped responding. While an agent session of a run works, Factoree posts one progress line to Linear every 15 minutes.

## Decisions
- The line names the role, the minutes since the step started, and what the session does now. — A person sees that the run is alive.
- What the session does comes from the newest session pulse of that role. A pulse older than 60 seconds is not used, and the line then names the role and the time only. — A step also runs checks of Factoree after its session.
- The line names the age of the last output when it is 2 minutes or more. — A silent session can be hung.
- The posts cover the refiner, the implementer, the user validator, the reviewer and the triage of a pull request. — Each of them can run for longer than the limit of Linear.
- The workflow owns the timer, behind the patch `session-progress`. The timer ends with the session. — An open run must replay.
- A failed post or a failed read of the pulse never fails the run. — The post is no evidence.

## Out
- A change of the limit of Linear.
- Posts during a wait for a slot, a verify command or a Sayso review.

## How I know it works
- A run whose implementer session takes more than 30 minutes shows a progress line at 15 and at 30 minutes in Linear, and the issue never shows that the agent stopped responding.
