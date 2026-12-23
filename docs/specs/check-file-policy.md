# Check file policy

Amends `docs/specs/check-isolation.md` (the marked patch), `docs/specs/autonomy-levels.md`, `docs/specs/pr-review-merge-and-deploy.md` (the L4 conditions) and DI-19.02.

## What it does
A product decides what Factoree does with a patch that changes a check-defining file or weakens an existing test. By default the pull request opens ready for review, lists the files first, and never merges by itself. Factoree finds a weakened test by a run of the original test files against the new code.

## Decisions

### The policy
- The product setting "Changes to checks" has three values. `hold` opens the pull request ready and keeps auto-merge off. `draft` opens a draft, as today. `allow` lists the files and does nothing else. — A docs site and a payments service need different answers.
- The default is `hold`, for new and existing products. — A person still decides the merge, and review apps that skip drafts now see the change.
- `.factoree/config.yaml` cannot set it. — A patch must not relax the rule that judges it.
- Each change writes a product policy history row. — A lower guard needs an audit trail.
- The policy only lowers what a run may do. Below L3 the pull request stays a draft, and an unstable or Not proven check still makes a draft. — Those rules answer other questions.
- The mark covers the whole diff of the pull request against its base, and each new head computes it again. — A follow-up commit can add or remove the change.
- `hold` is a named L4 condition. The proof pack, the state check and "Needs your attention" name the files. — The reader must see why nothing merges.
- The protected core of a self pull request stays refused under every value. — The verifier never edits the verifier.

### The original tests
- An existing test file is a file at the base SHA that matches Factoree's fixed list of test path patterns, or that a frozen `testPath` names. — The list covers the common stacks with no setup.
- When the patch edits or deletes one, Factoree puts the original files back in the reviewer's check sprite of the attempt and runs the tests there. — That sprite is not the source of publication, so the verified patch stays untouched.
- The run starts after the reviewer session ends with no blocker. It can overlap user validation. A failed user validation cancels it. — The check adds the least time on the critical path.
- It runs the verify commands in their order, up to and including the one named `test`, or every verify command when none has that name. — Factoree does not parse a test framework, and `test` can need the output of a command before it, such as `build`.
- A command before `test` that fails marks the patch, as a build error does. — `test` could then read an old build and pass.
- A deleted test file marks the patch, also when the original files pass. — The change is correct today, and the protection is gone tomorrow.
- With `verify.testReport` (`docs/specs/test-review.md`), a test that ran from the original files and is missing from the patch marks it too. Factoree runs the commands before `test` again with the files of the patch before it compares. — A test can leave a file that stays, and the build still holds the original tests.
- Any other pass marks nothing. — The old expectations still hold.
- A failure, a build error or a timeout marks the patch, and the policy applies. The proof pack names the files and shows the output tail. — A requested behaviour change looks the same as a hidden break, and only a person can tell them apart.
- A mark starts no repair and spends no budget. — An old test that must now fail is correct work.
- A new test file and an unchanged renamed file never start this run. — They remove no expectation.
- The reviewer prompt lists each edited or deleted test file and asks which criterion the edit serves. — The answer helps the reader, and it gates nothing.
- In a change set, the run covers each target that edits an existing test file. — One weak target weakens the set.
- The run counts toward the run deadline and has a `run_stage` row named `original_tests`. — An operator must see what it costs.

## Out
- A policy per repository or per path. CODEOWNERS and GitHub rulesets cover that.
- A judgement by an agent that a test is weak.
- Mutation tests.
- Fewer or faster tests in a repository. `docs/specs/test-review.md` covers that.

## How I know it works
- The product page shows "Changes to checks" set to `hold`, and a change to it adds one policy history row.
- An L3 run that adds a dependency to `package.json` opens a pull request that is ready for review, with `package.json` first in the proof pack.
- The same change at L4 stays open with auto-merge off, and the state check names `package.json`.
- With `draft`, the same change opens a draft. With `allow` at L4, it merges when the other conditions hold.
- A patch that adds a skip marker to a test that would fail is marked, and the proof pack shows that test failing from the original file.
- A patch that only reformats a test file is not marked.
- A patch that deletes a test file that still passes is marked.
- A patch that adds a new test file has no `original_tests` row.
- A patch that only reformats a test file is not marked in a repository whose `test` command needs the output of its `build` command.
