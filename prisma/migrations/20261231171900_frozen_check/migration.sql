-- docs/specs/qa-sweep.md. The check that Factoree saw fail before the run, frozen with its assertion.
-- AlterTable
ALTER TABLE "ValidationAssertion" ADD COLUMN     "frozen_check" JSONB;
