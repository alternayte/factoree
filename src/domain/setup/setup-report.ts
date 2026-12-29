import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import type { DerivedHost } from "./derived-hosts.js";

/**
 * docs/specs/repository-setup-and-services.md. One part of a proposed `.factoree/config.yaml` that
 * the setup proof checks on its own. The pull request holds only the parts that passed.
 */
export type SetupPartKind = "bootstrap" | "verify" | "services" | "preview" | "account" | "stack" | "probe" | "coverage" | "test-report";

export interface SetupPartResult {
  kind: SetupPartKind;
  /**
   * The verify command name, the account name, the probe name, or the stack name. The kind for the
   * other parts. docs/specs/proof-without-a-page.md: a `probe` part is one probe of `probes`, and
   * the `coverage` part is `verify.coverage`. docs/specs/test-review.md: the `test-report` part is
   * `verify.testReport`.
   * GitHub issue 82: a `stack` is a stack the setup agent found and did not propose, so it never
   * passes and Factoree never proves it.
   */
  name: string;
  passed: boolean;
  /** Why the part failed, in one line, or null when it passed. */
  reason: string | null;
  /** The last lines of the output of a failed part, already redacted. */
  logTail?: string;
  /**
   * docs/specs/private-stack-onboarding.md. Where the setup agent took the part from: a file and a
   * step, such as `.github/workflows/ci.yml step "Test"`, or "none". Absent in an older report.
   */
  source?: string;
}

/** The setup report: the result of every part, and what the setup sandbox reached. */
export interface SetupReport {
  parts: SetupPartResult[];
  /** The hosts the setup sandbox reached, when the provider records egress. */
  observedHosts: string[];
  /** The hosts outside the allow list that the setup sandbox tried, when the provider records egress. */
  deniedHosts: string[];
  /**
   * docs/specs/host-credentials.md. The credential hosts and redirect hosts the setup sandbox
   * reached. Absent in a report written before host credentials existed.
   */
  credentialHosts?: string[];
  /** False when the provider records no egress (E2B), so both host lists are empty. */
  egressRecorded: boolean;
  /** The fakes the proposal adds, by compose service and API. */
  fakes: Array<{ service: string; name: string }>;
  /** The app changes the setup agent names for parts it could not configure from `.factoree/`. */
  appChanges: string[];
  /**
   * docs/specs/setup-app-change-issues.md. The app changes an open app-change issue already
   * requests, with that issue. Absent in a report made before it existed.
   */
  alreadyRequested?: Array<{ change: string; issue: string }>;
  /**
   * docs/specs/claude-code-runner.md. True when the proposal held an `agents` block, which the
   * proven config drops. Absent in a report made before it existed.
   */
  agentsBlockRemoved?: boolean;
  /**
   * docs/specs/private-stack-onboarding.md. The derived hosts that nothing covered when the proof
   * ran, so the operator adds each one. Absent in a report made before it existed.
   */
  derivedHosts?: DerivedHost[];
  /**
   * docs/specs/private-stack-onboarding.md. "passed", "failed", or "skipped" when the provider has
   * no warm snapshots. Absent when no warm proof was due, such as after a failed cold bootstrap.
   */
  warmProof?: "passed" | "failed" | "skipped";
  /**
   * docs/specs/sandbox-memory-and-size.md. The peak memory and disk of the proof sandboxes, next to
   * the memory and the disk the guest had, in MB. Absent when no sampler ran.
   */
  resources?: { peakMemoryMb: number; peakDiskMb: number; memoryMb: number; diskMb: number };
  /**
   * docs/specs/registry-mapping.md. Each registry mapping that applied in the proof, with the count
   * of files its forward rewrite changed. A `go` mapping changes no file, so its count is null.
   * Absent when the product has no mapping, and in a report made before it existed.
   */
  registryMappings?: Array<{ kind: "url" | "go"; source: string; target: string; files: number | null }>;
  /**
   * docs/specs/commit-format.md. The commit subject template the config sets, with the files and the
   * commit count the setup agent read for it, or null when it named none. Absent when the config sets
   * no format, and in a report made before it existed.
   */
  commitFormat?: { subject: string; source: string | null };
}

