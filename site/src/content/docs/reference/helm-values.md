---
title: Helm values
description: "Every value of the Factoree Helm chart, with its default and its meaning."
generated: true
editUrl: false
sidebar:
  order: 9
---

The chart `factoree` installs the API, the worker, the read-only Temporal UI and a migration job. PostgreSQL and Temporal run outside the chart.

| Value | Default | Meaning |
|---|---|---|
| `image.repository` | `ghcr.io/alternayte/factoree` | The image of the API, the worker and the jobs. |
| `image.tag` | Empty | The tag of the image. Empty uses the version of the chart. |
| `image.pullPolicy` | `IfNotPresent` | When Kubernetes pulls the image. |
| `imagePullSecrets` | `[]` | The Secrets that hold the login of a private image registry. Example: `[{ name: registry-login }]`. |
| `database` |  | The PostgreSQL URL comes from a Secret. The chart runs no PostgreSQL. |
| `database.existingSecret` | `factoree-db` | The Secret that holds the PostgreSQL URL. |
| `database.key` | `url` | The key in the Secret. |
| `masterKey` |  | The master key encrypts the credentials in the database. It comes from a Secret. Keep a copy: without it, Factoree cannot read the stored credentials. |
| `masterKey.existingSecret` | `factoree-master-key` | The Secret that holds the master key. |
| `masterKey.key` | `key` | The key in the Secret. |
| `masterKey.previousKey` | Empty | The key in the same Secret that holds the old master key, during a key rotation. Empty sets no old key. |
| `temporal` |  | An external Temporal service. The chart runs no Temporal server. |
| `temporal.address` | `temporal-frontend.temporal.svc:7233` | The host and port of the Temporal service. Example: `my-namespace.a1b2c.tmprl.cloud:7233`. |
| `temporal.namespace` | `default` | The Temporal namespace. |
| `temporal.taskQueue` | `factoree` | The Temporal task queue of the API and the worker. |
| `temporal.apiKey` |  | The API key of the Temporal service, from a Secret. |
| `temporal.apiKey.existingSecret` | Empty | The Secret that holds the API key. Empty sends no API key, for a self-hosted Temporal. |
| `temporal.apiKey.key` | `api-key` | The key in the Secret. |
| `temporalUi` |  | The Temporal UI, read-only, behind the API at `/temporal` for a Linear workspace admin. It has a ClusterIP Service and no Ingress. |
| `temporalUi.enabled` | `true` | Turn it off for a Temporal service that needs an API key. This UI sends none. |
| `temporalUi.image` | `temporalio/ui:2.56.0` | The image of the Temporal UI. |
| `temporalUi.resources` | `{}` | The resource requests and limits of the Temporal UI. |
| `publicURL` | `http://localhost:3000` | The URL at which a browser, Linear and GitHub reach the API. Change it for each real install. Example: `https://factoree.example.com`. |
| `sandboxURL` | Empty | The base URL at which a sandbox reaches the context gateway and the retro gateway. Empty uses `publicURL`. Set it when `publicURL` is private. **Preview.** |
| `logLevel` | `info` | The lowest level that the log shows: `debug`, `info`, `warn` or `error`. |
| `extraEnv` | `[]` | More environment variables for the API, the worker and the upgrade check. Example: `[{ name: FACTOREE_EVIDENCE_STORAGE, value: s3 }]`. |
| `api.replicas` | `1` | The number of API pods. |
| `api.resources` | `{}` | The resource requests and limits of the API. Example: `{ requests: { cpu: 100m, memory: 256Mi }, limits: { memory: 512Mi } }`. |
| `worker.replicas` | `1` | The number of worker pods. |
| `worker.resources` | `{}` | The resource requests and limits of the worker. It runs git checkouts and a Chromium browser. Example: `{ requests: { cpu: 500m, memory: 1Gi }, limits: { memory: 2Gi } }`. |
| `worker.metrics` |  | The worker serves `/healthz`, `/readyz` and `/metrics` on its own port. `/metrics` has no authentication, so no Service and no Ingress names the port. |
| `worker.metrics.port` | `3001` | The port in the worker container. |
| `worker.metrics.podMonitor` |  | A PodMonitor that scrapes the worker port. It needs the Prometheus operator. |
| `worker.metrics.podMonitor.enabled` | `false` | Creates the PodMonitor. |
| `worker.metrics.podMonitor.labels` | `{}` | The labels that your Prometheus selects. Example: `{ release: prometheus }`. |
| `migrate` |  | The job that updates the database schema before the new pods start. |
| `migrate.backoffLimit` | `2` | The number of times that Kubernetes tries the job again. |
| `migrate.resources` | `{}` | The resource requests and limits of the job. |
| `service.type` | `ClusterIP` | The type of the Service of the API. |
| `service.port` | `3000` | The port of the Service, and the port on which the API listens. |
| `ingress.enabled` | `false` | Creates an Ingress for the API. |
| `ingress.className` | Empty | The Ingress class. Empty uses the default class of the cluster. |
| `ingress.host` | Empty | The host name. It is required when the Ingress is on, and it must match `publicURL`. |
| `ingress.annotations` | `{}` | The annotations of the Ingress. |
| `ingress.tls` | `[]` | The TLS entries of the Ingress. Example: `[{ secretName: factoree-tls, hosts: [factoree.example.com] }]`. |
| `serviceAccount.name` | Empty | The name of the service account. Empty uses the full name of the release. |
| `serviceAccount.annotations` | `{}` | The annotations of the service account. |
| `podAnnotations` | `{}` | The annotations of the API pods and the worker pods. |
| `nodeSelector` | `{}` | The node selector of each pod. |
| `tolerations` | `[]` | The tolerations of each pod. |
| `affinity` | `{}` | The affinity of each pod. |
