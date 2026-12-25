# Clear visual evidence

Amends `docs/specs/proof-pack-and-visual-evidence.md`, `docs/specs/proof-without-a-page.md`, `docs/specs/by-eye-criteria-and-selector-recheck.md` and `docs/specs/qa-sweep.md`.

## What it does
Each screenshot shows the finished page, with the checked element in view and outlined. Each video shows the pointer, names each step and holds each result long enough to read. The proof pack opens its visual evidence with one before and after pair and one video, and links the rest. A QA finding opens with a one-line verdict, then what is expected, what happens, the steps to reproduce and a video. Its Linear issue says the same.

## Decisions
### Screenshots
- Before each screenshot, Factoree waits until the page is still: the page, its fonts and its visible images are loaded, no request of the page is open, no ending animation runs, no line says that it loads, and nothing changed for 400 ms — a picture of a loading state proves nothing.
- The wait ends after 5 s, and the picture is then taken as it is — a page that never settles must not fail a check.
- The wait ends after 1.5 s when a check follows the screenshot before the next action — a message that disappears must still be there for that check.
- A request that a `holdRequest` step holds does not count as open — the plan wants the loading state.
- When the checked element disappears during the wait, Factoree keeps the picture that still holds it — a "Saved" message is the evidence.
- Factoree scrolls the checked element into view and draws an outline around it. For a text check it outlines the text of the smallest element that holds it — one changed word in a large page is hard to find.
- An element at the edge of the window has no outline on that side — a line there covers its first letter.
- A by-eye screenshot has the same wait and no outline — no check picks an element there.
### Video
- The video is 1280x720 and starts after the first page has content — the old size hid small text, and each video started blank.
- Before an action, the video shows a pointer on the element and a label with the step for 600 ms. After the checks of one state, it outlines each checked element for 800 ms — an action took 2 frames before.
- Factoree does not wait between two checks, or between two actions on one element — the wait must not hide a message or a double-click defect.
- A label never holds the typed text — it can be a password.
- Factoree draws the marks itself, over the page, and removes them before the next step — the drawing of Playwright fails under a strict content security policy.
- The waits and holds add at most 30 s to one scenario and do not count against its time limit — evidence must not cause a timeout.
- The video films the check itself, not a second pass — a second pass meets changed data.
### Before and after
- The base run stores its screenshots as evidence of the base side — it takes them already and threw them away.
- A base screenshot that cannot be stored costs a log line — a picture must not change a base result.
### Proof pack
- "Visual evidence" shows one lead check: the first check that failed on base and passes now with a picture of both sides and a video, else the first one with both pictures, else the first check with a picture — a person decides on one clear pair.
- It holds the picture before, the picture after, the video and the line "1 of N visible changes" — a person sees that there is more. N counts only the checks that failed on base.
- Two screenshots of one check with the same bytes give one link — a second link to the same picture says nothing.
- Every other screenshot and video is a named link on the line of its check — no evidence is lost.
### QA finding
- The page and the issue open with the verdict in one line, then expected, actual, numbered steps, and the video and the screenshot of the first run that failed — a reader decides without the JSON.
- Factoree writes the verdict, the expected result and the steps from the check that it ran, not from agent words — the steps are then the ones that failed.
- The JSON of the check stays under "Show the check" and in the issue — a run reads it.
- Factoree records a video in each run of a reproduction and keeps one — the runs must have the same speed.

## Out
- A zoom, a voice and an edited video.
- A severity for a QA finding.
- A video of the base side.
- New pictures for a run that ended before this release.

## How I know it works
- A page that loads its data late, a fading message and a footer below the fold each give a screenshot that holds the checked text, outlined.
- The video of a form shows the pointer on the button, the label of each step and the result.
- A FAC run whose page changes gives a proof pack with a picture before, a picture after and one video.
- A QA finding opens with its verdict, and a person can repeat it from the numbered steps. The video plays on a phone.
