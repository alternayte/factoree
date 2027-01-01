import { Prisma } from "@prisma/client";

/** docs/specs/benchmark.md and docs/specs/pr-proof.md. Leaves out the run rows of trials and of PR proofs. */
export const NO_BACKGROUND_RUN = { benchmarkTrialId: null, prProofId: null } as const;

/** The same filter on the "Run" row with this alias. */
export const isNoBackgroundRun = (alias: string): Prisma.Sql => Prisma.raw(`(${alias}."benchmark_trial_id" IS NULL AND ${alias}."pr_proof_id" IS NULL)`);

/** The run ids of trials and of PR proofs, after LIKE. */
export const BACKGROUND_RUN = Prisma.sql`ANY(ARRAY['benchmark:%', 'pr-proof:%'])`;
