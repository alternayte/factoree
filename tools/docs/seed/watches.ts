// Error watch and the QA sweeps of the demo products: production errors with their cause, their fix and
// the measured result, and defects that an agent found in the running shop.
import type { ToolError } from "~/domain/error-watch/error-tool.js";
import type { MappedArea } from "~/domain/qa-sweep/session-results.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import { PrismaQaSweepStore, type NewFinding } from "~/persistence/prisma/qa-sweep.prisma.js";
import { INVESTIGATOR_PROMPT_VERSION } from "~/prompts/error-investigation.js";
import type { BrowserStep } from "~/domain/validation/validation-plan.js";
import { EXPLORER_PROMPT_VERSION, MAPPER_PROMPT_VERSION } from "~/prompts/qa-sweep.js";
import { DAY, HOUR, MINUTE, SECOND, ago, at } from "../clock.js";
import { sha, uuid } from "../ids.js";
import { cartOnPhone, replayOnShop } from "../picture.js";
import type { Products } from "./products.js";
import { issueUrl } from "./runs.js";
import type { World } from "./world.js";

const DEPLOYED = sha("shop-api-deployed");
const WEB_DEPLOYED = sha("shop-web-deployed");

/** Gives each row of a table a fixed id, because the page shows its first letters. */
const fixIds = async (rows: ReadonlyArray<{ id: string }>, name: (index: number) => string, update: (from: string, to: string) => Promise<unknown>): Promise<string[]> => {
  const ids: string[] = [];
  for (const [index, row] of rows.entries()) {
    const id = uuid(name(index));
    await update(row.id, id);
    ids.push(id);
  }
  return ids;
};

