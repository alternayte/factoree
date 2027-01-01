-- docs/specs/pr-proof.md. The two settings of a repository, the PR proofs and the mark on their runs.
ALTER TABLE "Repository" ADD COLUMN "pr_proof_mode" TEXT NOT NULL DEFAULT 'off',
ADD COLUMN "pr_proof_fails_check" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "pr_proof" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "repository_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "merge_base_sha" TEXT,
    "trigger" TEXT NOT NULL,
    "asked_by" TEXT,
    "issue" JSONB,
    "issue_edited" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "conclusion" TEXT,
    "result" TEXT,
    "report" JSONB,
    "remarks" JSONB,
    "contract_run_id" TEXT,
    "comment_id" TEXT,
    "taken_run_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "pr_proof_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pr_proof_repository_id_number_created_at_idx" ON "pr_proof"("repository_id", "number", "created_at");
CREATE INDEX "pr_proof_tenant_id_idx" ON "pr_proof"("tenant_id");
ALTER TABLE "pr_proof" ADD CONSTRAINT "pr_proof_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Run" ADD COLUMN "pr_proof_id" TEXT;
CREATE INDEX "Run_pr_proof_id_idx" ON "Run"("pr_proof_id");
ALTER TABLE "Run" ADD CONSTRAINT "Run_pr_proof_id_fkey" FOREIGN KEY ("pr_proof_id") REFERENCES "pr_proof"("id") ON DELETE CASCADE ON UPDATE CASCADE;
