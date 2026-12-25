// What an install admin looks at: the self retro, the webhook health, the API keys, and the open
// workflows that drain mode waits for.
import { Client, Connection } from "@temporalio/client";
import { groupedMetricsOf } from "~/domain/self-retro/metrics.js";
import { outwardScrub, sharedWordIndex } from "~/domain/self-retro/outward-scrub.js";
import { fingerprintOf, type CheckedSelfFinding } from "~/domain/self-retro/self-finding.js";
import { objectStoreFingerprint } from "~/domain/retro/transcript.js";
import { PrismaInstallSettingsStore } from "~/persistence/prisma/install-settings.prisma.js";
import { PrismaSelfRetroSettingsStore, PrismaSelfRetroStore } from "~/persistence/prisma/self-retro.prisma.js";
import { PrismaWebhookHealthStore } from "~/persistence/prisma/webhook-health.prisma.js";
import { IMPLEMENTER_PROMPT_VERSION } from "~/prompts/implementer.js";
import { REFINER_PROMPT_VERSION } from "~/prompts/refiner.js";
import { SELF_RETRO_PROMPT_VERSION } from "~/prompts/self-retro.js";
import { USER_VALIDATOR_PROMPT_VERSION } from "~/prompts/user-validator.js";
import { RELEASE_MEMO_KEY } from "~/workflows/release.js";
import { DAY, HOUR, MINUTE, ago, at } from "../clock.js";
import { RELEASE, sha256, uuid } from "../ids.js";
import { runIdOf } from "./runs.js";
import { PEOPLE, type World } from "./world.js";

type Finding = Omit<CheckedSelfFinding, "fingerprint" | "protectedCore">;

const FINDINGS: Finding[] = [
  {
    kind: "behaviour",
    failureClass: "validator.selector-recheck",
    title: "Tell the validator to read the page before it writes a selector",
    cause: "In 5 runs the validator wrote a selector from the text of the criterion, and the page used another label. The acme/shop-web run for SHOP-176 looked for the button \"Choose size\", and the page says \"Size\". The re-check fixed each one, and it cost one more round.",
    change: "Add one sentence to the validator prompt: take a snapshot of the page first, and copy the role and the name from it.",
    runIds: ["SHOP-176", "SHOP-189", "SHOP-194", "FAC-83", "FAC-92"].map(runIdOf),
    citedLines: [{ path: "src/prompts/user-validator.ts", line: 212, text: "\"Select an element by its role, label, text or data-testid, such as `role=button[name=\\\"Save\\\"]`, \" +" }],
    prediction: { metric: "failure_class_rate", direction: "down", amount: 8, regressions: "one more tool call in each validator session" },
    counts: { runs: 5, workItems: 5, repairs: 3, humanTouches: 0 },
  },
  {
    kind: "behaviour",
    failureClass: "implementer.verification-failed",
    title: "Give the implementer the exact verify commands of the repository",
    cause: "In 4 runs the implementer ran a shorter form of a verify command, such as `vitest run src`, and the full command failed in the check sprite.",
    change: "List each verify command with its name in the implementer prompt, and ask for one full run before the session ends.",
    runIds: ["SHOP-154", "SHOP-168", "PAY-41", "PAY-47"].map(runIdOf),
    citedLines: [{ path: "src/prompts/implementer.ts", line: 154, text: "section(\"Repository instructions\", fields.repositoryInstructions)," }],
    prediction: { metric: "repairs_per_run", direction: "down", amount: 0.1, regressions: "" },
    counts: { runs: 4, workItems: 4, repairs: 4, humanTouches: 0 },
  },
  {
    kind: "diet",
    failureClass: "implementer.unused-rule",
    title: "Remove the rule about skills with the same name",
    cause: "No run of the window had two skills with one name, so no session used the rule. It stands in each implementer prompt.",
    change: "Delete the last two sentences of the skills section. Factoree already leaves the ignored file out of the sandbox.",
    runIds: ["SHOP-151", "FAC-71", "SHOP-157", "PAY-34"].map(runIdOf),
    citedLines: [{ path: "src/prompts/implementer.ts", line: 160, text: "\"Work Item constraint. A line that reports a name conflict names the file Factoree \" +" }],
    prediction: { metric: "cost_per_run", direction: "down", amount: 0.01, regressions: "" },
    counts: { runs: 4, workItems: 4, repairs: 1, humanTouches: 0 },
  },
];

