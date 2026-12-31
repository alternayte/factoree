---
title: The config.yaml file
description: "Every key of .factoree/config.yaml, with its type, default, limits and meaning, and a complete example."
generated: true
editUrl: false
sidebar:
  order: 1
---

`.factoree/config.yaml` tells Factoree how to build, start and check one repository. A setup run writes it and opens a pull request with it. A run reads the file from the commit that it starts from. An unknown key makes the file invalid, and the message names the key. The block `agents` is the exception: Factoree accepts it and ignores it.

## Example

```yaml
version: 1
identity:
  product: shop
  linear:
    teamKey: SHOP
    projects: [Checkout]
bootstrap:
  command: npm ci
  keyFiles: [package-lock.json, .nvmrc]
  allowedDomains: [registry.npmjs.org]
warm:
  command: npm run build
services:
  compose: .factoree/compose.yaml
  seed: npm run db:seed
verify:
  commands:
    - name: lint
      run: npm run lint
    - name: test
      run: npm test
  testReport:
    report: reports/junit.xml
preview:
  enabled: true
  command: npm start
  readyUrl: http://localhost:3000
  timeoutSeconds: 120
accounts:
  - name: customer
    username: customer@shop.example.com
    password: sandbox-only
    steps:
      - { action: goto, path: /login }
      - { action: fill, selector: "#email", value: "{username}" }
      - { action: fill, selector: "#password", value: "{password}" }
      - { action: click, selector: "button[type=submit]" }
    check: { action: expectVisible, selector: "[data-testid=account-menu]" }
probes:
  order:
    run: psql "$DATABASE_URL" -c "select status from orders where id = '$FACTOREE_PROBE_INPUT'"
    description: The status of one order. The input is the order id.
sandbox:
  allowedDomains: [registry.npmjs.org]
  memoryMb: 4096
context:
  authority: [docs/architecture/**]
commits:
  subject: "{type}({scope}): {title} ({key})"
  scopes:
    src/checkout/**: checkout
```

## `version`

The version of the file format.

Required. Type: `1`.

## `identity`

The product that owns the repository. Factoree compares it with the product on the product page.

Required.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `identity.product` | text; matches `^[a-z0-9][a-z0-9-]*$` | Required | The slug of the product, in lower case. |
| `identity.linear` | block | Required | The Linear side of the binding. |
| `identity.linear.teamKey` | text; at most 10 characters; matches `^[A-Za-z][A-Za-z0-9]*$` | Required | The key of the Linear team of the product, for example `ENG`. |
| `identity.linear.projects` | list of text; at most 50; each: at most 200 characters | Empty | The names of the Linear projects whose issues change this repository. Factoree then asks no question about the target of these issues. |

## `bootstrap`

How a fresh checkout becomes ready to build. Without it, Factoree runs no bootstrap.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `bootstrap.command` | text | Required | The shell command that installs the dependencies. It runs in the root of the repository and stops after 30 minutes. |
| `bootstrap.keyFiles` | list of text; at most 50; each: at most 300 characters | Empty | The files, or globs, whose content decides when the warm snapshot is old. Name the lockfiles and the toolchain files. |
| `bootstrap.allowedDomains` | list of text; at most 81; each: a host name, or `*.` and a host name | Empty | Extra hosts for the bootstrap only. Factoree keeps only the hosts of the [ecosystem host list](/reference/hosts/). No agent reaches them. |
| `bootstrap.systemPackages` | list of text; at most 50; each: matches `^[a-z0-9][a-z0-9+.-]{0,98}[a-z0-9+.]$` | Empty | Debian packages that Factoree installs as root before the bootstrap. Write names only, with no version and no option. **Preview.** |

## `services`

The Docker Compose stack that Factoree starts in each sandbox. Without it, Factoree starts no services.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `services.compose` | text; at most 300 characters | Required | The path of the Compose file. |
| `services.profiles` | list of text; at most 20; each: matches `^[A-Za-z0-9][A-Za-z0-9_.-]*$` | Empty | The Compose profiles to start. |
| `services.seed` | text | Not set | The shell command that fills the services with data, after they are healthy. |
| `services.waitTimeoutSeconds` | whole number; 1 to 600 | `180` | The seconds that Factoree waits for the services to become healthy. |

## `docker`

Gives the sandbox a Docker daemon with no Compose stack, for example for Testcontainers. A `services` block implies it.

Optional. Default: `false`. Type: `true` or `false`.

## `accounts`

The accounts with which a browser check can start signed in. The seed command creates them in the database of the sandbox. Never use a real password.

Optional. Type: list of blocks; at most 10.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `accounts[].name` | text; at most 40 characters; matches `^[a-z0-9][a-z0-9-]*$` | Required | The name by which a check asks for the account. |
| `accounts[].username` | text | Required | The user name. A step can use it as `{username}`. |
| `accounts[].password` | text | Required | The password. A step can use it as `{password}`. |
| `accounts[].steps` | list of steps; at least 1; at most 20 | Required | The browser steps that sign in. The actions are in the table below. |
| `accounts[].check` | step | Required | The step that proves the sign-in: `expectText` or `expectVisible`. |

The actions of a step:

| Action | Meaning |
|---|---|
| `goto` | Opens a path of the preview. The path must be relative, for example `/login`. |
| `click` | Clicks the element. |
| `fill` | Types a value into the element. The value can use `{username}` and `{password}`. |
| `reload` | Loads the page again. |
| `expectText` | Waits until the element shows the text. |
| `expectVisible` | Waits until the element is visible. |

## `warm`

Work that Factoree does only when it takes a warm snapshot.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `warm.command` | text | Required | The shell command that fills the build caches. When it fails, Factoree still saves the snapshot. |

