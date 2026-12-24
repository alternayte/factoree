# Setup exam

Amends `docs/specs/repository-setup-and-services.md` (the setup report and its API) and `docs/specs/live-matrix.md` (one more command that drives an install).

## What it does
`just exam` runs a setup on 40 public repositories through a real install and scores each result against an answer sheet that a person wrote first. 30 repositories stay the same, and 10 are new in each pass. The result page shows, per release, how many repositories passed, which failed and why, with cost and time. It shows whether Factoree works on a repository it has never seen.

## Decisions

### Repositories
- 30 fixed repositories, picked by type: about 20 applications with a database, a web page or several packages, and about 10 libraries. — Customers bring applications.
- They cover TypeScript, Python, .NET, Java or Kotlin, Go, Ruby, PHP and Rust, and hold at least 3 monorepos, 3 repositories over 500 MB and 3 on an old toolchain. — These are the cases a list of popular libraries leaves out.
- 10 new repositories per pass follow the same types. The script draws them at random from a GitHub search and records the seed. — A fixed set stops proving "any repository" once Factoree is fixed against it.
- A repository qualifies when it has an open-source licence, a commit in the last 12 months, and CI on Linux that runs tests and is green at the pinned commit. — A red repository has no known right answer.
- A drawn repository leaves the draw only when it does not qualify, and the page names the reason. A new repository never comes back in a later pass. — Nobody can drop a hard one.
- A change to the 30 starts a new set version, and the page compares only passes of the same version. — A score over other repositories is no trend.

### Answer sheet
- A sheet holds the source URL, the commit, the type, the count of tests that its own CI runs on Linux, the services that these tests need, and the CI run it was read from. — It is evidence that does not come from the setup agent.
- The count leaves out tests that need a secret or an outside account. — Factoree holds none of them.
- A sheet for a test tool that writes no report Factoree reads lists the accepted test commands instead of a count. — Plain `cargo test` writes no such report.
- The sheets are one YAML file in `tests/live/exam/`. An assistant can draft a sheet, and a person confirms it before the pass. `just exam` refuses an unconfirmed sheet. — An answer written after the result proves nothing.

### Copies
- `just exam-copies` copies each repository at its commit into a GitHub organisation used only for the exam, with its history up to that commit, its tags, its LFS files and its relative submodules. — The GitHub App must be installed to open the pull request, and version tools read the tags.
- The copies are private and have GitHub Actions turned off. — Customer repositories are private, and no copied workflow may run.
- The copies keep their workflow files. — The setup agent reads the CI of a repository first.

### Pass
- `just exam` drives the install at `LIVE_FACTOREE_URL` through the administration API. A person starts it, and no schedule does. — It tests the path of a customer, and it costs money.
- The page takes a pass only from a tagged release or release candidate, by the rule of `just live`. — A pass on a branch proves the branch.
- Each try runs in a new product, which the script copies from a template product and deletes after it saved the result. — A setup prompt holds what the last setup of the product proved, so a kept product would learn between passes.
- The template product and the exam product use two Linear teams with no other product. — One Linear team maps to one product.
- The person names one sandbox provider per pass, Kiln or E2B, and the page shows the provider, the runner, the model and the prompt version. — Results of two providers or two models do not compare.
- Nobody helps a setup: no added host, no secret, no second setup. — The number shows what works with no person.
- A pass needs a cost cap in USD. The script reads the cost of each ended setup and starts no more at the cap. — A setup ignores the monthly budget of its product.
- The script runs 3 setups at once by default. — The runs of the install need sandboxes too.
- The script closes each setup pull request, deletes its branch and merges none. — A merge creates Linear issues and warm snapshots.
- A pass that stops continues from its saved results. — A finished setup is paid for.

### Score
- "Passed" needs a proven bootstrap, a proven `test` command that ran at least 90% of the count on the sheet, or an accepted command, and each needed service proven. — Factoree can then judge a change in the repository.
- "Partial" is any other setup with a pull request, and "failed" is the rest. The headline counts only "passed", once for the 30 and once for the 10. — A config with only a lint command cannot judge a change.
- The setup report records how many tests passed, failed and were skipped in the proven test report, and the setup history API returns the parts of the report as data. Only passed tests count toward the 90%. — Today the report says only that the test report was readable, and the API returns Markdown.
- A fault of the install, the sandbox provider or the model provider is "not judged", and the script tries that repository once more. — It says nothing about the repository.
- A pass with a repository that is still "not judged", or that hit its cost cap, is incomplete and gives no headline. — A missing result must not raise the rate.
- A fixed repository whose result differs from the last pass runs twice more. The page then says "better", "worse" or "unstable". The headline keeps the first try. — One try can differ by chance.
- Each partial or failed result has one cause: denied host, missing system package, toolchain, memory or disk, no tests found, too few tests, service, time limit, or other. The script reads it from the diagnosis, the failed part and the denied hosts, and a person names each "other". — The counts show what to fix next.

### Results
- The script writes one JSON file per pass in `docs/build/setup-exam/` and renders `docs/build/setup-exam.md`. A person commits both. — The page and its data stay in one place, with a review.
- The README shows the two numbers of the newest complete pass, with its release and provider, and links to the page. — The claim stands next to its proof.
- The result blocks no release. — A person decides what a drop means.

## Out
- A ticket, a run or a code change on the copied repositories.
- A planted fault that the proposed checks must catch.
- A repository whose tests fail at the pinned commit.
- Windows, macOS and mobile builds.
- A comparison with other products.
- A setup of a public repository with no GitHub App.

## How I know it works
- `just exam` with a missing key, copy or confirmed sheet exits 78, names the item and starts no setup.
- A complete pass shows 40 repositories, each passed, partial or failed, with cost, time and one cause per result that did not pass.
- A repository where the setup proves only a lint command reads "partial".
- A repository whose sheet says 1,000 tests and whose proof ran 400 reads "partial" with the cause "too few tests".
- With a low cost cap, the pass ends incomplete and the page shows no headline for it.
- A pass that is stopped and started again runs no finished repository a second time.
- After a pass, the organisation has no open setup pull request, Linear has no new issue, and the exam product is gone.
- The prompt of a setup in a second pass names no part from the first pass.
