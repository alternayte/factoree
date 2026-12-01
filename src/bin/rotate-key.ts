import { ZodError } from "zod";
import { loadRotationEnv } from "~/config/env.js";
import { createPrismaClient } from "~/persistence/prisma/client.js";
import { formatRotationReport, rotateMasterKey } from "~/persistence/prisma/key-rotation.prisma.js";

/**
 * docs/specs/operations-and-key-rotation.md. `factoree rotate-key` re-encrypts every stored
 * credential from FACTOREE_MASTER_KEY_PREVIOUS to FACTOREE_MASTER_KEY in one transaction. It
 * exits 0 with one count per table and column, 78 when a key is missing, and 1 when a row does
 * not open, with nothing changed.
 */
let env;
try {
  env = loadRotationEnv();
} catch (error) {
  const detail = error instanceof ZodError ? error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") : String(error);
  process.stderr.write(`factoree rotate-key: ${detail}\n`);
  process.exit(78);
}
const prisma = createPrismaClient(env.FACTOREE_DATABASE_URL);
try {
  const report = await rotateMasterKey(prisma, { current: env.FACTOREE_MASTER_KEY, previous: env.FACTOREE_MASTER_KEY_PREVIOUS });
  process.stdout.write(`${formatRotationReport(report)}\n`);
} catch (error) {
  process.stderr.write(`factoree rotate-key: no row changed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
