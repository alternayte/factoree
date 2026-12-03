/**
 * docs/specs/live-matrix.md, docs/specs/drain-mode.md. The drain-upgrade scenario: the upgrade from
 * the previous release to the candidate, with drain mode.
 *
 * The install starts on the previous release. The scenario opens a run, turns on drain mode and
 * delegates a second issue, which waits as WAITING_FOR_UPDATE. The open run finishes while the
 * drain page lists it. The human then deploys the candidate. A worker of the newer release ends
 * drain mode at boot, and the held run starts on the candidate within a minute.
 */
import { HELD_LINE } from "~/domain/runs/drain-mode.js";
import { compareReleases } from "~/domain/runs/upgrade-check.js";
import { delegate, MINUTE, POLL_MS, RUN_TIMEOUT_MS, waitForNewRun, waitForStatus, waitUntil } from "../context.js";
import { FIXTURE, fixtureDescription, liveToken } from "../fixtures.js";
import { agentPosts } from "../linear.js";
import { newestTaggedVersion, releaseVerdict } from "../release.js";
import type { Scenario } from "../scenario.js";

const HELD_AT_DELEGATION = { slug: "drain-mode", line: 1 };
const OPEN_RUN_FINISHES = { slug: "drain-mode", line: 2 };
const HELD_RUN_STARTS = { slug: "drain-mode", line: 4 };

/** How long the scenario waits for the human to deploy the candidate. */
const DEPLOY_WAIT_MS = 120 * MINUTE;
/** drain-mode.md: the held run starts within a minute of the new worker. One poll of slack. */
const START_LIMIT_MS = MINUTE + POLL_MS;

const OPEN_STATUSES = ["PREPARING", "IMPLEMENTING", "VERIFYING", "USER_VALIDATING", "REVIEWING", "REPAIRING", "PUBLISHING"];

export const drainUpgrade = (): Scenario => {
  let previous = "";
  let drainTurnedOn = false;
  return {
    name: "drain-upgrade",
    rows: [HELD_AT_DELEGATION, OPEN_RUN_FINISHES, HELD_RUN_STARTS],
    repositories: [FIXTURE],
    credentials: [],
    async precheck(context) {
      const missing: string[] = [];
      const installed = await context.api.version();
      const verdict = await releaseVerdict(installed);
      if (!verdict.tagged) missing.push(`The install must run the previous release before drain-upgrade: ${verdict.reason}.`);
      previous = installed.version;
      const newest = await newestTaggedVersion();
      if (verdict.tagged && newest === installed.version) {
        missing.push(`The install already runs ${installed.version}, the newest tag. drain-upgrade starts on the previous release and needs a newer candidate tag to deploy.`);
      }
      if ((await context.api.drain()).on) missing.push("Drain mode is on. Turn it off in Settings > Install first.");
      if (!(await context.api.me()).operatorAdmin) missing.push("The owner of LIVE_FACTOREE_API_KEY is no operator admin, so it cannot turn on drain mode.");
      return missing;
    },
    async run(context, record) {
      const token = liveToken();
      const open = await delegate(context, {
        title: `Factoree live drain-upgrade open run ${token}`,
        description: fixtureDescription(token, FIXTURE),
        l3: true,
      });
      record.evidence(open.identifier);
      const openRun = await waitForNewRun(context, open, [], 5 * MINUTE);
      await waitForStatus(context, openRun.id, OPEN_STATUSES, 20 * MINUTE);

      await context.api.setDrain(true);
      drainTurnedOn = true;
      context.log("Turned on drain mode.");
      const heldIssue = await delegate(context, {
        title: `Factoree live drain-upgrade held run ${token}`,
        description: fixtureDescription(`${token}-held`, FIXTURE),
        l3: true,
      });
      record.evidence(heldIssue.identifier);
      const held = await waitForNewRun(context, heldIssue, [], 5 * MINUTE);
      const heldPost = await waitUntil(`the held line on ${heldIssue.identifier}`, 5 * MINUTE, async () =>
        (await agentPosts(context.linear, heldIssue.id)).find((post) => post.body.includes(HELD_LINE)),
      ).catch(() => null);
      record.row(
        HELD_AT_DELEGATION,
        held.status === "WAITING_FOR_UPDATE" && heldPost !== null,
        `run ${held.id.slice(0, 8)} is ${held.status}; ${heldPost === null ? "no post holds the held line" : "the session shows the held line"}`,
        { atStart: true },
      );

      // The drain page lists the open run on every read until it ends.
      let reads = 0;
      let unlisted = 0;
      const finished = await waitUntil(`the open run ${openRun.id} ending`, RUN_TIMEOUT_MS, async () => {
        const run = await context.api.run(context.workspaceId, openRun.id);
        if (run.terminal) return run;
        const view = await context.api.drain();
        reads += 1;
        if (!(view.openRuns ?? []).some((entry) => entry.runId === openRun.id)) unlisted += 1;
        return null;
      });
      record.row(
        OPEN_RUN_FINISHES,
        finished.status === "READY_FOR_HUMAN" && reads > 0 && unlisted === 0,
        `the open run ${openRun.id.slice(0, 8)} ended ${finished.status}; the drain page listed it on ${reads - unlisted} of ${reads} reads`,
        { atStart: true },
      );

      context.log(`Deploy the release candidate now. The scenario waits for GET /version to change from ${previous}.`);
      const candidate = await waitUntil("the deploy of the candidate", DEPLOY_WAIT_MS, async () => {
        const installed = await context.api.version().catch(() => null);
        return installed !== null && installed.version !== previous ? installed : null;
      });
      const deployedAt = Date.now();
      const later = compareReleases(candidate.version, previous) > 0;
      const started = await waitUntil(`run ${held.id} leaving WAITING_FOR_UPDATE`, 5 * MINUTE, async () => {
        const run = await context.api.run(context.workspaceId, held.id);
        return run.status === "WAITING_FOR_UPDATE" ? null : { run, at: Date.now() };
      }).catch(() => null);
      const view = await context.api.drain();
      const release = (view.openRuns ?? []).find((entry) => entry.runId === held.id)?.release ?? null;
      record.row(
        HELD_RUN_STARTS,
        later && !view.on && started !== null && started.at - deployedAt <= START_LIMIT_MS && release === candidate.version,
        `the install moved from ${previous} to ${candidate.version}${later ? "" : ", which is no later release"}; drain mode is ${view.on ? "on" : "off"}; ${started === null ? "the held run did not start" : `the held run started ${Math.round((started.at - deployedAt) / 1000)} s after the new version answered, on release ${release ?? "unknown"}`}`,
      );
    },
    // A failure must not leave the install in drain mode. On the previous release no worker ends it,
    // so the scenario turns it off. On a newer release the worker should have ended it at boot.
    async afterCleanUp(context, record) {
      if (!drainTurnedOn) return;
      const view = await context.api.drain();
      if (!view.on) return;
      const installed = await context.api.version();
      if (installed.version === previous) {
        await context.api.setDrain(false);
        record.fact("Drain mode is off after the scenario", true, `the scenario turned drain mode off on ${previous}`);
      } else {
        record.fact("Drain mode is off after the scenario", false, `drain mode is still on with ${installed.version}. Turn it off in Settings > Install.`);
      }
    },
  };
};
