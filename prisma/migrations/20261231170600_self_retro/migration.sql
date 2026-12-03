-- docs/specs/self-retro.md, DI-21.430 to DI-21.434. The self retro of the install. Expand only.
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_schedule" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_weekday" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_hour" INTEGER NOT NULL DEFAULT 9;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_time_zone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_runner" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_model" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_effort" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_cost_cap_usd" DOUBLE PRECISION NOT NULL DEFAULT 5;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_credential_name" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_credential_cipher" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_model_host" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "self_retro_saved_at" TIMESTAMP(3);
ALTER TABLE "InstallSettings" ADD COLUMN "upstream_reports" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "retro_settings" ADD COLUMN "share_with_self_retro" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "pull_request_triage_drop" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "pull_request_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "finding_key" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "place" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pull_request_triage_drop_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "pull_request_triage_drop_pull_request_id_finding_key_reason_key" ON "pull_request_triage_drop"("pull_request_id", "finding_key", "reason");
CREATE INDEX "pull_request_triage_drop_run_id_idx" ON "pull_request_triage_drop"("run_id");
ALTER TABLE "pull_request_triage_drop" ADD CONSTRAINT "pull_request_triage_drop_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "self_retro" (
    "id" TEXT NOT NULL,
    "workflow_id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "window_start" TIMESTAMP(3),
    "window_end" TIMESTAMP(3) NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "factoree_version" TEXT NOT NULL,
    "factoree_commit" TEXT NOT NULL,
    "modified_build" BOOLEAN NOT NULL,
    "tenant_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "run_count" INTEGER NOT NULL DEFAULT 0,
    "runner" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "outcome" TEXT,
    "cost_usd" DOUBLE PRECISION,
    "duration_ms" INTEGER,
    "finding_count" INTEGER NOT NULL DEFAULT 0,
    "failure_message" TEXT,
    "events" JSONB NOT NULL DEFAULT '[]',
    "metrics" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    CONSTRAINT "self_retro_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "self_retro_workflow_id_key" ON "self_retro"("workflow_id");
CREATE INDEX "self_retro_status_idx" ON "self_retro"("status");

CREATE TABLE "self_finding" (
    "id" TEXT NOT NULL,
    "self_retro_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "failure_class" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "outward_title" TEXT NOT NULL,
    "outward_cause" TEXT NOT NULL,
    "outward_change" TEXT NOT NULL,
    "run_ids" TEXT[],
    "cited_lines" JSONB NOT NULL,
    "prediction" JSONB NOT NULL,
    "counts" JSONB NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "protected_core" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "duplicate_of_id" TEXT,
    "revert_of_id" TEXT,
    "factoree_version" TEXT NOT NULL,
    "factoree_commit" TEXT NOT NULL,
    "modified_build" BOOLEAN NOT NULL,
    "linear_issue_id" TEXT,
    "linear_issue_identifier" TEXT,
    "linear_issue_url" TEXT,
    "delegated" BOOLEAN NOT NULL DEFAULT false,
    "reported_at" TIMESTAMP(3),
    "reported_by" TEXT,
    "dismiss_reason" TEXT,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "prediction_release" TEXT,
    "prediction_release_at" TIMESTAMP(3),
    "prediction_state" TEXT,
    "prediction_detail" JSONB,
    "prediction_checked_at" TIMESTAMP(3),
    "not_seen_since" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "self_finding_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "self_finding_self_retro_id_idx" ON "self_finding"("self_retro_id");
CREATE INDEX "self_finding_fingerprint_status_idx" ON "self_finding"("fingerprint", "status");
CREATE INDEX "self_finding_status_idx" ON "self_finding"("status");
ALTER TABLE "self_finding" ADD CONSTRAINT "self_finding_self_retro_id_fkey" FOREIGN KEY ("self_retro_id") REFERENCES "self_retro"("id") ON DELETE CASCADE ON UPDATE CASCADE;
