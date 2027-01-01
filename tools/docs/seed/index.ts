// Seeds both installs of the capture and gives the ids that the pages of the shots need.
import { generateKeyPairSync } from "node:crypto";
import type { Stack } from "../stack.js";
import { seedBenchmarks } from "./benchmarks.js";
import { seedDetailedRun } from "./detailed-run.js";
import { FAILED_RUN } from "./failed-run.js";
import { seedOperations } from "./operations.js";
import { seedPrProofs } from "./pr-proofs.js";
import { seedProducts } from "./products.js";
import { runIdOf, seedRuns } from "./runs.js";
import { REPAIRED_RUN } from "./repaired-run.js";
import { seedRetros } from "./retros.js";
import { seedSetups } from "./setups.js";
import { STORY } from "./story.js";
import { seedErrorWatch, seedQa } from "./watches.js";
import { OBJECT_STORE, WORKSPACE, seedWorld, signIn } from "./world.js";

export interface Demo {
  /** The value of the session cookie of Ada Park. */
  cookie: string;
  ids: Record<string, string>;
}

export const seedDemo = async (stack: Stack): Promise<Demo> => {
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
  const world = await seedWorld(stack.demo.databaseUrl, stack.masterKey, stack.githubApiUrl, privateKey);
  try {
    const products = await seedProducts(world);
    await seedRuns(world, products);
    await seedSetups(world, products);
    const ids = {
      workspace: WORKSPACE.id,
      anthology: products.anthology.id,
      shop: products.shop.id,
      payments: products.payments.id,
      story: await seedDetailedRun(world, products.anthology, STORY),
      repaired: await seedDetailedRun(world, products.shop, REPAIRED_RUN),
      failed: await seedDetailedRun(world, products.shop, FAILED_RUN),
      waiting: runIdOf("SHOP-236"),
      queued: runIdOf("PAY-58"),
      implementing: runIdOf("SHOP-231"),
      ...(await seedRetros(world, products)),
      ...(await seedErrorWatch(world, products)),
      ...(await seedQa(world, products)),
      ...(await seedBenchmarks(world, products)),
      ...(await seedPrProofs(world, products)),
      ...(await seedOperations(world, stack.temporalAddress, OBJECT_STORE)),
    };
    return { cookie: await signIn(world), ids };
  } finally {
    await world.prisma.$disconnect();
  }
};
