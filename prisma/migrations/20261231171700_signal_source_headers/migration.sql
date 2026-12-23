-- docs/specs/signal-source-headers.md, DI-21.597. The request headers of a signal source. A row
-- with no headers still uses secret_name as its bearer secret.
-- AlterTable
ALTER TABLE "signal_source" ADD COLUMN "headers" JSONB NOT NULL DEFAULT '[]';