/** Why a part that depends on another part did not run. */
const DEPENDS_ON_PREVIEW = "it needs the preview, which failed";

/**
 * Builds the config the pull request proposes: the agent's proposal without the parts that failed.
 * Comments and key order of the proposal stay. Null when nothing can be proposed: the bootstrap
 * failed, or no verify command passed, which the config schema requires.
 */
export const provenConfigOf = (proposal: string, parts: readonly SetupPartResult[]): string | null => {
  const failed = (kind: SetupPartKind, name?: string): boolean =>
    parts.some((part) => part.kind === kind && !part.passed && (name === undefined || part.name === name));
  if (failed("bootstrap")) return null;

  const document = parseDocument(proposal);
  const verify = document.getIn(["verify", "commands"]);
  if (isSeq(verify)) {
    verify.items = verify.items.filter((item) => !(isMap(item) && failed("verify", String(item.get("name")))));
    if (verify.items.length === 0) return null;
  }
  if (failed("services")) {
    document.delete("services");
    document.delete("docker");
  }
  if (failed("preview")) document.delete("preview");
  // docs/specs/claude-code-runner.md. The Product selects the runner of each role, so a proven
  // config holds no `agents` block.
  document.delete("agents");
  const accounts = document.get("accounts");
  if (isSeq(accounts)) {
    accounts.items = accounts.items.filter((item) => !(isMap(item) && failed("account", String(item.get("name")))));
    if (accounts.items.length === 0) document.delete("accounts");
  }
  // docs/specs/proof-without-a-page.md. A probe or a coverage command that failed its proof is left out.
  const probes = document.get("probes");
  if (isMap(probes)) {
    probes.items = probes.items.filter((pair) => !failed("probe", String(isScalar(pair.key) ? pair.key.value : pair.key)));
    if (probes.items.length === 0) document.delete("probes");
  }
  if (failed("coverage")) document.deleteIn(["verify", "coverage"]);
  // docs/specs/test-review.md. A test report that failed its proof is left out too.
  if (failed("test-report")) document.deleteIn(["verify", "testReport"]);
  return document.toString();
};

const PART_OF_CONFIG_KEY: Record<string, SetupPartKind> = {
  bootstrap: "bootstrap",
  verify: "verify",
  services: "services",
  docker: "services",
  preview: "preview",
  accounts: "account",
  probes: "probe",
};

/**
 * docs/specs/secret-in-patch.md. Fails each setup part that holds a secret of the setup patch, with
 * the reason. A hit in `.factoree/config.yaml` belongs to the part of its top-level key; a hit in any
 * other `.factoree/` file, such as `compose.yaml`, belongs to the services. The reason names the place
 * and the secret, never the value.
 */
