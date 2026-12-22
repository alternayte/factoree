/**
 * The typed sandbox and runner configuration for one Project. Phase 3 builds the
 * `.factoree/config.yaml` loader that produces this value. SDD section 15 describes the source
 * file. Phase 2 receives the value already built, so nothing here parses YAML.
 */
export interface ProjectRuntimeConfig {
  bootstrapCommand: string | null;
  /**
   * docs/specs/run-speed.md. The warm command, which runs only when Factoree takes a warm
   * snapshot. Absent in a history recorded before it existed.
   */
  warmCommand?: string | null;
  /** SDD section 29. An empty list denies all egress. */
  allowedDomains: string[];
  /**
   * docs/specs/egress-honesty-and-issue-status.md. True when `.factoree/config.yaml` declares a
   * non-empty `sandbox.allowedDomains`, which narrows the Product list. Absent in an old history.
   */
  sandboxAllowListDeclared?: boolean;
  /**
   * docs/specs/repository-setup-and-services.md. The globs of the files whose content keys the
   * warm snapshot. Absent in a history recorded before it existed.
   */
  keyFiles?: string[];
  /**
   * docs/specs/repository-setup-and-services.md. The ecosystem hosts the bootstrap phase adds to
   * the allow list. The agent phase never gets them. Absent in an old history.
   */
  bootstrapAllowedDomains?: string[];
  /**
   * docs/specs/system-packages.md. The sorted Debian packages Factoree installs as root before any
   * repository command. Absent when the repository names none, and in an old history.
   */
  systemPackages?: string[];
  /** docs/specs/repository-setup-and-services.md. The compose stack, or null. Absent in an old history. */
  services?: ServicesConfig | null;
  /** docs/specs/repository-setup-and-services.md. True when the sandbox runs Docker. Absent in an old history. */
  docker?: boolean;
  /** docs/specs/repository-setup-and-services.md. The sign-in accounts. Absent in an old history. */
  accounts?: AccountConfig[];
  implementerRunner: string;
  validatorRunner: string;
  reviewerRunner: string;
  /** docs/specs/claude-code-runner.md. Absent in an old history, where the refiner took the validator runner. */
  refinerRunner?: string;
  /** docs/specs/claude-code-runner.md. True when `.factoree/config.yaml` holds an `agents` block Factoree ignored. */
  agentsBlockIgnored?: boolean;
  /** SDD section 42, DI-21.67. The effective repair budget of the run. */
  repairMaxAttempts: number;
  /**
   * Issue #43, DI-21.67. Where `repairMaxAttempts` comes from: the repository file or the Product
   * setting. Absent in a history recorded before the Product setting existed.
   */
  repairBudgetSource?: RepairBudgetSource;
  /**
   * Issue #44, DI-21.68. The browser check limits from `validation.browser`. Absent in a history
   * recorded before they existed, which takes the defaults.
   */
  browserLimits?: BrowserLimits;
  stagingRead: boolean;
  /** SDD section 51. */
  spriteRetentionHours: number;
  /**
   * docs/specs/proof-without-a-page.md. The probes of `.factoree/config.yaml`, in name order. Absent
   * in a history recorded before they existed.
   */
  probes?: ProbeConfig[];
  /** docs/specs/proof-without-a-page.md. `verify.coverage`, or null. Absent in an older history. */
  coverage?: CoverageConfig | null;
  /** docs/specs/test-review.md. `verify.testReport`, or null. Absent in an older history. */
  testReport?: TestReportConfig | null;
  /**
   * docs/specs/commit-format.md. True when the `commits` subject of the repository names `{type}`, so
   * the refiner proposes a change type. Absent in an older history, which asks for none.
   */
  commitTypeWanted?: boolean;
}

/** docs/specs/proof-without-a-page.md. One named read-only command that reads the state of a service. */
export interface ProbeConfig {
  name: string;
  /** The shell command. It reads its input from $FACTOREE_PROBE_INPUT. */
  run: string;
  description: string;
}

/** docs/specs/proof-without-a-page.md. The coverage command and the repository path of its report. */
export interface CoverageConfig {
  run: string;
  report: string;
}

/**
 * docs/specs/test-review.md. The repository path of the test report, and the command that writes it.
 * A null `run` means that the verify command named `test` writes it.
 */
export interface TestReportConfig {
  run: string | null;
  report: string;
}