export const seedErrorWatch = async ({ prisma, tenantId }: World, { shop }: Products): Promise<Record<string, string>> => {
  const store = new PrismaErrorWatchStore(prisma);
  const settings = { minEvents: 10, dailyIssueCap: 5, dailyCostCapUsd: 10 };
  await store.updateSettings(tenantId, shop.id, settings);
  const [source] = await store.sources(tenantId, shop.id);
  if (source === undefined) throw new Error("the demo shop has no error source");
  const error = (id: string, errorClass: string, message: string, service: string, users: number, events: number, firstDaysAgo: number, lastMinutesAgo: number): ToolError => ({
    ...{ id, errorClass, message, service, users, events, url: `https://acme.sentry.io/issues/${id}` },
    ...{ firstSeenAt: ago(firstDaysAgo * DAY), lastSeenAt: ago(lastMinutesAgo * MINUTE) },
  });
  const read = (time: Date, errors: ToolError[]) => at(time, () => store.applyRead({ source, minEvents: settings.minEvents, now: time, reads: [{ range: { from: new Date(Math.floor(time.getTime() / HOUR) * HOUR), to: time }, errors }] }));
  const idOf = async (toolErrorId: string): Promise<string> => (await prisma.productionError.findFirstOrThrow({ where: { productId: shop.id, toolErrorId } })).id;
  const investigate = async (toolErrorId: string, repository: string, time: Date): Promise<string> => {
    await store.setMatch(await idOf(toolErrorId), { repository, match: "rule" }, time);
    const claimed = await at(time, () => store.claimNext(shop.id, settings, time));
    if (claimed.kind !== "started") throw new Error(`the demo investigation of ${toolErrorId} did not start: ${claimed.kind}`);
    return claimed.investigation.id;
  };
  const agent = { promptVersion: INVESTIGATOR_PROMPT_VERSION, runner: "claude", model: "claude-opus-5-6", effort: "high" };

  // The error that Factoree fixed: found 4 days ago, merged and deployed 3 days ago, and gone since.
  const found = ago(4 * DAY + 2 * HOUR);
  await read(found, [error("6104771", "Acme.Shop.Cart.CartTotalException", "Cannot read 'amount' of null in cart 88121", "shop-api", 48, 1_098, 4.4, 5_890)]);
  const cart = await investigate("6104771", "acme/shop-api", found);
  await at(found, async () => {
    await store.saveDetails(
      await idOf("6104771"),
      {
        ...{ occurredAt: found.toISOString(), release: "shop-api@2026.12.11" },
        stackTrace: "CartTotalException: Cannot read 'amount' of null\n    at cartTotal (src/cart/total.ts:41:18)\n    at readCart (src/cart/read-cart.ts:27:21)\n    at GET /api/cart (src/cart/routes.ts:63:10)",
        facts: "release: shop-api@2026.12.11\nregion: eu-central\nroute: GET /api/cart\nstatus: 500",
        trace: "GET /api/cart 182 ms\n  carts.findById 11 ms\n  cartTotal 0.3 ms  error",
        logs: "11:58:02 WARN cart 88121 has no price since 2026-12-10T03:00:04Z\n11:58:02 ERROR CartTotalException: Cannot read 'amount' of null",
      },
      DEPLOYED,
      found,
    );
    await store.update(cart, {
      ...agent,
      baseSha: DEPLOYED,
      headSha: sha("shop-api-main"),
      cause: "cartTotal reads cart.price.amount, and price is null for a cart that expired. The nightly job in expire-carts.ts sets the price to null and leaves the cart open, so a visitor who comes back after 30 days gets an error 500 on every page that shows the cart.",
      citations: [
        { file: "src/cart/total.ts", line: 41, text: "return cart.price.amount + cart.delivery.amount;" },
        { file: "src/cart/expire-carts.ts", line: 17, text: "await carts.update(id, { price: null });" },
      ],
      reproduced: true,
      reproduction: {
        entry: { kind: "command", run: "npx vitest run tests/cart/expired-total.test.ts", expect: { exitCode: 0 } },
        testFile: { path: "tests/cart/expired-total.test.ts", content: "it('gives a total of 0 for a cart that expired', () => {\n  expect(cartTotal({ price: null, delivery: { amount: 0 } })).toBe(0);\n});\n" },
        runs: [
          { sha: DEPLOYED, result: "failed", holdsClass: true, reason: "exit code 1, expected 0. CartTotalException: Cannot read 'amount' of null" },
          { sha: sha("shop-api-main"), result: "failed", holdsClass: true, reason: "exit code 1, expected 0. CartTotalException: Cannot read 'amount' of null" },
        ],
      },
    });
    await store.addCost(cart, 1.84);
    await store.recordIssue(cart, { id: uuid("issue-SHOP-213"), identifier: "SHOP-213", url: issueUrl("SHOP-213"), createdBy: null, delegated: true }, found);
    await store.finish(cart, { status: "finished", outcome: "cause", reason: null }, new Date(found.getTime() + 14 * MINUTE));
  });
  // The error went on until the deploy, and the measurement comes one day after it.
  const last = ago(2 * DAY + 15 * HOUR);
  await read(last, [error("6104771", "Acme.Shop.Cart.CartTotalException", "Cannot read 'amount' of null in cart 88121", "shop-api", 48, 214, 4.4, 3_781)]);
  const deployed = ago(2 * DAY + 14 * HOUR + 32 * MINUTE);
  const measured = new Date(deployed.getTime() + DAY + 20 * MINUTE);
  await store.addMeasurement(cart, { pullRequestIds: ["acme/shop-api#437"], deployedAt: deployed.toISOString(), before: 214, after: 0, result: "stopped", at: measured.toISOString() });

  const second = ago(DAY + 3 * HOUR);
  await read(second, [
    error("6119034", "TypeError", "Cannot read properties of undefined (reading 't')", "shop-web", 9, 77, 1.4, 190),
    error("6120552", "System.Net.Http.HttpRequestException", "The upstream answered 502 for POST /charges", "checkout-gateway", 6, 41, 1.3, 260),
  ]);
  const minified = await investigate("6119034", "acme/shop-web", second);
  await at(second, async () => {
    await store.saveDetails(
      await idOf("6119034"),
      {
        ...{ occurredAt: ago(DAY + 3 * HOUR + 6 * MINUTE).toISOString(), release: "shop-web@2026.12.14" },
        stackTrace: "TypeError: Cannot read properties of undefined (reading 't')\n    at e (https://shop.acme.example/assets/main-4f1c.js:1:88213)\n    at Object.r [as onChange] (https://shop.acme.example/assets/main-4f1c.js:1:90377)",
        facts: "release: shop-web@2026.12.14\nbrowser: Safari 26.1\npage: /product/oak-side-table",
        trace: null,
        logs: null,
      },
      WEB_DEPLOYED,
      second,
    );
    await store.update(minified, { ...agent, baseSha: WEB_DEPLOYED });
    await store.addCost(minified, 0.92);
    await store.finish(minified, { status: "finished", outcome: "inconclusive", reason: "Every frame of the stack trace is in a minified file, and the tool holds no source map for the release shop-web@2026.12.14. No line of the repository matches the message." }, new Date(second.getTime() + 9 * MINUTE));
  });
  await store.setMatch(await idOf("6120552"), null, second);

  const today = ago(24 * MINUTE);
  await read(today, [
    error("6127718", "RangeError", "Invalid time value", "shop-web", 11, 64, 0.4, 24),
    error("6127902", "DeliveryRateMissing", "No delivery rate for zone 'IE'", "shop-api", 31, 118, 0.3, 26),
    error("6128011", "ReferenceError", "discount is not defined", "shop-web", 1, 3, 0.2, 90),
  ]);
  await investigate("6127718", "acme/shop-web", ago(6 * MINUTE));
  await store.setMatch(await idOf("6127902"), { repository: "acme/shop-api", match: "rule" }, today);
  // The newest check, a few minutes ago, found nothing new.
  const [current] = await store.sources(tenantId, shop.id);
  const checked = ago(9 * MINUTE);
  await at(checked, () => store.applyRead({ source: current!, minEvents: settings.minEvents, now: checked, reads: [] }));
  await store.setWaitReason(shop.id, "One investigation of the product runs. The next one starts when it ends.");

  const errors = await prisma.productionError.findMany({ where: { productId: shop.id }, select: { id: true, toolErrorId: true } });
  await fixIds(errors, (index) => `error-${errors[index]!.toolErrorId}`, (from, to) => prisma.productionError.update({ where: { id: from }, data: { id: to } }));
  return { error: uuid("error-6104771"), errorChoose: uuid("error-6120552"), errorInconclusive: uuid("error-6119034") };
};

