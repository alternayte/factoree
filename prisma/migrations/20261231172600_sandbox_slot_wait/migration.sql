-- DI-21.730. A run that asked a sandbox provider for its slots and did not get them.
CREATE TABLE "sandbox_slot_wait" (
    "tenant_id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "asked_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sandbox_slot_wait_pkey" PRIMARY KEY ("runId","adapter")
);

CREATE INDEX "sandbox_slot_wait_adapter_asked_at_idx" ON "sandbox_slot_wait"("adapter", "asked_at");

ALTER TABLE "sandbox_slot_wait" ADD CONSTRAINT "sandbox_slot_wait_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;
