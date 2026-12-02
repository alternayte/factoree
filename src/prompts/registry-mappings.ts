import { registryMappingLine, type RegistryMapping } from "~/domain/products/registry-mappings.js";

/**
 * docs/specs/registry-mapping.md. The body of the "Registry mappings" section of the implementer,
 * user validator and setup prompts. An agent must not "fix" a target source it sees in a registry
 * file, and must not expect the pull request to show it.
 */
export const registryMappingsBody = (mappings: readonly RegistryMapping[]): string => {
  const url = mappings.filter((mapping) => mapping.kind === "url");
  const go = mappings.filter((mapping) => mapping.kind === "go");
  return [
    "The product maps these private package sources, which this sandbox cannot reach, to targets that it can reach:",
    ...mappings.map((mapping) => `- ${registryMappingLine(mapping)}`),
    "",
    ...(url.length === 0
      ? []
      : [
          "Factoree replaced each source prefix with its target prefix in the files of the worktree before the bootstrap. " +
            "The registry files, the lockfiles and the scripts therefore show the target sources.",
          "When Factoree captures the change, it replaces each target prefix with its source prefix. " +
            "The pull request therefore shows the private sources, and a file whose only difference is this replacement is not part of the change.",
          "Do not change a target source back to its private source, and do not replace a private source with its target in a file. " +
            "A new lockfile entry that names a target source is correct.",
        ]),
    ...(go.length === 0
      ? []
      : [
          "The environment sets GOPROXY, GOPRIVATE, GONOSUMDB and GONOPROXY, so Go fetches each mapped module through its target. " +
            "Do not change these variables, and do not change a module path. go.sum stays as it is.",
        ]),
  ].join("\n");
};
