# Read transcripts

Amends `docs/specs/retro-agent.md` (who reads a kept transcript, and its number), `docs/specs/run-visibility.md` (the run page) and SDD §60 and §61. GitHub issue #241.

## What it does
The run page lists each kept transcript of the run. A link opens one transcript as a timeline: what the agent wrote, each tool call with its input, each tool result, and the time of each tool call. The administration API serves the same data. A person who asks why a session took long reads the answer on the page.

## Decisions

### What a transcript holds
- The page reads the text that the worker already stores. The runner, the workflow and the stored format do not change. — Older transcripts open too.
- Factoree shows only a time that the runner wrote into its event stream. It shows "not recorded" for a tool call with no time. — A time that Factoree guesses is no evidence.
- Claude Code 2.1.319 writes a time on each assistant and user event. The time of a tool call is the time the model finished the call. — Checked on the output of the pinned CLI.
- opencode 1.19.5 writes the start and the end of each tool call. — Checked on the output of the pinned CLI.
- A CLI that writes no time, such as an older Claude Code, gives "not recorded". — Factoree records no time of its own, because both pinned runners write one.
- The page shows the time from a call to its result when the transcript holds both times. — This is the number that explains a long session.
- Each runner reads its own events. A line that no runner knows shows as plain text. — No output disappears when a CLI adds an event.
- Two kinds of event are left out: the `step_start` and `step_finish` events of opencode. The download holds them. — They hold only token counts, and the run page shows the usage.
- A tool call that only the tool input list holds comes last, with no time. — opencode writes a call to its stream only when the call ends.

### Address
- A transcript has the address role and attempt. The attempt counts the kept transcripts of the role in the run, so a continued session has more than one. — The stored rows already count this way.
- The address of a listed transcript never moves, and no later transcript gets it. — A link in an issue or a message must open the same transcript, or none.
- Factoree gives the number under a lock, one above the highest number that the role ever had in the run. The run stores that highest number. The same invocation keeps its number. — Two sessions can end together, and retention can delete the row with the highest number.
- Factoree stores the transcript first, and gives the number after it. When the worker stops between the two, the next read gives the number. — The write of a large transcript must not wait for the lock or fail on a transaction limit.
- Two older rows can hold the same pair. The first read stores a number of its own for each row: the oldest row keeps the number, and each other row gets the next one. No migration changes the rows. — Each stored transcript stays readable, and the retro export writes each one to its own file.

### Access
- `GET /admin/runs/:id/transcripts` lists the transcripts. `GET /admin/runs/:id/transcripts/:role/:attempt` returns one. Every member of the workspace can read them. — The same check as `GET /admin/runs/:id`.
- A run of another tenant answers as an unknown run. — SDD §52.
- A transcript whose object is gone answers 410 with the reason. An object store that is not set or does not answer gives 503. — Neither is a fault of Factoree, and only the second can pass.
- Factoree redacts the text again with the secrets that the product holds now, after it reads the events. — A quote or a line break in a secret is escaped in JSON, so the first redaction could miss it in an older transcript.
- From now on, the redactor also removes the JSON form of each secret. — The stored text must not hold it.

### Size
- The second route returns one page of the timeline: at most 200 entries by default and 500 at most, 1 MiB of text, and 32 KiB for one entry. The page has "Show more". — A transcript can hold many MB.
- With `format=text`, the route returns the whole redacted text as a file. The page has "Download text". — A person can search it with their own tools.
- Factoree unpacks at most 32 MiB of one transcript, and says so when it cut one. — A small gzip can hold a very large text.
- Factoree reads and redacts a transcript in steps, and other requests run between them. Each redaction rule reads the whole text. — A large transcript must not block a webhook or a health probe, and no secret may cross a border unseen.
- A long text shows its first lines and a button for the rest. — A tool result is often long and seldom read.

### The text is untrusted
- The page shows each text as text. It renders no HTML and no Markdown, and makes no link. — The agent, the repository and web pages can write into a transcript.
- The download is `text/plain` with `nosniff`, as an attachment. — A browser never runs it.

### No transcript
- When the product keeps no transcripts, the run page says so and names "Keep transcripts" with a link to the product.
- Retention deletes the row, so nothing tells a deleted transcript from one that Factoree never kept. When the setting is on and the run ended before the retention, the page says that a kept transcript is deleted by now. It does not say that one existed. — A change to retention is out.

## Out
- Transcripts of products that do not keep them.
- A change to retention, or a record of a deleted transcript.
- Transcripts of setup, retro and test review sessions. Factoree keeps none.
- A search in a transcript.
- A live view of a running session.

## How I know it works
- A run of a product with "Keep transcripts" on lists one transcript for each session that ended, with its role, attempt, size and time.
- A Claude Code transcript opens as a timeline, and each tool call shows its time and how long it ran.
- An opencode transcript opens as a timeline, and each tool call shows its time and how long it ran.
- A transcript in the object store opens. After its object is deleted by hand, the page says that the stored object is gone.
- A run of a product with "Keep transcripts" off says that no transcript is kept and links to the setting.