const seedSelfRetro = async ({ prisma, masterKey, tenantId }: World): Promise<string> => {
  const settings = new PrismaSelfRetroSettingsStore(prisma, masterKey);
  await settings.write({
    ...{ schedule: "weekly", weekday: 2, hour: 5, timeZone: "Europe/Berlin", runner: "claude", model: "claude-opus-5-6", effort: "high", costCapUsd: 10 },
    ...{ credentialName: "ANTHROPIC_API_KEY", credential: "demo-self-retro-credential", modelHost: null, upstreamReports: true },
  });
  await settings.setShared(tenantId, true);
  const store = new PrismaSelfRetroStore(prisma);
  const build = { factoreeVersion: RELEASE.version, factoreeCommit: RELEASE.commit, modifiedBuild: false };
  const open = async (key: string, start: Date, windowStart: Date | null): Promise<string> => {
    const row = await at(start, () => store.start({ workflowId: `self-retro-${key}`, trigger: "schedule", windowStart, windowEnd: start, promptVersion: SELF_RETRO_PROMPT_VERSION, ...build, tenantIds: [tenantId] }));
    await prisma.selfRetro.update({ where: { id: row.id }, data: { id: uuid(`self-retro-${key}`) } });
    return uuid(`self-retro-${key}`);
  };
  const stored = (finding: Finding) => {
    const cited = finding.citedLines[0]!;
    const input = { identifiers: ["SHOP-176", "SHOP-154"], names: ["acme/shop-web", "acme/shop-api", "Acme"], sources: [], redact: (text: string) => text };
    const index = sharedWordIndex(input.sources);
    return {
      ...finding,
      fingerprint: fingerprintOf({ kind: finding.kind, failureClass: finding.failureClass, path: cited.path, lineText: cited.text }),
      protectedCore: false,
      outwardTitle: outwardScrub(finding.title, input, index),
      outwardCause: outwardScrub(finding.cause, input, index),
      outwardChange: outwardScrub(finding.change, input, index),
      duplicateOfId: null,
      revertOfId: null,
    };
  };

  const earlier = ago(8 * DAY + 6 * HOUR + 24 * MINUTE);
  const first = await open("1", earlier, null);
  await at(new Date(earlier.getTime() + 13 * MINUTE), async () => {
    await store.recordSession(first, { runCount: 27, runner: "claude", model: "claude-opus-5-6", effort: "high", outcome: "finished", costUsd: 1.96, durationMs: 11.4 * MINUTE, metrics: null });
    await store.storeFindings({ selfRetroId: first, ...build, findings: [stored(FINDINGS[1]!)] });
    await store.finish(first, "succeeded", null);
    const [finding] = await store.findings(first);
    await store.markReported(finding!.id, PEOPLE.ada.name);
  });

  const start = ago(DAY + 6 * HOUR + 24 * MINUTE);
  const latest = await open("2", start, earlier);
  await at(new Date(start.getTime() + 15 * MINUTE), async () => {
    const metrics = groupedMetricsOf(await store.metricRuns([tenantId], earlier, 500));
    // The runs of the demo hold no agent execution, so the prompt versions come from here.
    const byPromptVersion = [REFINER_PROMPT_VERSION, IMPLEMENTER_PROMPT_VERSION, USER_VALIDATOR_PROMPT_VERSION].map((promptVersion) => ({ promptVersion, ...metrics.overall }));
    await store.recordSession(latest, { runCount: metrics.overall.runs, runner: "claude", model: "claude-opus-5-6", effort: "high", outcome: "finished", costUsd: 2.31, durationMs: 13.2 * MINUTE, metrics: { ...metrics, byPromptVersion } });
    await store.storeFindings({ selfRetroId: latest, ...build, findings: [stored(FINDINGS[0]!), stored(FINDINGS[2]!)] });
    await store.addEvents(latest, [{ kind: "finding_dropped", message: "Factoree dropped the finding \"Raise the silence limit\": it cites 2 runs from 1, and a behaviour finding needs 3 or more runs from 2 or more work items." }]);
    await store.finish(latest, "succeeded", null);
  });
  return latest;
};

