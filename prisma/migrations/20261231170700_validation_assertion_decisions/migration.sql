-- docs/specs/pr-comments.md, DI-21.454. The keys of the human decisions of a PR follow-up run that an
-- assertion proves, as data of the frozen contract. Expand only: an older assertion keeps no key.
ALTER TABLE "ValidationAssertion" ADD COLUMN "decisions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
