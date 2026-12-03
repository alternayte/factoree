// docs/specs/release-0-1-0.md, DI-15.03. The image build bakes these values into its environment
// from build arguments (deploy/docker/Dockerfile). A build outside the image reports "dev".
// `sandboxImageDefault` is the sandbox image digest that the release pins (DI-15.04). The install
// settings read it as the default and keep an override for a custom image.
export interface BuildInfo {
  version: string;
  commit: string;
  buildDate: string;
  sandboxImageDefault: string | null;
  /**
   * docs/specs/self-retro.md, DI-21.432. The repository that ships this code, as `owner/name`. A
   * report goes to it. A fork's build sets its own with the build argument UPSTREAM_REPOSITORY.
   */
  upstreamRepository: string;
  /**
   * DI-21.432. False only when the release workflow built the image from a release tag and set the
   * build argument UPSTREAM_RELEASE=true. Lines and causes of a modified build may not match upstream.
   */
  modifiedBuild: boolean;
  /** DI-21.433. The gzipped tar of the build source in the image, or null outside the image. */
  sourceArchivePath: string | null;
  /** DI-21.433. The file that lists the commits of the build, newest first, or null. */
  buildCommitsPath: string | null;
}

export const DEFAULT_UPSTREAM_REPOSITORY = "alternayte/factoree";

const value = (raw: string | undefined): string | null =>
  raw === undefined || raw.trim() === "" ? null : raw.trim();

export const buildInfoOf = (env: NodeJS.ProcessEnv): BuildInfo => ({
  version: value(env.FACTOREE_VERSION) ?? "dev",
  commit: value(env.FACTOREE_COMMIT) ?? "unknown",
  buildDate: value(env.FACTOREE_BUILD_DATE) ?? "unknown",
  sandboxImageDefault: value(env.FACTOREE_SANDBOX_IMAGE_DEFAULT),
  upstreamRepository: value(env.FACTOREE_UPSTREAM_REPOSITORY) ?? DEFAULT_UPSTREAM_REPOSITORY,
  modifiedBuild: value(env.FACTOREE_UPSTREAM_RELEASE) !== "true",
  sourceArchivePath: value(env.FACTOREE_SOURCE_ARCHIVE),
  buildCommitsPath: value(env.FACTOREE_BUILD_COMMITS),
});

export const buildInfo: BuildInfo = buildInfoOf(process.env);