const seedWebhooks = async ({ prisma }: World): Promise<void> => {
  const store = new PrismaWebhookHealthStore(prisma);
  await at(ago(61 * DAY), () => store.accepted("linear", ago(61 * DAY)));
  await store.accepted("linear", ago(2 * MINUTE));
  await store.accepted("github", ago(4 * MINUTE));
  await store.passEnded({ at: ago(9 * MINUTE), mark: ago(12 * MINUTE), notRead: false });
  const delivery = (guid: string, event: string, action: string | null, failedAt: Date, attempts: number, lastStatus: number, lastAttemptAt: Date | null) =>
    store.saveRedelivery({ guid: uuid(guid), event, action, failedAt, attempts, lastStatus, lastStatusAt: lastAttemptAt ?? failedAt, lastAttemptAt });
  await delivery("delivery-1", "check_run", "completed", ago(7 * HOUR + 12 * MINUTE), 0, 502, null);
  await delivery("delivery-2", "pull_request_review", "submitted", ago(31 * HOUR), 1, 200, ago(30 * HOUR + 52 * MINUTE));
  await delivery("delivery-3", "pull_request", "closed", ago(31 * HOUR + 4 * MINUTE), 1, 200, ago(30 * HOUR + 52 * MINUTE));
};

const seedApiKeys = async ({ prisma }: World): Promise<void> => {
  const key = (name: string, start: string, created: Date, expiresAt: Date | null, lastRequest: Date | null) =>
    prisma.apikey.create({ data: { id: uuid(`key-${name}`), name, start, prefix: "fct_", referenceId: PEOPLE.ada.id, key: sha256(`key-${name}`), createdAt: created, updatedAt: created, expiresAt, lastRequest } });
  await key("nightly cost export", "fct_k3", ago(41 * DAY), null, ago(8 * HOUR + 23 * MINUTE));
  await key("release check", "fct_Vt", ago(12 * DAY), ago(-78 * DAY), ago(3 * HOUR));
  await key("grafana", "fct_9q", ago(3 * DAY), ago(-27 * DAY), null);
};

/** Starts the workflow of each open run on a queue with no worker, so drain mode finds it open. */
const openWorkflows = async ({ prisma }: World, temporalAddress: string, keys: readonly string[]): Promise<void> => {
  const connection = await Connection.connect({ address: temporalAddress });
  try {
    const client = new Client({ connection });
    for (const key of keys) {
      const { temporalWorkflowId } = await prisma.run.findUniqueOrThrow({ where: { id: runIdOf(key) } });
      if (temporalWorkflowId === null) throw new Error(`the demo run ${key} has no workflow id`);
      await client.workflow.start("agentRunWorkflow", { workflowId: temporalWorkflowId, taskQueue: "docs-shots-no-worker", memo: { [RELEASE_MEMO_KEY]: RELEASE.version } });
    }
  } finally {
    await connection.close();
  }
};

export const seedOperations = async (world: World, temporalAddress: string, objectStore: Parameters<typeof objectStoreFingerprint>[0]): Promise<Record<string, string>> => {
  await new PrismaInstallSettingsStore(world.prisma, world.masterKey).update({ objectStoreTestedSha256: objectStoreFingerprint(objectStore) });
  await seedWebhooks(world);
  await seedApiKeys(world);
  await openWorkflows(world, temporalAddress, ["SHOP-231", "SHOP-233", "FAC-118", "PAY-57", "SHOP-236"]);
  return { selfRetro: await seedSelfRetro(world) };
};
