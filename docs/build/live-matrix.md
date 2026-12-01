# Live matrix

`docs/specs/live-matrix.md` defines this file. Each row is one "How I know it works" line of a spec that needs a real service. A `passed` row records the date, the release, the run or pull request, and the git blob hash of the spec at the pass. The other rows of `docs/specs/live-matrix.md` are not built yet.

| Spec | Line | State | Mode | Date | Release | Run or pull request | Spec blob |
|---|---|---|---|---|---|---|---|
| `docs/specs/operations-and-key-rotation.md` | An operator with only `docs/operations.md`, the dumps and the key restores the compose install on a clean machine and signs in. The drill takes the dumps with one run and one pull request open, and records what each open run, each PR workflow and each sandbox lease did after the restore, the PostgreSQL growth per run and the worker memory. The local drill of 2026-12-01 in `docs/operations.md` proves the commands only. | not run | by hand | | | | |
