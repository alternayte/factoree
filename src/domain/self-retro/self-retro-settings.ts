import { z } from "zod";
import { AGENT_RUNNERS, CLAUDE_CREDENTIAL_NAMES, type AgentRunnerName } from "~/domain/products/agent-settings.js";
import { isTimeZone, RETRO_SCHEDULES, retroSettingsProblems, type RetroSchedule } from "~/domain/retro/retro-settings.js";

/**
 * docs/specs/self-retro.md, DI-21.430 and DI-21.431. The self retro settings of the install. The
 * stored settings are the truth, and the Temporal Schedule `self-retro` follows them. The runner
 * credential is the install's own: a product credential belongs to one tenant.
 */
export interface SelfRetroSettings {
  schedule: RetroSchedule;
  weekday: number;
  hour: number;
  timeZone: string;
  /** Null means Claude Code. */
  runner: AgentRunnerName | null;
  model: string | null;
  effort: string | null;
  costCapUsd: number;
  /** The environment name of the runner credential, such as ANTHROPIC_API_KEY. */
  credentialName: string | null;
  credential: string | null;
  /** The model host of an opencode session. Claude Code reads its host from the credential. */
  modelHost: string | null;
  /** "Allow reports to the Factoree upstream". */
  upstreamReports: boolean;
  /** False until an install admin saved the settings once. */
  saved: boolean;
}

export const SELF_RETRO_DEFAULT_RUNNER: AgentRunnerName = "claude";

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export const selfRetroSettingsInputSchema = z
  .object({
    schedule: z.enum(RETRO_SCHEDULES),
    weekday: z.number().int().min(1).max(7),
    hour: z.number().int().min(0).max(23),
    timeZone: z.string().min(1).refine(isTimeZone, "not an IANA time zone"),
    runner: z.enum(AGENT_RUNNERS).nullable(),
    model: z.string().min(1).nullable(),
    effort: z.string().min(1).nullable(),
    costCapUsd: z.number().positive().max(1_000),
    credentialName: z.string().regex(ENV_NAME, "an environment name in capitals, such as ANTHROPIC_API_KEY").nullable(),
    /** Undefined keeps the stored credential, null clears it. */
    credential: z.string().min(1).max(4_096).nullable().optional(),
    modelHost: z
      .string()
      .transform((value) => value.trim().toLowerCase())
      .refine((value) => HOST.test(value), "a host name, such as openrouter.ai")
      .nullable(),
    upstreamReports: z.boolean(),
  })
  .strict();
export type SelfRetroSettingsInput = z.infer<typeof selfRetroSettingsInputSchema>;

export interface SelfRetroCredentialEnv {
  value: string | undefined;
  name: string | undefined;
}

/** DI-21.431. The credential the session uses: the env var wins over the stored one and locks it. */
export const effectiveSelfRetroCredential = (
  settings: Pick<SelfRetroSettings, "credentialName" | "credential">,
  env: SelfRetroCredentialEnv,
): { name: string; value: string; locked: boolean } | null => {
  if (env.value !== undefined && env.value !== "") return { name: env.name ?? CLAUDE_CREDENTIAL_NAMES[0], value: env.value, locked: true };
  if (settings.credential === null || settings.credential === "") return null;
  return { name: settings.credentialName ?? CLAUDE_CREDENTIAL_NAMES[0], value: settings.credential, locked: false };
};

/** The runner, model and effort rules of the retro row, plus the credential and the model host. */
export const selfRetroSettingsProblems = (input: SelfRetroSettingsInput, locked: boolean): Record<string, string> => {
  const runner = input.runner ?? SELF_RETRO_DEFAULT_RUNNER;
  const problems = retroSettingsProblems({ ...input, runner, productIds: [] });
  if (runner === "claude" && !locked && input.credentialName !== null && !(CLAUDE_CREDENTIAL_NAMES as readonly string[]).includes(input.credentialName)) {
    problems["credentialName"] = `Claude Code reads ${CLAUDE_CREDENTIAL_NAMES.join(" or ")}.`;
  }
  if (runner === "opencode" && input.modelHost === null) problems["modelHost"] = "An opencode session needs the host of its model provider, its only egress.";
  return problems;
};

/** The one Temporal Schedule of the self retro. */
export const SELF_RETRO_SCHEDULE_ID = "self-retro";

export const manualSelfRetroWorkflowId = (at: Date): string => `self-retro-${at.toISOString()}`;

export const SCHEDULED_SELF_RETRO_WORKFLOW_ID = "self-retro-scheduled";

/** The run id of the self retro session: no run row exists, so it names the self retro. */
export const selfRetroSessionRunId = (selfRetroId: string): string => `self-retro:${selfRetroId}`;

export const parseSelfRetroSessionRunId = (runId: string): string | null => {
  const match = /^self-retro:([^:]+)$/.exec(runId);
  return match === null ? null : match[1]!;
};
