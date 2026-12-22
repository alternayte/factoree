import { forwardText, urlMappingsOf, type RegistryMapping } from "~/domain/products/registry-mappings.js";
import type { ResolvedProjectConfig } from "./project-runtime-config.js";

/**
 * docs/specs/registry-mapping.md, DI-21.385. The configuration of `.factoree/config.yaml` with each
 * command string forward mapped, as the forward rewrite maps the files: the bootstrap, the warm,
 * each verify, the coverage, the test report, each probe, the seed and the preview command. Factoree reads the file
 * before the rewrite, so without this a command keeps a private source. The bootstrap key reads the
 * configuration before this, so it stays the key of the committed file.
 */
export const mappedConfigOf = <T extends ResolvedProjectConfig>(resolved: T, mappings: readonly RegistryMapping[]): T => {
  if (urlMappingsOf(mappings).length === 0) return resolved;
  const text = (value: string): string => forwardText(value, mappings);
  const { runtime } = resolved;
  return {
    ...resolved,
    runtime: {
      ...runtime,
      bootstrapCommand: runtime.bootstrapCommand === null ? null : text(runtime.bootstrapCommand),
      ...(runtime.warmCommand === undefined || runtime.warmCommand === null ? {} : { warmCommand: text(runtime.warmCommand) }),
      ...(runtime.probes === undefined ? {} : { probes: runtime.probes.map((probe) => ({ ...probe, run: text(probe.run) })) }),
      ...(runtime.coverage === undefined || runtime.coverage === null ? {} : { coverage: { ...runtime.coverage, run: text(runtime.coverage.run) } }),
      ...(runtime.testReport === undefined || runtime.testReport === null || runtime.testReport.run === null
        ? {}
        : { testReport: { ...runtime.testReport, run: text(runtime.testReport.run) } }),
      ...(runtime.services === undefined || runtime.services === null || runtime.services.seed === null
        ? {}
        : { services: { ...runtime.services, seed: text(runtime.services.seed) } }),
    },
    verifyCommands: resolved.verifyCommands.map((command) => ({ ...command, run: text(command.run) })),
    preview: resolved.preview === null ? null : { ...resolved.preview, command: text(resolved.preview.command) },
  };
};
