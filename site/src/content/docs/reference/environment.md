---
title: Environment variables
description: "Every environment variable of the Factoree image, with its default, the commands that read it and the setting that it locks."
generated: true
editUrl: false
sidebar:
  order: 4
---

The environment holds the infrastructure of an install. All other settings live in the database, and you change them in the UI. The API, the worker and the upgrade check read the same variables, so give each of them the same values. A variable with a value that is not valid stops the command at its start.

## Required

| Variable | Read by | Meaning |
|---|---|---|
| `FACTOREE_DATABASE_URL` | `api`, `worker`, `migrate`, `upgrade-check`, `rotate-key` | The PostgreSQL connection URL. |
| `FACTOREE_MASTER_KEY` | `api`, `worker`, `upgrade-check`, `rotate-key` | The key that encrypts every stored credential: 32 bytes as 64 hexadecimal characters. Generate it with `openssl rand -hex 32` and keep a copy. Without it, Factoree cannot read the stored credentials. Factoree refuses the placeholder of the example file. |
| `FACTOREE_PUBLIC_URL` | `api`, `worker`, `upgrade-check` | The URL at which a browser, GitHub and Linear reach the API, for example `https://factoree.example.com`. The webhook URLs and the callback URLs start with it. Factoree removes a slash at the end. |

`migrate` needs `FACTOREE_DATABASE_URL` only. `rotate-key` needs `FACTOREE_DATABASE_URL`, `FACTOREE_MASTER_KEY` and `FACTOREE_MASTER_KEY_PREVIOUS`.

## Optional

| Variable | Default | Read by | Meaning |
|---|---|---|---|
| `FACTOREE_MASTER_KEY_PREVIOUS` | Not set | `api`, `worker`, `rotate-key` | The old master key while you rotate the key. Each read tries `FACTOREE_MASTER_KEY` first and this key second. `rotate-key` requires it. It must differ from `FACTOREE_MASTER_KEY`. An empty value means not set. |
| `FACTOREE_TEMPORAL_ADDRESS` | `localhost:7233` | `api`, `worker`, `upgrade-check` | The host and port of the Temporal service. |
| `FACTOREE_TEMPORAL_NAMESPACE` | `default` | `api`, `worker`, `upgrade-check` | The Temporal namespace of the install. |
| `FACTOREE_TEMPORAL_TASK_QUEUE` | `factoree` | `api`, `worker` | The Temporal task queue. Give the API and the worker the same value. |
| `FACTOREE_TEMPORAL_API_KEY` | Not set | `api`, `worker`, `upgrade-check` | The API key of the Temporal service. Set it for Temporal Cloud. Leave it out for a Temporal service that needs no key. |
| `FACTOREE_SANDBOX_URL` | Not set | `api`, `worker` | The base URL at which a sandbox reaches the context gateway and the retro gateway. Set it when the public URL is private. An empty value means the public URL. **Preview.** |
| `FACTOREE_PORT` | `3000` | `api` | The port on which the API listens. |
| `FACTOREE_WORKER_PORT` | `3001` | `worker` | The port on which the worker serves `/healthz`, `/readyz` and `/metrics`. These paths have no authentication. Do not expose the port. |
| `FACTOREE_TEMPORAL_UI_URL` | Not set | `api` | The URL of the Temporal UI inside your network. The API shows it at `/temporal` to an install admin. When it is not set, `/temporal` answers 404. |
| `FACTOREE_LOG_LEVEL` | `info` | `api`, `worker` | The lowest level that the log shows. Values: `debug`, `info`, `warn`, `error`. |
| `FACTOREE_EVIDENCE_STORAGE` | Not set | `api`, `worker` | Where Factoree puts new evidence. It wins over the install setting. When it is not set, the install setting decides. Values: `filesystem`, `linear`, `s3`. It locks **Install settings > Evidence store** in the UI. |
| `FACTOREE_EVIDENCE_LOCAL_ROOT` | `/tmp/factoree-evidence` | `worker` | The directory of the evidence when the evidence store is `filesystem`. |
| `FACTOREE_S3_ENDPOINT` | Not set | `api`, `worker` | The endpoint URL of the object store. It wins over the install setting. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_S3_BUCKET` | Not set | `api`, `worker` | The bucket name of the object store. It wins over the install setting. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_S3_REGION` | Not set | `api`, `worker` | The region of the object store. It wins over the install setting. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_S3_ACCESS_KEY` | Not set | `api`, `worker` | The access key of the object store. It wins over the install setting. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_S3_SECRET_KEY` | Not set | `api`, `worker` | The secret key of the object store. It wins over the install setting. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_TRANSCRIPT_S3_ENDPOINT` | Not set | `api`, `worker` | The old name of `FACTOREE_S3_ENDPOINT`, from release 0.23. It sets the endpoint URL of the object store when the new name is not set. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_TRANSCRIPT_S3_BUCKET` | Not set | `api`, `worker` | The old name of `FACTOREE_S3_BUCKET`, from release 0.23. It sets the bucket name of the object store when the new name is not set. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_TRANSCRIPT_S3_REGION` | Not set | `api`, `worker` | The old name of `FACTOREE_S3_REGION`, from release 0.23. It sets the region of the object store when the new name is not set. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_TRANSCRIPT_S3_ACCESS_KEY` | Not set | `api`, `worker` | The old name of `FACTOREE_S3_ACCESS_KEY`, from release 0.23. It sets the access key of the object store when the new name is not set. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_TRANSCRIPT_S3_SECRET_KEY` | Not set | `api`, `worker` | The old name of `FACTOREE_S3_SECRET_KEY`, from release 0.23. It sets the secret key of the object store when the new name is not set. It locks **Install settings > Object store** in the UI. |
| `FACTOREE_WEB_SEARCH_EXA_API_KEY` | Not set | `api`, `worker` | The Exa API key for the web research of the retro agent. It wins over the install setting. It locks **Install settings > Web search** in the UI. |
| `FACTOREE_SELF_RETRO_CREDENTIAL` | Not set | `api`, `worker` | The model credential of the self retro. It wins over the install setting. It locks **Install settings > Self retro**, the credential fields in the UI. |
| `FACTOREE_SELF_RETRO_CREDENTIAL_NAME` | Not set | `api`, `worker` | The environment name under which the self retro session gets `FACTOREE_SELF_RETRO_CREDENTIAL`. When it is not set, the name is `ANTHROPIC_API_KEY`. It has no effect alone. |
| `FACTOREE_LINEAR_AUTHORIZE_URL` | `https://linear.app/oauth/authorize` | `api`, `worker` | The Linear OAuth authorize endpoint URL. It defaults to `https://linear.app/oauth/authorize`. |
| `FACTOREE_LINEAR_TOKEN_URL` | `https://api.linear.app/oauth/token` | `api`, `worker` | The Linear OAuth token endpoint URL. It defaults to `https://api.linear.app/oauth/token`. |
| `FACTOREE_LINEAR_GRAPHQL_URL` | `https://api.linear.app/graphql` | `api`, `worker` | The Linear GraphQL endpoint URL. It defaults to `https://api.linear.app/graphql`. |

## For tests only

Do not set these variables on an install.

| Variable | Default | Read by | Meaning |
|---|---|---|---|
| `FACTOREE_UNSAFE_LOCAL_SANDBOX` | Not set | `api`, `worker` | Allows the `local` sandbox provider, which runs the agent as the worker user. That agent can read the master key. Set it to `1` on a developer machine only. |
| `FACTOREE_SANDBOX_LOCAL_ROOT` | `/tmp/factoree-sandboxes` | `worker` | The directory of the sandboxes of the `local` provider. |