export const failPartsWithSecrets = (
  parts: readonly SetupPartResult[],
  hits: ReadonlyArray<{ file: string; line: number | null; description: string }>,
  config: string,
): SetupPartResult[] => {
  const configLines = config.split("\n");
  const document = parseDocument(config);
  /** DI-21.287. The name of the `verify.commands` or `accounts` item whose text holds the line. */
  const itemNameAt = (path: string[], line: number): string | null => {
    const sequence = document.getIn(path);
    if (!isSeq(sequence)) return null;
    // The offset of the start of the line, and of the start of the next one.
    const start = configLines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
    const end = start + (configLines[line - 1]?.length ?? 0);
    for (const item of sequence.items) {
      if (!isMap(item) || item.range === undefined || item.range === null) continue;
      const [from, , to] = item.range;
      if (start < to && end >= from) return String(item.get("name"));
    }
    return null;
  };
  const lineRange = (line: number): [number, number] => {
    const start = configLines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
    return [start, start + (configLines[line - 1]?.length ?? 0)];
  };
  const lineWithin = (path: string[], line: number): boolean => {
    const node = document.getIn(path, true) as { range?: [number, number, number] | null } | undefined;
    if (node?.range === undefined || node.range === null) return false;
    const [start, end] = lineRange(line);
    return start < node.range[2] && end >= node.range[0];
  };
  const probeNameAt = (line: number): string | null => {
    const probes = document.get("probes");
    if (!isMap(probes)) return null;
    const [start, end] = lineRange(line);
    for (const pair of probes.items) {
      if (!isScalar(pair.key) || pair.key.range === undefined || pair.key.range === null) continue;
      const value = pair.value as { range?: [number, number, number] | null } | null;
      const to = value?.range === undefined || value.range === null ? pair.key.range[2] : value.range[2];
      if (start < to && end >= pair.key.range[0]) return String(pair.key.value);
    }
    return null;
  };
  /** The part kind and, for a list part, the part name. A null name fails every part of the kind. */
  const reasons = new Map<string, { kind: SetupPartKind; name: string | null; found: string[] }>();
  for (const hit of hits) {
    let kind: SetupPartKind = "services";
    let name: string | null = null;
    if (hit.file === ".factoree/config.yaml") {
      kind = "bootstrap";
      for (const text of configLines.slice(0, hit.line ?? 0)) {
        const key = /^([A-Za-z_][\w-]*)\s*:/.exec(text)?.[1];
        if (key !== undefined) kind = PART_OF_CONFIG_KEY[key] ?? "bootstrap";
      }
      if (hit.line !== null && kind === "verify") name = itemNameAt(["verify", "commands"], hit.line);
      if (hit.line !== null && kind === "account") name = itemNameAt(["accounts"], hit.line);
      // docs/specs/proof-without-a-page.md. A hit under `verify.coverage` fails the coverage part
      // alone, and a hit under `probes` fails the probe that holds it.
      if (hit.line !== null && kind === "verify" && name === null && lineWithin(["verify", "coverage"], hit.line)) {
        kind = "coverage";
        name = "coverage";
      }
      if (hit.line !== null && kind === "verify" && name === null && lineWithin(["verify", "testReport"], hit.line)) {
        kind = "test-report";
        name = "test-report";
      }
      if (hit.line !== null && kind === "probe") name = probeNameAt(hit.line);
    }
    const key = `${kind}\0${name ?? ""}`;
    const entry = reasons.get(key) ?? { kind, name, found: [] };
    entry.found.push(hit.description);
    reasons.set(key, entry);
  }
  const reasonOf = (found: string[]): string => `it holds a secret, so Factoree does not push it: ${found.join("; ")}`;
  const result = parts.map((part) => {
    const found = [...reasons.values()]
      .filter((entry) => entry.kind === part.kind && (entry.name === null || entry.name === part.name))
      .flatMap((entry) => entry.found);
    return found.length === 0 ? part : { ...part, passed: false, reason: reasonOf(found) };
  });
  for (const entry of reasons.values()) {
    if (result.some((part) => part.kind === entry.kind && (entry.name === null || part.name === entry.name))) continue;
    result.push({ kind: entry.kind, name: entry.name ?? entry.kind, passed: false, reason: reasonOf(entry.found) });
  }
  return result;
};

/** Marks every account as failed when the preview failed, because an account signs in on the preview. */
export const withPreviewDependents = (parts: readonly SetupPartResult[]): SetupPartResult[] => {
  const previewFailed = parts.some((part) => part.kind === "preview" && !part.passed);
  return parts.map((part) =>
    previewFailed && part.kind === "account" && part.passed ? { ...part, passed: false, reason: DEPENDS_ON_PREVIEW } : part,
  );
};

