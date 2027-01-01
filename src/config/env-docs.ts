import type { ENV_FIELDS } from "./env.js";

/** The commands of the image that read the environment. */
type EnvReader = "api" | "worker" | "migrate" | "upgrade-check" | "rotate-key";

export interface EnvDoc {
  purpose: string;
  /** The commands that need the value. `api`, `worker` and `upgrade-check` refuse to start when any set value is not valid. */
  readBy: readonly EnvReader[];
  /** The control that a set value locks, as the UI names it. */
  locks?: string;
  testOnly?: true;
  /** The spec slug of the feature. The page says "Preview" while the generated preview list holds it. */
  preview?: string;
}

const GATEWAYS = "the context gateway and the retro gateway";
const OBJECT_STORE = "**Install settings > Object store**";
const objectStore = (field: string): EnvDoc => ({
  purpose: `The ${field} of the object store. It wins over the install setting.`,
  readBy: ["api", "worker"],
  locks: OBJECT_STORE,
});
const objectStoreAlias = (field: string, name: string): EnvDoc => ({
  purpose: `The old name of \`${name}\`, from release 0.23. It sets the ${field} of the object store when the new name is not set.`,
  readBy: ["api", "worker"],
  locks: OBJECT_STORE,
});

/** docs/specs/docs-site.md. What each variable does. A new variable without an entry fails the type check. */
export const ENV_DOCS: Record<keyof typeof ENV_FIELDS, EnvDoc> = {
  FACTOREE_DATABASE_URL: {
    purpose: "The PostgreSQL connection URL.",
    readBy: ["api", "worker", "migrate", "upgrade-check", "rotate-key"],
  },
  FACTOREE_MASTER_KEY: {
    purpose:
      "The key that encrypts every stored credential: 32 bytes as 64 hexadecimal characters. Generate it with `openssl rand -hex 32` and keep a copy. Without it, Factoree cannot read the stored credentials. Factoree refuses the placeholder of the example file.",
    readBy: ["api", "worker", "upgrade-check", "rotate-key"],
  },
  FACTOREE_MASTER_KEY_PREVIOUS: {
    purpose:
      "The old master key while you rotate the key. Each read tries `FACTOREE_MASTER_KEY` first and this key second. `rotate-key` requires it. It must differ from `FACTOREE_MASTER_KEY`. An empty value means not set.",
    readBy: ["api", "worker", "rotate-key"],
  },
  FACTOREE_TEMPORAL_ADDRESS: { purpose: "The host and port of the Temporal service.", readBy: ["api", "worker", "upgrade-check"] },
  FACTOREE_TEMPORAL_NAMESPACE: { purpose: "The Temporal namespace of the install.", readBy: ["api", "worker", "upgrade-check"] },
  FACTOREE_TEMPORAL_TASK_QUEUE: {
    purpose: "The Temporal task queue. Give the API and the worker the same value.",
    readBy: ["api", "worker"],
  },
  FACTOREE_TEMPORAL_API_KEY: {
    purpose: "The API key of the Temporal service. Set it for Temporal Cloud. Leave it out for a Temporal service that needs no key.",
    readBy: ["api", "worker", "upgrade-check"],
  },
  FACTOREE_PUBLIC_URL: {
    purpose:
      "The URL at which a browser, GitHub and Linear reach the API, for example `https://factoree.example.com`. The webhook URLs and the callback URLs start with it. Factoree removes a slash at the end.",
    readBy: ["api", "worker", "upgrade-check"],
  },
  FACTOREE_SANDBOX_URL: {
    purpose: `The base URL at which a sandbox reaches ${GATEWAYS}. Set it when the public URL is private. An empty value means the public URL.`,
    readBy: ["api", "worker"],
    preview: "sandbox-url",
  },
  FACTOREE_PORT: { purpose: "The port on which the API listens.", readBy: ["api"] },
  FACTOREE_WORKER_PORT: {
    purpose: "The port on which the worker serves `/healthz`, `/readyz` and `/metrics`. These paths have no authentication. Do not expose the port.",
    readBy: ["worker"],
  },
  FACTOREE_TEMPORAL_UI_URL: {
    purpose:
      "The URL of the Temporal UI inside your network. The API shows it at `/temporal` to an install admin. When it is not set, `/temporal` answers 404.",
    readBy: ["api"],
  },
  FACTOREE_LOG_LEVEL: { purpose: "The lowest level that the log shows.", readBy: ["api", "worker"] },
  FACTOREE_UNSAFE_LOCAL_SANDBOX: {
    purpose:
      "Allows the `local` sandbox provider, which runs the agent as the worker user. That agent can read the master key. Set it to `1` on a developer machine only.",
    readBy: ["api", "worker"],
    testOnly: true,
  },
  FACTOREE_SANDBOX_LOCAL_ROOT: { purpose: "The directory of the sandboxes of the `local` provider.", readBy: ["worker"], testOnly: true },
  FACTOREE_EVIDENCE_STORAGE: {
    purpose:
      "Where Factoree puts new evidence. It wins over the install setting. When it is not set, the install setting decides.",
    readBy: ["api", "worker"],
    locks: "**Install settings > Evidence store**",
  },
  FACTOREE_EVIDENCE_LOCAL_ROOT: {
    purpose: "The directory of the evidence when the evidence store is `filesystem`.",
    readBy: ["worker"],
  },
  FACTOREE_S3_ENDPOINT: objectStore("endpoint URL"),
  FACTOREE_S3_BUCKET: objectStore("bucket name"),
  FACTOREE_S3_REGION: objectStore("region"),
  FACTOREE_S3_ACCESS_KEY: objectStore("access key"),
  FACTOREE_S3_SECRET_KEY: objectStore("secret key"),
  FACTOREE_TRANSCRIPT_S3_ENDPOINT: objectStoreAlias("endpoint URL", "FACTOREE_S3_ENDPOINT"),
  FACTOREE_TRANSCRIPT_S3_BUCKET: objectStoreAlias("bucket name", "FACTOREE_S3_BUCKET"),
  FACTOREE_TRANSCRIPT_S3_REGION: objectStoreAlias("region", "FACTOREE_S3_REGION"),
  FACTOREE_TRANSCRIPT_S3_ACCESS_KEY: objectStoreAlias("access key", "FACTOREE_S3_ACCESS_KEY"),
  FACTOREE_TRANSCRIPT_S3_SECRET_KEY: objectStoreAlias("secret key", "FACTOREE_S3_SECRET_KEY"),
  FACTOREE_WEB_SEARCH_EXA_API_KEY: {
    purpose: "The Exa API key for the web research of the retro agent. It wins over the install setting.",
    readBy: ["api", "worker"],
    locks: "**Install settings > Web search**",
  },
  FACTOREE_SELF_RETRO_CREDENTIAL: {
    purpose: "The model credential of the self retro. It wins over the install setting.",
    readBy: ["api", "worker"],
    locks: "**Install settings > Self retro**, the credential fields",
  },
  FACTOREE_SELF_RETRO_CREDENTIAL_NAME: {
    purpose:
      "The environment name under which the self retro session gets `FACTOREE_SELF_RETRO_CREDENTIAL`. When it is not set, the name is `ANTHROPIC_API_KEY`. It has no effect alone.",
    readBy: ["api", "worker"],
  },
  FACTOREE_LINEAR_AUTHORIZE_URL: {
    purpose: "The Linear OAuth authorize endpoint URL. It defaults to `https://linear.app/oauth/authorize`.",
    readBy: ["api", "worker"],
  },
  FACTOREE_LINEAR_TOKEN_URL: {
    purpose: "The Linear OAuth token endpoint URL. It defaults to `https://api.linear.app/oauth/token`.",
    readBy: ["api", "worker"],
  },
  FACTOREE_LINEAR_GRAPHQL_URL: {
    purpose: "The Linear GraphQL endpoint URL. It defaults to `https://api.linear.app/graphql`.",
    readBy: ["api", "worker"],
  },
};
