-- docs/specs/refiner-context-search.md. The context gateway sessions of the refiner, and their
-- suggestions, search hits and reads. Expand only: an older run has none.

-- CreateTable
CREATE TABLE "context_gateway_session" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "token_sha256" TEXT NOT NULL,
    "primary_repository" JSONB NOT NULL,
    "searches" INTEGER NOT NULL DEFAULT 0,
    "reads" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ended_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "context_gateway_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "context_gateway_call" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "query" TEXT,
    "source_id" TEXT,
    "ref" TEXT,
    "reference" JSONB,
    "title" TEXT,
    "authority" TEXT,
    "source_version" TEXT,
    "content_sha256" TEXT,
    "bytes" INTEGER,
    "message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "context_gateway_call_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "context_gateway_session_token_sha256_key" ON "context_gateway_session"("token_sha256");

-- CreateIndex
CREATE INDEX "context_gateway_session_run_id_idx" ON "context_gateway_session"("run_id");

-- CreateIndex
CREATE INDEX "context_gateway_call_session_id_idx" ON "context_gateway_call"("session_id");

-- CreateIndex
CREATE INDEX "context_gateway_call_run_id_kind_idx" ON "context_gateway_call"("run_id", "kind");

-- AddForeignKey
ALTER TABLE "context_gateway_session" ADD CONSTRAINT "context_gateway_session_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "context_gateway_call" ADD CONSTRAINT "context_gateway_call_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "context_gateway_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
