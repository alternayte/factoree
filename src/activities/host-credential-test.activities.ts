import {
  runHostCredentialTests,
  type HostCredentialTestPassDependencies,
  type HostCredentialTestPassResult,
} from "~/domain/products/host-credential-health.js";

/** docs/specs/host-credential-health.md. The activity of the `host-credential-test` schedule. */
export const createHostCredentialTestActivities = (dependencies: HostCredentialTestPassDependencies) => ({
  async testHostCredentials(): Promise<HostCredentialTestPassResult> {
    return await runHostCredentialTests(dependencies);
  },
});
