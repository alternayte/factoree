import { z } from "zod";

// A value made of one repeated character, or a value that still says "change-me", is the
// placeholder of `.env.example`. A copied example file must not boot with a public key.
const isPlaceholder = (value: string): boolean =>
  new Set(value.toLowerCase()).size === 1 || /change-me/i.test(value);

const masterKeyFields = {
  // AES-256-GCM key of every stored credential, and the root of the session secret.
  FACTOREE_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "must be 32 bytes of hexadecimal")
    .refine((value) => !isPlaceholder(value), "is the placeholder of .env.example. Generate a random key"),
  // docs/specs/operations-and-key-rotation.md. The old key during a rotation. While it is set,
  // every read tries FACTOREE_MASTER_KEY first and this key second. Empty means unset.
  FACTOREE_MASTER_KEY_PREVIOUS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 32 bytes of hexadecimal").optional(),
  ),
};

const previousDiffers = (env: { FACTOREE_MASTER_KEY: string; FACTOREE_MASTER_KEY_PREVIOUS?: string | undefined }): boolean =>
  env.FACTOREE_MASTER_KEY_PREVIOUS === undefined || env.FACTOREE_MASTER_KEY_PREVIOUS.toLowerCase() !== env.FACTOREE_MASTER_KEY.toLowerCase();

export const DEFAULT_LINEAR_AUTHORIZE_URL = "https://linear.app/oauth/authorize";
export const DEFAULT_LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
export const DEFAULT_LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";

const endpoint = (fallback: string) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().default(fallback),
  );

const PREVIOUS_EQUALS = {
  message: "FACTOREE_MASTER_KEY_PREVIOUS equals FACTOREE_MASTER_KEY. Set it to the old key, or leave it empty",
  path: ["FACTOREE_MASTER_KEY_PREVIOUS"],
};

/**
 * docs/specs/release-0-1-0.md. The environment holds infrastructure only, every name with the
 * `FACTOREE_` prefix. The GitHub App, the Linear app, the sandbox provider, the git author and
 * every Product setting live in the database, and no setting there has a fallback here.
 */
const fields = z.object({
  FACTOREE_DATABASE_URL: z.string().min(1),
  ...masterKeyFields,
  FACTOREE_TEMPORAL_ADDRESS: z.string().min(1).default("localhost:7233"),
  FACTOREE_TEMPORAL_NAMESPACE: z.string().min(1).default("default"),
  FACTOREE_TEMPORAL_TASK_QUEUE: z.string().min(1).default("factoree"),
  FACTOREE_TEMPORAL_API_KEY: z.string().min(1).optional(),
  // The URL a browser, GitHub and Linear reach the API at. Webhook and callback URLs derive from it.
  FACTOREE_PUBLIC_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, "")),
  // docs/specs/sandbox-url.md. The base URL at which a sandbox reaches the context and retro
  // gateways, for an install whose public URL is private. Empty means the public URL.
  FACTOREE_SANDBOX_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .url()
      .transform((value) => value.replace(/\/+$/, ""))
      .optional(),
  ),
  FACTOREE_PORT: z.coerce.number().int().positive().default(3000),
  // docs/specs/worker-health-and-metrics.md. The worker serves /healthz, /readyz and /metrics here.
  FACTOREE_WORKER_PORT: z.coerce.number().int().positive().default(3001),
  // docs/specs/run-visibility.md. The Temporal UI inside the stack, for example
  // http://temporal-ui:8080. Unset means /temporal answers 404.
  FACTOREE_TEMPORAL_UI_URL: z.string().url().optional(),
  FACTOREE_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  // Test only. The local sandbox runs the agent as the worker user, and that user can read the
  // worker environment, which holds the master key. Only a developer machine may accept that,
  // and it must say so. Without this value the install settings refuse the local provider.
  FACTOREE_UNSAFE_LOCAL_SANDBOX: z.literal("1").optional(),
  FACTOREE_SANDBOX_LOCAL_ROOT: z.string().min(1).default("/tmp/factoree-sandboxes"),
  // Test only. "filesystem" keeps visual evidence on the worker disk instead of Linear.
  // docs/specs/s3-object-store.md. When set, it wins over the Evidence store choice and locks it.
  FACTOREE_EVIDENCE_STORAGE: z.enum(["filesystem", "linear", "s3"]).optional(),
  FACTOREE_EVIDENCE_LOCAL_ROOT: z.string().min(1).default("/tmp/factoree-evidence"),
  // docs/specs/retro-agent.md. The S3-compatible bucket of kept transcripts. Each one set wins
  // over the install setting of the same name, and the Settings page shows that field locked.
  // docs/specs/s3-object-store.md. The object store. Each wins over its install setting and over its 0.23 alias below.
  FACTOREE_S3_ENDPOINT: z.string().url().optional(),
  FACTOREE_S3_BUCKET: z.string().min(1).optional(),
  FACTOREE_S3_REGION: z.string().min(1).optional(),
  FACTOREE_S3_ACCESS_KEY: z.string().min(1).optional(),
  FACTOREE_S3_SECRET_KEY: z.string().min(1).optional(),
  FACTOREE_TRANSCRIPT_S3_ENDPOINT: z.string().url().optional(),
  FACTOREE_TRANSCRIPT_S3_BUCKET: z.string().min(1).optional(),
  FACTOREE_TRANSCRIPT_S3_REGION: z.string().min(1).optional(),
  FACTOREE_TRANSCRIPT_S3_ACCESS_KEY: z.string().min(1).optional(),
  FACTOREE_TRANSCRIPT_S3_SECRET_KEY: z.string().min(1).optional(),
  // docs/specs/retro-web-research.md. The Exa key of the retro gateway. It wins over the install setting.
  FACTOREE_WEB_SEARCH_EXA_API_KEY: z.string().min(1).optional(),
  // docs/specs/self-retro.md, DI-21.431. The runner credential of the self retro and its environment
  // name (default ANTHROPIC_API_KEY). The value wins over the install setting and locks it.
  FACTOREE_SELF_RETRO_CREDENTIAL: z.string().min(1).optional(),
  FACTOREE_SELF_RETRO_CREDENTIAL_NAME: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/).optional(),
  // The Linear OAuth and GraphQL endpoints. The setup and sign-in flows use these so an install
  // can point them at a fake Linear provider.
  FACTOREE_LINEAR_AUTHORIZE_URL: endpoint(DEFAULT_LINEAR_AUTHORIZE_URL),
  FACTOREE_LINEAR_TOKEN_URL: endpoint(DEFAULT_LINEAR_TOKEN_URL),
  FACTOREE_LINEAR_GRAPHQL_URL: endpoint(DEFAULT_LINEAR_GRAPHQL_URL),
});