const partName = (part: SetupPartResult): string =>
  part.kind === "verify"
    ? `verify command \`${part.name}\``
    : part.kind === "account"
      ? `account \`${part.name}\``
      : part.kind === "stack"
        ? `stack \`${part.name}\` (not proposed)`
        : part.kind === "probe"
          ? `probe \`${part.name}\``
          : part.kind === "coverage"
            ? "coverage command"
            : part.kind === "test-report"
              ? "test report"
              : part.kind;

const partLabel = (part: SetupPartResult): string =>
  part.source === undefined ? partName(part) : `${partName(part)} (from ${part.source === "none" ? "no repository file" : part.source})`;

/**
 * docs/specs/private-stack-onboarding.md. The sources file the setup agent writes: one line per
 * part, `<kind>[ <name>]: <source>`, such as `verify test: .github/workflows/ci.yml step "Test"`.
 */
export const parseSetupSources = (text: string): Map<string, string> => {
  const sources = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*(bootstrap|services|preview|verify|account|probe|coverage|test-report|commits)(?:\s+([^:]+?))?\s*:\s*(.+?)\s*$/.exec(line);
    if (match === null) continue;
    const kind = match[1]!;
    const name = match[2] ?? kind;
    sources.set(`${kind}:${name}`, match[3]!.slice(0, 300));
  }
  return sources;
};

/** The longest proof input Factoree takes for one probe. */
const PROBE_INPUT_MAX_CHARS = 1_000;

/**
 * docs/specs/proof-without-a-page.md. The probe inputs file the setup agent writes: one line per
 * probe, `<probe>: <input>`, such as `db: SELECT 1`. The setup proof runs each probe with its input
 * in $FACTOREE_PROBE_INPUT. The agent knows the read tool of each service, so Factoree holds no
 * input per technology. A later line for the same probe wins.
 */
export const parseProbeInputs = (text: string): Map<string, string> => {
  const inputs = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*([a-z0-9][a-z0-9-]{0,39})\s*:\s*(\S.*?)\s*$/.exec(line);
    if (match === null) continue;
    inputs.set(match[1]!, match[2]!.slice(0, PROBE_INPUT_MAX_CHARS));
  }
  return inputs;
};

/** The most stacks one left-out file can name, and the longest output kept for one. */
const LEFT_OUT_LIMIT = 20;
const LEFT_OUT_LOG_CHARS = 2_000;

/**
 * GitHub issue 82. The left-out file the setup agent writes: one entry per stack it found and did
 * not propose, as `<stack>: <reason>`, optionally followed by indented lines of command output.
 * Each entry becomes a failed `stack` part, so the report and the next setup name it.
 */
export const parseLeftOutStacks = (text: string): SetupPartResult[] => {
  const parts: SetupPartResult[] = [];
  let current: { name: string; reason: string; log: string[] } | null = null;
  const flush = (): void => {
    if (current === null) return;
    const log = current.log.join("\n").trim();
    parts.push({
      kind: "stack",
      name: current.name,
      passed: false,
      reason: current.reason,
      ...(log === "" ? {} : { logTail: log.slice(-LEFT_OUT_LOG_CHARS) }),
    });
    current = null;
  };
  for (const line of text.split("\n")) {
    const entry = /^(\S[^:]{0,60}?)\s*:\s*(\S.*)$/.exec(line);
    if (entry !== null && !/^\s/.test(line)) {
      flush();
      if (parts.length >= LEFT_OUT_LIMIT) break;
      current = { name: entry[1]!.trim(), reason: entry[2]!.trim().slice(0, 300), log: [] };
      continue;
    }
    if (current !== null && line.trim() !== "") current.log.push(line.replace(/^ {1,4}/, ""));
  }
  flush();
  return parts.slice(0, LEFT_OUT_LIMIT);
};

/** Each part with the source the setup agent named for it. */
export const withSources = (parts: readonly SetupPartResult[], sources: ReadonlyMap<string, string>): SetupPartResult[] =>
  parts.map((part) => {
    const source = sources.get(`${part.kind}:${part.name}`);
    return source === undefined ? part : { ...part, source };
  });

