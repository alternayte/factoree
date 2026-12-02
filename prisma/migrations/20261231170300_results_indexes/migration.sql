-- docs/specs/results-page.md, DI-21.356. The Results page reads the runs that ended, the pull
-- requests opened and the pull request events received in a period, per tenant. Expand only.
CREATE INDEX "Run_tenantId_completedAt_idx" ON "Run"("tenantId", "completedAt");

CREATE INDEX "pull_request_tenant_id_created_at_idx" ON "pull_request"("tenant_id", "created_at");

CREATE INDEX "pull_request_event_tenant_id_received_at_idx" ON "pull_request_event"("tenant_id", "received_at");