## `verify`

The commands that decide if a change is correct.

Required.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `verify.commands` | list of blocks; at least 1 | Required | The commands, in order. Factoree runs each one itself on the captured patch. |
| `verify.commands[].name` | text; matches `^[a-z0-9][a-z0-9._-]*$` | Required | The name of the command in the proof pack. Each name must be unique. |
| `verify.commands[].run` | text | Required | The shell command. The exit code 0 passes. |
| `verify.coverage` | block | Not set | The coverage of the change, for the proof pack. It never fails a run. |
| `verify.coverage.run` | text | Required | The shell command that writes the coverage report. |
| `verify.coverage.report` | text; at most 300 characters | Required | The path of the report, in the format lcov, Cobertura XML, Go coverprofile or JaCoCo XML. |
| `verify.testReport` | block | Not set | The report of each test, for the test review and for the run of the original tests. **Preview.** |
| `verify.testReport.run` | text | Not set | The shell command that writes the report. Without it, the verify command with the name `test` writes the report. |
| `verify.testReport.report` | text; at most 300 characters | Required | The path of the report, in the format JUnit XML, TRX or `go test -json`. |

## `probes`

Named read-only commands that show the state of a service to a check. The setup run proves each one.

Optional. Type: map.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `probes.<name>.run` | text | Required | The shell command. It reads its input from `$FACTOREE_PROBE_INPUT` and prints the state. |
| `probes.<name>.description` | text; at most 500 characters | Required | What the probe shows and which input it needs. The refiner reads it. |

## `preview`

How to start the app for browser and HTTP checks. Without it, Factoree runs no check on a page.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `preview.enabled` | `true` or `false` | Required | `false` keeps the block and starts no preview. |
| `preview.command` | text | Required | The shell command that starts the app and keeps it running. |
| `preview.readyUrl` | URL | Required | The URL inside the sandbox that answers when the app is ready, for example `http://localhost:3000`. |
| `preview.timeoutSeconds` | whole number; 1 to 600 | Required | The seconds that Factoree waits for the app. |
| `preview.readySelector` | text; at most 500 characters | Not set | A CSS selector that appears when the page accepts input. Set it for an app that shows its markup before its handlers work. |

## `validation`

The limits of the checks.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `validation.browser` | block | — | The limits of one browser check. |
| `validation.browser.stepTimeoutSeconds` | whole number; 5 to 300 | `30` | The seconds for one step. |
| `validation.browser.scenarioTimeoutSeconds` | whole number; 30 to 1800 | `180` | The seconds for one whole check. |

## `agents`

Factoree ignores this block. The product page selects the runner of each role.

Optional. Type: map.

## `repair`

The repair budget of this repository.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `repair.maxAttempts` | whole number; 0 to 10 | Not set | The most repairs in one run. Without it, the repair budget of the product applies. |

## `sandbox`

What a sandbox of this repository needs.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `sandbox.allowedDomains` | list of text; each: a host name, or `*.` and a host name | Empty | Narrows the allowed domains of the product for this repository. Factoree drops an entry that the product does not allow. An empty list means the list of the product. |
| `sandbox.vcpus` | whole number; 1 to 32 | Not set | The least number of vCPUs. A run goes to a sandbox provider that can give it. |
| `sandbox.memoryMb` | whole number; 1024 to 1048576 | Not set | The least memory in MB. |
| `sandbox.diskMb` | whole number; 16384 to 1048576 | Not set | The least disk in MB. |

## `context`

Where Factoree looks for context.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `context.backstage` | block | — | The Backstage catalog. |
| `context.backstage.enabled` | `true` or `false` | `false` | `true` lets Factoree suggest entries of the Backstage source to the refiner. The refiner can also search the source by itself. |
| `context.referenceRepositories` | block | — | Other repositories that a run can read. |
| `context.referenceRepositories.automaticDiscovery` | `true` or `false` | `false` | `true` lets Factoree select up to 3 related repositories by itself. A run reads them and never changes them. |
| `context.authority` | list of text; at most 100; each: at most 300 characters | Empty | Globs of the Markdown files that state the architecture. With none, no file in `docs/` has authority in a conflict. |

## `secrets`

The secrets that the repository needs. The values live on the product page.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `secrets.require` | list of text | Empty | Names that the product page shows as needed. Factoree does not check them and does not give them to a sandbox. |

## `commits`

The format of the pull request titles and the commit subjects. Without it, the subject is `{title} ({key})`.

Optional.

| Key | Type and limits | Default | Meaning |
|---|---|---|---|
| `commits.subject` | text; at most 200 characters | Required | The template. The placeholders are `{type}`, `{scope}`, `{title}` and `{key}`. It must contain `{title}` one time. |
| `commits.types` | map; keys: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `revert`; each: at most 40 characters | Empty | Replaces the word for a commit type, for example `feat: feature`. |
| `commits.maxLength` | whole number; 40 to 200 | `120` | The most characters of a subject. Factoree shortens the title to fit. |
| `commits.scopes` | map; each: at most 40 characters; matches `^[A-Za-z0-9][A-Za-z0-9._/-]*$` | Empty | Maps a glob to a scope. Factoree sets the scope only when every changed file gives the same one. |

## Keys that a repository must not set

An agent can write to the repository, so the file cannot raise a permission. The product owns these keys. A file that holds one of them is invalid.

| Key | What it is |
|---|---|
| `policy` | The policy of the product. |
| `autonomy` | The autonomy level. |
| `actionPolicy` | The permissions of an agent session. |
| `riskCaps` | The highest autonomy level of a Linear label. |
| `redaction` | The redaction of secrets. |
| `secrets.values` | The value of a secret. |
| `checkFilePolicy` | What a change to a check does. |
