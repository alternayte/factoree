# Cost limits

Amends `docs/factoree-sdd.md` §33, §48, §50 and §53, `docs/specs/drain-mode.md` (the held row, the sweep and the PR workflow wait), `docs/specs/agent-session-usage-and-hangs.md`, `docs/specs/draft-of-failed-run.md` and DI-14.43. Closes the spend part of handover H-12. Issue #132.

## What it does
A product gets an optional cost cap per run and an optional budget per calendar month, both in USD. Before each agent session of a run, Factoree compares the run's spend with the cap, and ends the run as COST_CAP_REACHED at the cap. A runner with its own spend limit, Claude Code today, also gets what is left of the cap, so the cap holds inside a session too. When the monthly budget is spent, a new run waits as WAITING_FOR_BUDGET and starts when an admin raises the budget or the UTC month turns. Open runs finish.

## Decisions
- `Product.maxRunCostUsd` and `Product.monthlyBudgetUsd` are nullable and null by default — an upgrade changes no behaviour. The product page shows "No cost cap" and "No monthly budget" until one is set, and setup proposes values for the first product.
- Each change of either field is a `ProductPolicyChange` row — a budget is policy, and its history must show who moved it.
- Before each agent session of a run, an activity sums the `AgentSession.costUsd` of the run. At or over the cap, the run ends with the new failure reason COST_CAP_REACHED in the new category COST of `CATEGORY_BY_REASON` — the next human action is to raise the cap or split the issue, which no other category asks.
- The failure post names the spend, the cap and the stage — a cap that stops a run must say so in numbers.
- A run stopped by the cap keeps its last patch, so "Publish as draft" works as for any failed run. A run stopped before any check sprite has no patch, and the post says so — the money already spent is not thrown away.
- A runner uses its own spend limit where it has one, and every runner gets the check between sessions — this is the tightest cap each runner allows.
- The Claude Code runner adds `--max-budget-usd <cap minus run spend>` at each session start and at each resume — a resume after a hung session is a new process, and the remaining cap stays under the run cap whether the CLI counts a resume from zero or from the session total.
- A Claude Code result with subtype `error_max_budget_usd` gives the new session outcome `cost_cap`. The run then ends COST_CAP_REACHED and spends no repair — the agent did not fail, the money ran out.
- The opencode runner gets the between-session check only. The build reads the CLI help of the pinned opencode version. If it has a per-session spend flag, the runner passes it as Claude Code does; if it has none, the check between sessions is the only one — a step limit is not a spend limit, and this spec adds no turn limit.
- A future runner, a cloud runner included, follows the same rule: its spend flag if it has one, else the between-session check only.
- The product page says per role whether the cap holds inside a session ("enforced in session") or only between sessions ("checked between sessions"), from the role's runner — the overshoot differs by runner, and the page must not hide it.
- A follow-up run and a PR follow-up run are new runs with their own cap — the monthly budget bounds a work item that keeps coming back.
- The monthly budget sums every agent session of the product that records a cost in the current UTC calendar month: `AgentSession.costUsd` of its runs, `RepositorySetup.sessionUsage.costUsd` of its setup runs, `RetroSession.costUsd` of its retros, and the QA sweep sessions of issue #127 when they exist — the run table alone misses setup and retro spend, which live in their own rows.
- The month is the calendar month in UTC — one rule, easy to check against a provider invoice.
- A session with `costUsd` null counts as 0 and the run page lists it as "cost unknown". The product page warns for a role when the newest session of its runner and model has `costUsd` null — a cap that cannot see the spend must not look like one that holds.
- When the monthly budget is spent, a delegation, a follow-up reply and a PR follow-up start create a held row with the new status WAITING_FOR_BUDGET and no workflow — the delegation is not lost, and the drain-mode row already carries a run with no workflow.
- The blocked-by check runs first. A run with an open blocker waits as WAITING_FOR_BLOCKERS, and the sweep moves it to WAITING_FOR_BUDGET when its blockers close and the budget is still spent. Drain mode comes before the budget: during drain a run waits as WAITING_FOR_UPDATE — one status per row, and the deploy wait is the shorter one.
- The held message is an elicitation: "This product spent its monthly budget of <budget> USD. A workspace admin can raise it on the product page. Factoree starts this run when the budget is raised or when the month ends on <date> UTC." It posts once per held run.
- A reply to a held run gets the same text, as in drain mode — no workflow exists to take it.
- The drain-mode sweep also starts WAITING_FOR_BUDGET runs, oldest first, with the deterministic workflow id and REJECT_DUPLICATE, once the product's spend is under the budget — a raise or the new month releases them with no new machinery.
- A PR workflow that would start a PR follow-up child asks the drain activity, which now also reports a spent budget, and waits 60 s and asks again — the PR workflow awaits its child, so it cannot move the start to a row. The same `patched` gate covers it.
- Open runs, QUEUED ones included, run to their end and their spend counts — every accepted run finishes as promised.
- A scheduled retro skips a product whose budget is spent and records the reason in the retro faults. A setup run starts regardless and counts — a product with no proven config cannot run at all.
- A Linear stop or a UI stop of a held run ends it CANCELLED with STOPPED_BY_HUMAN, as for a drain-held run.
- At 80% of the monthly budget, the product page and the Runs page show a banner with the spend and the budget — the operator sees the limit before it holds runs.
- Sandbox provider cost is not counted — Factoree does not know the provider's price.
- No turn limit — time, silence and money already bound a session, and a turn cap fails long sessions that do real work.

## Out
- Budgets per tenant or per install.
- Sandbox, storage and search cost.
- A cheaper model picked automatically near the cap.
- Billing, invoices and chargeback.
- A cost cap per setup run.

## How I know it works
- A product with `maxRunCostUsd` 0.50 and a seeded FAC issue that needs a repair ends COST_CAP_REACHED. The Linear post names the spend, 0.50 and the stage. "Publish as draft" then opens a draft.
- A Claude Code implementer session with 0.10 left shows `--max-budget-usd 0.10` in its command, ends with the outcome `cost_cap`, and the run ends COST_CAP_REACHED with no repair spent.
- A hung Claude Code session resumes with `--max-budget-usd` equal to the cap minus the run's recorded spend.
- An opencode role shows "checked between sessions" on the product page. A Claude Code role shows "enforced in session".
- With `monthlyBudgetUsd` spent, a new delegation waits as WAITING_FOR_BUDGET with the held message, and the open run finishes. Raising the budget starts the waiting run within a minute.
- A request-changes review on an open PR with the budget spent starts no PR follow-up run until the budget is raised.
- A setup run's and a retro's cost appear in the product's monthly spend.
- A product whose reviewer model reports no cost shows the warning, and its sessions show "cost unknown".
- With both fields null, a run behaves as on 0.25.0.
- `just verify` passes.