const REPLAY = (reason: string, signature: string) => ({ result: "failed" as const, reason, signatures: [signature] });

const AREAS: Record<string, MappedArea[]> = {
  "acme/shop-web": [
    { name: "Cart", purpose: "A visitor adds, changes and removes products. The total stays right after a reload.", routes: ["/cart"], sourcePaths: ["src/cart"] },
    { name: "Address book", purpose: "A customer adds, edits and removes an address.", routes: ["/account/addresses"], sourcePaths: ["src/account/addresses"] },
    { name: "Product search", purpose: "A visitor finds a product by its name and narrows the list with filters.", routes: ["/search"], sourcePaths: ["src/search"] },
    { name: "Order history", purpose: "A customer finds an old order and its invoice.", routes: ["/account/orders"], sourcePaths: ["src/account/orders"] },
  ],
};

export const seedQa = async ({ prisma, tenantId }: World, { shop }: Products): Promise<Record<string, string>> => {
  const store = new PrismaQaSweepStore(prisma);
  await store.saveSettings(tenantId, shop.id, { schedule: "daily", weekday: 1, hour: 2, timeZone: "Europe/Berlin", costCapUsd: 10, dailyIssueCap: 5, excludedRepositories: [] });
  const owned = { tenantId, productId: shop.id };
  // Each sweep reads a newer commit, so it explores every area again.
  const repositoriesAt = (day: string) => [
    { repositoryFullName: "acme/shop-web", sha: sha(`shop-web-${day}`), reason: null },
    { repositoryFullName: "acme/shop-api", sha: sha(`shop-api-${day}`), reason: "The repository has no preview, so there is no running app to use." },
  ];
  const cart = await cartOnPhone();
  const findingsOf = (area: string): NewFinding[] => {
    const base = { source: null, image: null, known: null, replays: [] };
    if (area === "Address book") {
      const reason = "PUT /api/addresses/7 answered 500.";
      return [
        {
          ...base,
          ...{ kind: "fault", title: "Saving an empty address name answers 500", image: null },
          description: "Open the address book as a customer, edit an address, clear the name and save. The server answers 500, and the form shows no message, so the customer does not know that nothing was saved.",
          entry: {
            kind: "browser",
            steps: [
              { action: "goto", path: "/account/addresses/7" },
              { action: "fill", selector: "role=textbox[name=\"Name\"]", value: "" },
              { action: "click", selector: "role=button[name=\"Save address\"]" },
              { action: "expectVisible", selector: "role=alert" },
            ],
          },
          replays: [REPLAY(reason, "put-address"), REPLAY(reason, "put-address"), REPLAY(reason, "put-address")],
        },
      ];
    }
    if (area === "Cart") {
      const reason = 'The browser scenario for "AC-Q1" failed: Expected [data-total] to contain text "Total 73.50", but after 30 s it held "Total 97.50".';
      return [
        { ...base, kind: "look", title: "The cookie bar covers the checkout button on a phone", description: "At the width of a phone, the cookie bar lies over \"Go to checkout\" until the visitor accepts the cookies.", entry: null, image: cart, known: { result: "shown", signature: "cookie-bar" } },
        {
          ...base,
          ...{ kind: "expectation", title: "The total keeps the price of a product that left the cart", image: null },
          description: "Remove one of two cushions from the cart. The list shows one cushion, and the total still holds the price of two until the page loads again.",
          source: { kind: "doc", name: "docs/cart.md", quote: "The total always shows the sum of the products in the list." },
          entry: { kind: "browser", steps: [{ action: "goto", path: "/cart" }, { action: "click", selector: "role=button[name=\"Remove one\"]" }, { action: "expectText", selector: "[data-total]", text: "Total 73.50" }] },
          replays: [REPLAY(reason, "cart-total"), REPLAY(reason, "cart-total"), REPLAY(reason, "cart-total")],
        },
      ];
    }
    return [];
  };
  /** The files of the first run, as a replay stores them. */
  const film = async (area: string, title: string, id: string): Promise<void> => {
    const { entry, replays } = findingsOf(area).find((finding) => finding.title.startsWith(title))!;
    await store.saveReplays(id, replays, await replayOnShop(entry!["steps"] as BrowserStep[]));
  };

  const sweep = async (start: Date, trigger: "schedule" | "manual", day: string): Promise<Map<string, string>> => {
    const found = new Map<string, string>();
    const row = await at(start, () => store.claimSweep({ ...owned, trigger, costCapUsd: 10, held: null, now: start }));
    if (row === null) throw new Error("the demo sweep did not start");
    await store.setRepositories(row.id, repositoriesAt(day));
    let time = start.getTime();
    for (;;) {
      const now = new Date((time += 30 * SECOND));
      const work = await store.claimWork(row.id, 400, now);
      if (work.kind === "wait" || work.kind === "none") break;
      const { session, area } = await store.session(work.sessionId);
      const end = new Date((time += (work.kind === "map" ? 4 : 11) * MINUTE));
      await store.sessionStarts(session.id, { runner: "claude", model: "claude-opus-5-6", effort: null, promptVersion: work.kind === "map" ? MAPPER_PROMPT_VERSION : EXPLORER_PROMPT_VERSION });
      if (work.kind === "map") await store.saveAreas(session, AREAS[session.repositoryFullName] ?? [], () => false);
      else {
        const findings = day === "tuesday" && area !== null ? findingsOf(area.name) : [];
        const ids = await at(end, () => store.saveExploration(session, findings, end));
        for (const [index, finding] of findings.entries()) found.set(finding.title, ids[index]!);
      }
      await store.addCost(session.id, work.kind === "map" ? 0.38 : 1.12 + (time % 7) / 10);
      await store.endSession(session.id, { status: "finished", reason: null, started: true }, end);
    }
    await store.endSweep(row.id, "finished", null, new Date(time + 2 * MINUTE));
    return found;
  };

  await sweep(ago(2 * DAY + 9 * HOUR + 24 * MINUTE), "schedule", "monday");
  const found = await sweep(ago(DAY + 9 * HOUR + 24 * MINUTE), "schedule", "tuesday");
  const settled = ago(DAY + 7 * HOUR);
  const idOf = (start: string): string => [...found].find(([title]) => title.startsWith(start))![1];
  await film("Address book", "Saving", idOf("Saving"));
  await film("Cart", "The total", idOf("The total"));
  await store.settle(idOf("Saving"), { result: "proven", signature: "server_error PUT /api/addresses 500" }, settled);
  await store.settle(idOf("The total"), { result: "proven", signature: "cart-total" }, settled);
  await store.saveVerdict(idOf("Saving"), {
    verdict: "real",
    reason: "The route calls name.trim() on the value of the form. The form sends null for an empty field, and nothing catches the error. No document and no test names an empty name.",
    citations: [
      { file: "src/account/addresses/update.ts", line: 42, text: "const name = body.name.trim();" },
      { file: "src/account/addresses/form.tsx", line: 88, text: "name: values.name || null," },
    ],
  });
  await store.saveVerdict(idOf("The total"), {
    verdict: "real",
    reason: "The total reads the cart of the first request. The handler of \"Remove one\" changes the list and does not change the total.",
    citations: [{ file: "src/cart/cart-total.tsx", line: 19, text: "const total = initialCart.total;" }],
  });
  await store.takeIssueSlot(idOf("Saving"), 3, settled);
  await store.recordIssue(idOf("Saving"), { id: uuid("issue-SHOP-227"), identifier: "SHOP-227", url: issueUrl("SHOP-227"), createdBy: null, delegated: true }, settled);

  // The sweep of this morning, that a person started, and that still runs.
  const start = ago(17 * MINUTE);
  const live = await at(start, () => store.claimSweep({ ...owned, trigger: "manual", costCapUsd: 10, held: null, now: start }));
  if (live === null) throw new Error("the live demo sweep did not start");
  await store.setRepositories(live.id, repositoriesAt("today"));
  for (const [name, minutes] of [["Product search", 16], ["Order history", 5]] as const) {
    const area = await prisma.qaArea.findFirstOrThrow({ where: { productId: shop.id, name } });
    const session = await prisma.qaSession.create({
      data: { ...owned, sweepId: live.id, role: "explorer", repositoryFullName: area.repositoryFullName, sha: sha("shop-web-today"), areaId: area.id, status: "running", budgetUsd: 2, startedAt: ago(minutes * MINUTE), runner: "claude", model: "claude-opus-5-6" },
    });
    await prisma.sessionPulse.create({ data: { tenantId, qaSessionId: session.id, role: "explorer", toolKind: "browser", lastOutputAt: ago(3 * SECOND), createdAt: ago(3 * SECOND) } });
  }
  const rows = await prisma.qaFinding.findMany({ where: { productId: shop.id }, select: { id: true, title: true } });
  await fixIds(rows, (index) => `qa-${rows[index]!.title}`, (from, to) => prisma.qaFinding.update({ where: { id: from }, data: { id: to } }));
  const idOfTitle = (start_: string): string => uuid(`qa-${rows.find((row) => row.title.startsWith(start_))!.title}`);
  return { qaFault: idOfTitle("Saving"), qaExpectation: idOfTitle("The total"), qaLook: idOfTitle("The cookie") };
};