/** The requested bootstrap hosts that the ecosystem host list covers. An empty request adds none. */
const ecosystemHostsOf = (requested: string[]): string[] =>
  requested.length === 0 ? [] : narrowAllowList(requested, [...ECOSYSTEM_HOSTS]);

/**
 * The allow list of the bootstrap phase: the repository allow list and its ecosystem bootstrap
 * hosts. It is part of the bootstrap key, because it decides what the bootstrap can install.
 */
export const bootstrapAllowListOf = (runtime: Pick<ProjectRuntimeConfig, "allowedDomains" | "bootstrapAllowedDomains">): string[] => [
  ...new Set([...runtime.allowedDomains, ...(runtime.bootstrapAllowedDomains ?? [])]),
];

/** docs/specs/repository-setup-and-services.md. The compose stack of a repository. */
export interface ServicesConfig {
  /** The compose file of the repository, relative to its root. */
  compose: string;
  profiles: string[];
  /** The command that fills the stack once, after the bootstrap, or null. */
  seed: string | null;
  waitTimeoutSeconds: number;
  /**
   * docs/specs/change-sets.md. The compose project name of a target of a change set, so the stacks of
   * two targets never collide. Absent for a run with one target, which keeps the default name.
   */
  project?: string;
}

/** docs/specs/repository-setup-and-services.md. One account a browser assertion can sign in as. */
export interface AccountConfig {
  name: string;
  username: string;
  password: string;
  /** The sign-in steps. A fill value may name {username} and {password}. */
  steps: SignInStep[];
  /** The step that proves the account is signed in. */
  check: Extract<SignInStep, { action: "expectText" | "expectVisible" }>;
}

export type SignInStep = Extract<BrowserStep, { action: "goto" | "click" | "fill" | "reload" | "expectText" | "expectVisible" }>;

export const DEFAULT_PROJECT_RUNTIME_CONFIG: ProjectRuntimeConfig = {
  bootstrapCommand: null,
  warmCommand: null,
  allowedDomains: [],
  implementerRunner: "opencode",
  validatorRunner: "opencode",
  reviewerRunner: "opencode",
  refinerRunner: "opencode",
  repairMaxAttempts: 2,
  stagingRead: false,
  spriteRetentionHours: 24,
};

import type { FactoreeConfig } from "~/domain/products/factoree-config.js";
import type { BrowserStep } from "~/domain/validation/validation-plan.js";
import { narrowAllowList } from "./sandbox.js";
import { ECOSYSTEM_HOSTS } from "~/domain/setup/ecosystem-hosts.js";
import type { BrowserLimits } from "~/domain/validation/browser-limits.js";
import { effectiveRepairBudget, type RepairBudgetSource } from "./repair-budget.js";
import { wantsCommitType } from "~/domain/publishing/commit-format.js";
import { normalizeSystemPackages } from "./system-packages.js";

/** SDD section 35. One configured deterministic verification command. */
export interface VerificationCommand {
  /** The name recorded with the result. It is unique inside one Run. */
  name: string;
  /** The exact shell command. It runs through `sh -c` from a clean environment. */
  run: string;
  /**
   * docs/specs/change-sets.md. The checkout of the target the command belongs to, in a change set.
   * Absent for a run with one target, whose commands run in the primary worktree.
   */
  workingDirectory?: string;
  /** docs/specs/change-sets.md. The environment of that target, its MISE_CONFIG_FILE. Absent for one target. */
  env?: Record<string, string>;
}

/**
 * The Project-level values that `.factoree/config.yaml` must not own. A repository must not be
 * able to widen a control the operator set on the Project.
 */
export interface ProjectDefaults {
  stagingRead: boolean;
  spriteRetentionHours: number;
  /** R-4. The egress ceiling of the Product. The repository file can only narrow it. */
  allowedDomains: string[];
  /**
   * docs/specs/claude-code-runner.md. The runner of each role of a run, as the Product resolves
   * it. Absent means opencode for every role: a build-ahead or a setup proof starts no session.
   */
  runners?: RunRunners;
  /**
   * Issue #43, DI-21.67. The repair budget of the Product, which a repository that sets
   * `repair.maxAttempts` replaces. Absent means the SDD default of 2.
   */
  repairMaxAttempts?: number;
}

/** docs/specs/claude-code-runner.md. The runner of each role that a run starts. */
export interface RunRunners {
  refiner: string;
  implementer: string;
  validator: string;
  reviewer: string;
}