const schema = fields.refine(previousDiffers, PREVIOUS_EQUALS);

/** docs/specs/docs-site.md. The variables, for the reference page. `ENV_DOCS` describes each one. */
export const ENV_FIELDS = fields.shape;

export type Env = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => schema.parse(source);

const endpointOf = (source: NodeJS.ProcessEnv, name: string, fallback: string): string => {
  const value = source[name];
  return value === undefined || value === "" ? fallback : value;
};

export const linearAuthorizeUrl = (source: NodeJS.ProcessEnv = process.env): string =>
  endpointOf(source, "FACTOREE_LINEAR_AUTHORIZE_URL", DEFAULT_LINEAR_AUTHORIZE_URL);

export const linearTokenUrl = (source: NodeJS.ProcessEnv = process.env): string =>
  endpointOf(source, "FACTOREE_LINEAR_TOKEN_URL", DEFAULT_LINEAR_TOKEN_URL);

export const linearGraphqlUrl = (source: NodeJS.ProcessEnv = process.env): string =>
  endpointOf(source, "FACTOREE_LINEAR_GRAPHQL_URL", DEFAULT_LINEAR_GRAPHQL_URL);

/** The master keys of the process: the current key, then the previous key while it is set. */
/** docs/specs/sandbox-url.md. The base URL of the gateways for a sandbox: the sandbox URL, else the public URL. */
export const sandboxUrlOf = (env: Pick<Env, "FACTOREE_PUBLIC_URL" | "FACTOREE_SANDBOX_URL">): string =>
  env.FACTOREE_SANDBOX_URL ?? env.FACTOREE_PUBLIC_URL;

export const masterKeysOf = (env: Pick<Env, "FACTOREE_MASTER_KEY" | "FACTOREE_MASTER_KEY_PREVIOUS">): readonly string[] =>
  env.FACTOREE_MASTER_KEY_PREVIOUS === undefined ? [env.FACTOREE_MASTER_KEY] : [env.FACTOREE_MASTER_KEY, env.FACTOREE_MASTER_KEY_PREVIOUS];

/**
 * docs/specs/operations-and-key-rotation.md. The environment of `factoree rotate-key`: the
 * database, the new key and the old key. Both keys are required.
 */
const rotationSchema = z
  .object({ FACTOREE_DATABASE_URL: z.string().min(1), ...masterKeyFields })
  .refine((env) => env.FACTOREE_MASTER_KEY_PREVIOUS !== undefined, {
    message: "set FACTOREE_MASTER_KEY_PREVIOUS to the old key and FACTOREE_MASTER_KEY to the new key",
    path: ["FACTOREE_MASTER_KEY_PREVIOUS"],
  })
  .refine(previousDiffers, PREVIOUS_EQUALS);

export type RotationEnv = { FACTOREE_DATABASE_URL: string; FACTOREE_MASTER_KEY: string; FACTOREE_MASTER_KEY_PREVIOUS: string };

export const loadRotationEnv = (source: NodeJS.ProcessEnv = process.env): RotationEnv => {
  const env = rotationSchema.parse(source);
  return { FACTOREE_DATABASE_URL: env.FACTOREE_DATABASE_URL, FACTOREE_MASTER_KEY: env.FACTOREE_MASTER_KEY, FACTOREE_MASTER_KEY_PREVIOUS: env.FACTOREE_MASTER_KEY_PREVIOUS! };
};
