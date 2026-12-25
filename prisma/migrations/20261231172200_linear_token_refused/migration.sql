-- Issue #273. When Linear first refused the stored token of a workspace.
ALTER TABLE "LinearInstallation" ADD COLUMN "tokenRefusedAt" TIMESTAMP(3);