export const DEFAULT_PROJECT_DEFAULTS: ProjectDefaults = {
  stagingRead: false,
  spriteRetentionHours: 24,
  allowedDomains: [],
};

/** SDD section 15 and SDD section 37. The preview the User Validator starts. */
export interface PreviewConfig {
  enabled: boolean;
  /** The exact shell command. It runs through `sh -c` from the primary worktree. */
  command: string;
  /** The URL the readiness poll requests. Its port is the port Factoree exposes. */
  readyUrl: string;
  timeoutSeconds: number;
  /** Issue #44, DI-21.69. A selector that shows once the page takes input. Absent waits for none. */
  readySelector?: string;
}

export interface ResolvedProjectConfig {
  runtime: ProjectRuntimeConfig;
  verifyCommands: VerificationCommand[];
  preview: PreviewConfig | null;
}

/**
 * SDD section 15 and section 57. Produces the runtime configuration of one Run from the
 * repository file and the Project defaults. The repository owns the bootstrap command, the
 * verification commands and the egress allow list. The Project owns staging read, the sandbox
 * retention window and the runner of each role. The repair budget is the repository's when the
 * file sets one, and the Project's otherwise (DI-21.67).
 */
export const toProjectRuntimeConfig = (
  config: FactoreeConfig,
  defaults: ProjectDefaults,
): ResolvedProjectConfig => {
  const repair = effectiveRepairBudget(config.repair.maxAttempts, defaults.repairMaxAttempts);
  const systemPackages = normalizeSystemPackages(config.bootstrap?.systemPackages ?? []);
  return {
    runtime: {
      bootstrapCommand: config.bootstrap?.command ?? null,
      // docs/specs/system-packages.md. Factoree installs them before any repository command.
      ...(systemPackages.length === 0 ? {} : { systemPackages }),
      warmCommand: config.warm?.command ?? null,
      // The same normalisation the sandbox applies, so the value carried on the Run and the value
      // sent to the adapter can never differ.
      allowedDomains: narrowAllowList(config.sandbox.allowedDomains, defaults.allowedDomains),
      sandboxAllowListDeclared: config.sandbox.allowedDomains.length > 0,
      keyFiles: config.bootstrap?.keyFiles ?? [],
      bootstrapAllowedDomains: ecosystemHostsOf(config.bootstrap?.allowedDomains ?? []),
      services:
        config.services === null
          ? null
          : {
              compose: config.services.compose,
              profiles: config.services.profiles,
              seed: config.services.seed,
              waitTimeoutSeconds: config.services.waitTimeoutSeconds,
            },
      docker: config.docker || config.services !== null,
      accounts: config.accounts.map((account) => ({
        name: account.name,
        username: account.username,
        password: account.password,
        steps: account.steps,
        check: account.check,
      })),
      implementerRunner: defaults.runners?.implementer ?? "opencode",
      validatorRunner: defaults.runners?.validator ?? "opencode",
      reviewerRunner: defaults.runners?.reviewer ?? "opencode",
      refinerRunner: defaults.runners?.refiner ?? "opencode",
      agentsBlockIgnored: config.agents !== undefined,
      repairMaxAttempts: repair.maxAttempts,
      repairBudgetSource: repair.source,
      browserLimits: {
        stepTimeoutMs: config.validation.browser.stepTimeoutSeconds * 1000,
        scenarioTimeoutMs: config.validation.browser.scenarioTimeoutSeconds * 1000,
      },
      stagingRead: defaults.stagingRead,
      spriteRetentionHours: defaults.spriteRetentionHours,
      probes: Object.keys(config.probes)
        .sort()
        .map((name) => ({ name, run: config.probes[name]!.run, description: config.probes[name]!.description })),
      coverage: config.verify.coverage === undefined ? null : { run: config.verify.coverage.run, report: config.verify.coverage.report },
      testReport: config.verify.testReport === undefined ? null : { run: config.verify.testReport.run ?? null, report: config.verify.testReport.report },
      commitTypeWanted: wantsCommitType(config.commits),
    },
    verifyCommands: config.verify.commands.map((command) => ({ name: command.name, run: command.run })),
    preview:
      config.preview === null
        ? null
        : {
            enabled: config.preview.enabled,
            command: config.preview.command,
            readyUrl: config.preview.readyUrl,
            timeoutSeconds: config.preview.timeoutSeconds,
            ...(config.preview.readySelector === undefined ? {} : { readySelector: config.preview.readySelector }),
          },
  };
};
