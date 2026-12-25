// The throwaway install behind the screenshots: PostgreSQL in its own container with its data in
// memory, a Temporal dev server in memory, a stub of the GitHub API and two API processes. One shows
// the demo company, the other an install that was never set up. It never reads the repository's .env
// or its docker compose, because the main development database lives there.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";
import { startGitHubStub } from "./github-stub.js";
import { RELEASE } from "./ids.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CONTAINER = "factoree-docs-shots";
/** The address that the pictures show. The browser opens the API on localhost. */
export const PUBLIC_URL = "https://factoree.example.com";

export interface Install {
  url: string;
  databaseUrl: string;
}

export interface Stack {
  masterKey: string;
  temporalAddress: string;
  githubApiUrl: string;
  /** The install of the demo company. */
  demo: Install;
  /** An install with an empty database, for the setup wizard. */
  fresh: Install;
  startApi: (install: Install) => Promise<void>;
  stop: () => Promise<void>;
}

/** Runs a command to its end. A failure throws with the output. */
export const run = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`${command} ${args.join(" ")} exited ${code}\n${output.slice(-4_000)}`))));
  });

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address !== null && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });

const until = async (what: string, ready: () => Promise<boolean>, child?: { process: ChildProcess; output: () => string }): Promise<void> => {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (child !== undefined && child.process.exitCode !== null) throw new Error(`${what} ended\n${child.output().slice(-4_000)}`);
    if (await ready().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${what} did not start in time\n${child?.output().slice(-4_000) ?? ""}`);
};

export const startStack = async (): Promise<Stack> => {
  const children: ChildProcess[] = [];
  const closers: Array<() => Promise<unknown>> = [];
  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> =>
    (stopping ??= (async () => {
      await Promise.all(
        children
          .filter((child) => child.exitCode === null && child.signalCode === null)
          .map(
            (child) =>
              new Promise<void>((resolve) => {
                const kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
                child.on("close", () => {
                  clearTimeout(kill);
                  resolve();
                });
                child.kill("SIGTERM");
              }),
          ),
      );
      for (const close of closers.reverse()) await close().catch((error: unknown) => console.error(String(error)));
    })());

  const start = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env) => {
    const child = spawn(command, args, { cwd: ROOT, env });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output = (output + chunk.toString()).slice(-20_000)));
    child.stderr.on("data", (chunk: Buffer) => (output = (output + chunk.toString()).slice(-20_000)));
    children.push(child);
    return { process: child, output: () => output };
  };

  try {
    // A container of a run that the machine stopped.
    await run("docker", ["rm", "--force", CONTAINER]).catch(() => undefined);
    const databasePort = await freePort();
    closers.push(() => run("docker", ["rm", "--force", CONTAINER]));
    await run("docker", [
      ...["run", "--detach", "--rm", "--name", CONTAINER, "--publish", `127.0.0.1:${databasePort}:5432`],
      ...["--tmpfs", "/var/lib/postgresql/data", "--env", "POSTGRES_PASSWORD=docs", "postgres:16", "-c", "fsync=off"],
    ]);
    const databaseUrl = (name: string): string => `postgresql://postgres:docs@127.0.0.1:${databasePort}/${name}`;
    const psql = (sql: string) => run("docker", ["exec", CONTAINER, "psql", "--host=127.0.0.1", "--username=postgres", "--set=ON_ERROR_STOP=1", "--command", sql]);
    await until("PostgreSQL", async () => (await psql("SELECT 1")).length > 0);
    await psql("CREATE DATABASE demo");
    await run("npx", ["prisma", "migrate", "deploy"], { ...process.env, FACTOREE_DATABASE_URL: databaseUrl("demo") });
    await psql("CREATE DATABASE fresh TEMPLATE demo");

    const temporalPort = await freePort();
    const temporalAddress = `127.0.0.1:${temporalPort}`;
    const temporal = start("temporal", ["server", "start-dev", "--headless", "--ip", "127.0.0.1", "--port", String(temporalPort), "--log-level", "error"]);
    await until("Temporal", async () => (await run("temporal", ["operator", "cluster", "health", "--address", temporalAddress])).includes("SERVING"), temporal);

    const github = await startGitHubStub();
    closers.push(github.close);

    const masterKey = randomBytes(32).toString("hex");
    const install = async (name: string): Promise<Install> => ({ url: `http://localhost:${await freePort()}`, databaseUrl: databaseUrl(name) });
    return {
      masterKey,
      temporalAddress,
      githubApiUrl: github.url,
      demo: await install("demo"),
      fresh: await install("fresh"),
      startApi: async ({ url, databaseUrl: database }) => {
        const api = start(process.execPath, ["--no-warnings", "--import", "./tools/docs/clock.ts", "--import", "./tools/docs/sayso-stub.ts", "dist/bin/api.js"], {
          PATH: process.env["PATH"],
          TZ: "UTC",
          FACTOREE_DATABASE_URL: database,
          FACTOREE_MASTER_KEY: masterKey,
          FACTOREE_TEMPORAL_ADDRESS: temporalAddress,
          FACTOREE_PUBLIC_URL: PUBLIC_URL,
          FACTOREE_PORT: new URL(url).port,
          // What the image of a release holds (deploy/docker/Dockerfile).
          FACTOREE_VERSION: RELEASE.version,
          FACTOREE_COMMIT: RELEASE.commit,
          FACTOREE_BUILD_DATE: RELEASE.builtAt,
          FACTOREE_SANDBOX_IMAGE_DEFAULT: RELEASE.sandboxImage,
          FACTOREE_UPSTREAM_RELEASE: "true",
        });
        await until("The API", async () => (await fetch(`${url}/version`)).ok, api);
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
};
