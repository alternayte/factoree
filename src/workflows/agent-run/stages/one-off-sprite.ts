// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { buildRepositoryUrl } from "../../../domain/products/repository-url.js";
import { buildSandboxActivities } from "../activities.js";
import { CostCapReached, rethrowControl, type Run } from "../run.js";

/**
 * The input of a sprite that serves one check outside the attempt loop: the triage of a PR reviewer
 * check, or the check of a bring-current merge. It holds the repository at one ref, with no
 * reference repository, no skill and no registry.
 */
export const oneOffSpriteInput = (run: Run, repository: { fullName: string; githubInstallationId: string }, ref: string) => ({
  runId: run.id,
  tenantId: run.input.tenantId,
  productId: run.input.productId,
  primary: { url: buildRepositoryUrl(run.input.product.repositoryBaseUrl, repository.fullName), ref },
  references: [],
  defaults: {
    stagingRead: run.input.product.stagingRead,
    spriteRetentionHours: run.input.product.spriteRetentionHours,
    allowedDomains: run.input.product.allowedDomains,
  },
  environment: {},
  organizationSkills: null,
  githubInstallationId: repository.githubInstallationId,
  skillRegistry: null,
});

/**
 * docs/specs/sandbox-provider-spillover.md. Selects the sandbox provider, then prepares the sprite
 * there, inside the wait for a sandbox slot. A configuration fault ends FAILED_CONFIGURATION with the
 * sentence, and a stop or the deadline ends the Run.
 */
export const prepareOneOffSprite = async <T>(
  run: Run,
  urls: { repositoryUrl: string; targetRepositoryUrls?: string[] },
  prepare: (sandbox: ReturnType<typeof buildSandboxActivities>) => Promise<T>,
  configurationSentence: string,
): Promise<T> => {
  try {
    return await prepareInSlot(run, urls, prepare);
  } catch (error) {
    return await run.failFrom(error, configurationSentence);
  }
};

/**
 * DI-21.370. As `prepareOneOffSprite`, for a step the run can go on without: a fault of the
 * preparation gives the error instead of ending the run. A stop, the deadline and the cost cap still
 * end it.
 */
export const tryPrepareOneOffSprite = async <T>(
  run: Run,
  urls: { repositoryUrl: string; targetRepositoryUrls?: string[] },
  prepare: (sandbox: ReturnType<typeof buildSandboxActivities>) => Promise<T>,
  configurationSentence: string,
): Promise<{ sprite: T } | { error: unknown }> => {
  try {
    return { sprite: await prepareInSlot(run, urls, prepare) };
  } catch (error) {
    if (error instanceof CostCapReached || run.remainingMs() <= 0) return await run.failFrom(error, configurationSentence);
    rethrowControl(error);
    return { error };
  }
};

const prepareInSlot = async <T>(
  run: Run,
  urls: { repositoryUrl: string; targetRepositoryUrls?: string[] },
  prepare: (sandbox: ReturnType<typeof buildSandboxActivities>) => Promise<T>,
): Promise<T> =>
  await run.required(
    await run.withSandboxSlot(async (budgetMs) => {
      await buildSandboxActivities(budgetMs).selectSandboxProvider({
        runId: run.id,
        tenantId: run.input.tenantId,
        productId: run.input.productId,
        ...urls,
      });
      return await prepare(buildSandboxActivities(Math.max(1, Math.min(budgetMs, run.remainingMs()))));
    }),
  );
