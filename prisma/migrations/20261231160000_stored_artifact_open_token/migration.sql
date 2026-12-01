-- docs/specs/operations-and-key-rotation.md. The open link token of a stored artifact. Nullable:
-- a row from before this release keeps the HMAC link until factoree rotate-key fills it.
ALTER TABLE "stored_artifact" ADD COLUMN "open_token" TEXT;
