-- docs/specs/waiting-slot.md. Set while a run that waits for an answer has given back its slots.
ALTER TABLE "Run" ADD COLUMN "slots_returned_at" TIMESTAMP(3);