/** The pull request body and the report the product page shows. */
export const renderSetupReport = (report: SetupReport): string => {
  const lines: string[] = ["## Factoree setup", ""];
  const passed = report.parts.filter((part) => part.passed);
  const failed = report.parts.filter((part) => !part.passed);
  lines.push(
    failed.length === 0
      ? "Factoree proved every part of this configuration in a fresh sandbox."
      : "Factoree proved the parts below in a fresh sandbox. The configuration holds only the parts that passed.",
    "",
    "### Proven",
    "",
    ...(passed.length === 0 ? ["Nothing."] : passed.map((part) => `- ${partLabel(part)}`)),
    "",
  );
  if (failed.length > 0) {
    lines.push("### Not proven, so left out", "");
    for (const part of failed) {
      lines.push(`- ${partLabel(part)}: ${part.reason ?? "it failed."}`);
      if (part.logTail !== undefined && part.logTail.trim() !== "") {
        lines.push("", "  ```", ...part.logTail.split("\n").map((line) => `  ${line}`), "  ```");
      }
    }
    lines.push("");
    // GitHub issue 86. An empty list of denied hosts says nothing when the provider records none.
    if (!report.egressRecorded) {
      lines.push("The sandbox provider records no blocked requests, so a part that failed on a host outside the allow list names no host here.", "");
    }
  }
  if (report.fakes.length > 0) {
    lines.push("### Fakes", "", ...report.fakes.map((fake) => `- ${fake.name}, answered by the compose service \`${fake.service}\`. Its data is not real.`), "");
  }
  if (report.appChanges.length > 0) {
    const requested = new Map((report.alreadyRequested ?? []).map((found) => [found.change, found.issue]));
    lines.push(
      "### App changes",
      "",
      "When this pull request merges, Factoree creates a Linear issue for each change below that no open issue requests, and delegates it to itself.",
      "",
      ...report.appChanges.map((change) => {
        const issue = requested.get(change);
        return issue === undefined ? `- ${change}` : `- ${change} (already requested: ${issue})`;
      }),
      "",
    );
  }
  if (report.agentsBlockRemoved === true) {
    lines.push(
      "### Agents block",
      "",
      "Factoree removed the `agents` block. The product page selects the runner of each role, and Factoree ignores the block.",
      "",
    );
  }
  if ((report.registryMappings ?? []).length > 0) {
    lines.push(
      "### Registry mappings",
      "",
      "Factoree applied these registry mappings in the proof sandbox. This pull request and the repository keep the private sources.",
      "",
      ...(report.registryMappings ?? []).map((mapping) =>
        mapping.kind === "go"
          ? `- Go modules under \`${mapping.source}\` through GOPROXY \`${mapping.target}\``
          : `- \`${mapping.source}\` to \`${mapping.target}\`: ${String(mapping.files ?? 0)} ${mapping.files === 1 ? "file" : "files"} rewritten`,
      ),
      "",
    );
  }
  if (report.commitFormat !== undefined) {
    lines.push(
      "### Commit format",
      "",
      `Factoree writes each pull request title and commit subject as \`${report.commitFormat.subject}\`, ` +
        (report.commitFormat.source === null ? "and the setup agent named no source for it." : `from ${report.commitFormat.source}.`),
      "",
    );
  }
  if (report.warmProof === "passed") {
    lines.push("The bootstrap and the services also passed in a sandbox restored from a snapshot, as every run starts.", "");
  } else if (report.warmProof === "skipped") {
    lines.push("The sandbox provider takes no snapshots, so Factoree did not prove a warm restore. A run on it starts cold.", "");
  }
  // docs/specs/sandbox-memory-and-size.md. The peaks of the proof next to the sandbox size.
  if (report.resources !== undefined) {
    const { peakMemoryMb, peakDiskMb, memoryMb, diskMb } = report.resources;
    const share = (peak: number, total: number): string => (total > 0 ? ` (${Math.round((peak / total) * 100)}%)` : "");
    lines.push(
      "### Sandbox resources",
      "",
      `The proof used at most ${peakMemoryMb} MB of ${memoryMb} MB memory${share(peakMemoryMb, memoryMb)} and ${peakDiskMb} MB of ${diskMb} MB disk${share(peakDiskMb, diskMb)}.`,
      "",
    );
  }
  if ((report.derivedHosts ?? []).length > 0) {
    lines.push(
      "### Hosts the repository names",
      "",
      "The committed files name these hosts, and no allow list, host credential or registry mapping covers them. Add each one to the product allow list, or add a host credential for a private feed. Sandboxes reach public-internet hosts only, so a feed on a private network needs a registry mapping to a feed they can reach.",
      "",
      ...(report.derivedHosts ?? []).map((entry) =>
        `- \`${entry.host}\`${entry.repository === undefined ? "" : ` (\`${entry.repository}\`)`}, from \`${entry.source}\``,
      ),
      "",
    );
  }
  lines.push("### Network", "");
  if (!report.egressRecorded) {
    lines.push("The sandbox provider records no egress, so the allow list is the whole ecosystem host list.");
  } else {
    lines.push(
      report.observedHosts.length === 0 ? "The bootstrap reached no host." : `The bootstrap reached: ${report.observedHosts.map((host) => `\`${host}\``).join(", ")}.`,
    );
    if ((report.credentialHosts ?? []).length > 0) {
      lines.push("", `The host credentials reached: ${(report.credentialHosts ?? []).map((host) => `\`${host}\``).join(", ")}.`);
    }
    if (report.deniedHosts.length > 0) {
      lines.push(
        "",
        `Denied, because they are outside the ecosystem host list: ${report.deniedHosts.map((host) => `\`${host}\``).join(", ")}. ` +
          "Add a host to the product allow list once, then run setup again.",
      );
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
};

const FIRST_ERROR = /\b(error|exception|fatal|failed)\b|\[FAIL\]/i;

/**
 * DI-21.728. A failure message with the output of a command in it, for a reason of one paragraph. The
 * first line says what failed, and an install log before the error must not push the error out.
 */
export const shortFailure = (message: string, maxChars = 1_000): string => {
  if (message.length <= maxChars) return message;
  const end = message.indexOf("\n");
  if (end === -1) return `${message.slice(0, maxChars / 2)}\n…\n${message.slice(-maxChars / 2)}`;
  return `${message.slice(0, Math.min(end, 300))}\n…\n${failureExcerpt(message.slice(end + 1), 25, 15, maxChars)}`;
};

/**
 * DI-21.14. The excerpt of a failed command in the setup report. A test runner prints the reason
 * of the first failure and then a list of every failed test, so the tail alone holds only names:
 * the anthology setup of 2026-11-05 reported 28 failed tests and no reason. The excerpt keeps the
 * lines from the first error on, and the tail.
 */
export const failureExcerpt = (log: string, headLines = 25, tailLines = 15, maxChars = 4000): string => {
  const lines = log.trim().split("\n");
  if (lines.length <= headLines + tailLines) return lines.join("\n").slice(-maxChars);
  const first = lines.findIndex((line) => FIRST_ERROR.test(line));
  const tail = lines.slice(-tailLines);
  if (first === -1 || first >= lines.length - tailLines) return lines.slice(-(headLines + tailLines)).join("\n").slice(-maxChars);
  const head = lines.slice(first, Math.min(first + headLines, lines.length - tailLines));
  const gap = lines.length - tailLines - (first + head.length);
  const excerpt = [...head, ...(gap > 0 ? [`… ${String(gap)} lines …`] : []), ...tail].join("\n");
  return excerpt.length <= maxChars ? excerpt : `${excerpt.slice(0, maxChars / 2)}\n…\n${excerpt.slice(-maxChars / 2)}`;
};
