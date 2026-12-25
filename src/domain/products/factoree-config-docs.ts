import type { KeyPath } from "~/config/key-path.js";
import type { PRIVILEGE_KEYS, FactoreeConfig } from "./factoree-config.js";

/** The steps have their own table, and the commit types are one map. */
type Omitted = `accounts[].steps[]${string}` | `accounts[].check.${string}` | `commits.types.${string}`;
export type ConfigPath = Exclude<KeyPath<FactoreeConfig>, Omitted>;

/** docs/specs/docs-site.md. What each key means. A new key without an entry fails the type check. */
export const CONFIG_DOCS: Record<ConfigPath, string> = {
  version: "The version of the file format.",
  identity: "The product that owns the repository. Factoree compares it with the product on the product page.",
  "identity.product": "The slug of the product, in lower case.",
  "identity.linear": "The Linear side of the binding.",
  "identity.linear.teamKey": "The key of the Linear team of the product, for example `FAC`.",
  "identity.linear.projects":
    "The names of the Linear projects whose issues change this repository. Factoree then asks no question about the target of these issues.",
  bootstrap: "How a fresh checkout becomes ready to build. Without it, Factoree runs no bootstrap.",
  "bootstrap.command": "The shell command that installs the dependencies. It runs in the root of the repository and stops after 30 minutes.",
  "bootstrap.keyFiles":
    "The files, or globs, whose content decides when the warm snapshot is old. Name the lockfiles and the toolchain files.",
  "bootstrap.allowedDomains":
    "Extra hosts for the bootstrap only. Factoree keeps only the hosts of the [ecosystem host list](/reference/hosts/). No agent reaches them.",
  "bootstrap.systemPackages":
    "Debian packages that Factoree installs as root before the bootstrap. Write names only, with no version and no option.",
  services: "The Docker Compose stack that Factoree starts in each sandbox. Without it, Factoree starts no services.",
  "services.compose": "The path of the Compose file.",
  "services.profiles": "The Compose profiles to start.",
  "services.seed": "The shell command that fills the services with data, after they are healthy.",
  "services.waitTimeoutSeconds": "The seconds that Factoree waits for the services to become healthy.",
  docker: "Gives the sandbox a Docker daemon with no Compose stack, for example for Testcontainers. A `services` block implies it.",
  accounts:
    "The accounts with which a browser check can start signed in. The seed command creates them in the database of the sandbox. Never use a real password.",
  "accounts[].name": "The name by which a check asks for the account.",
  "accounts[].username": "The user name. A step can use it as `{username}`.",
  "accounts[].password": "The password. A step can use it as `{password}`.",
  "accounts[].steps": "The browser steps that sign in. The actions are in the table below.",
  "accounts[].check": "The step that proves the sign-in: `expectText` or `expectVisible`.",
  warm: "Work that Factoree does only when it takes a warm snapshot.",
  "warm.command": "The shell command that fills the build caches. When it fails, Factoree still saves the snapshot.",
  verify: "The commands that decide if a change is correct.",
  "verify.commands": "The commands, in order. Factoree runs each one itself on the captured patch.",
  "verify.commands[].name": "The name of the command in the proof pack. Each name must be unique.",
  "verify.commands[].run": "The shell command. The exit code 0 passes.",
  "verify.coverage": "The coverage of the change, for the proof pack. It never fails a run.",
  "verify.coverage.run": "The shell command that writes the coverage report.",
  "verify.coverage.report": "The path of the report, in the format lcov, Cobertura XML, Go coverprofile or JaCoCo XML.",
  "verify.testReport": "The report of each test, for the test review and for the run of the original tests.",
  "verify.testReport.run": "The shell command that writes the report. Without it, the verify command with the name `test` writes the report.",
  "verify.testReport.report": "The path of the report, in the format JUnit XML, TRX or `go test -json`.",
  probes: "Named read-only commands that show the state of a service to a check. The setup run proves each one.",
  "probes.<name>.run": "The shell command. It reads its input from `$FACTOREE_PROBE_INPUT` and prints the state.",
  "probes.<name>.description": "What the probe shows and which input it needs. The refiner reads it.",
  preview: "How to start the app for browser and HTTP checks. Without it, Factoree runs no check on a page.",
  "preview.enabled": "`false` keeps the block and starts no preview.",
  "preview.command": "The shell command that starts the app and keeps it running.",
  "preview.readyUrl": "The URL inside the sandbox that answers when the app is ready, for example `http://localhost:3000`.",
  "preview.timeoutSeconds": "The seconds that Factoree waits for the app.",
  "preview.readySelector":
    "A CSS selector that appears when the page accepts input. Set it for an app that shows its markup before its handlers work.",
  validation: "The limits of the checks.",
  "validation.browser": "The limits of one browser check.",
  "validation.browser.stepTimeoutSeconds": "The seconds for one step.",
  "validation.browser.scenarioTimeoutSeconds": "The seconds for one whole check.",
  agents: "Factoree ignores this block. The product page selects the runner of each role.",
  repair: "The repair budget of this repository.",
  "repair.maxAttempts": "The most repairs in one run. Without it, the repair budget of the product applies.",
  sandbox: "What a sandbox of this repository needs.",
  "sandbox.allowedDomains":
    "Narrows the allowed domains of the product for this repository. Factoree drops an entry that the product does not allow. An empty list means the list of the product.",
  "sandbox.vcpus": "The least number of vCPUs. A run goes to a sandbox provider that can give it.",
  "sandbox.memoryMb": "The least memory in MB.",
  "sandbox.diskMb": "The least disk in MB.",
  context: "Where Factoree looks for context.",
  "context.backstage": "The Backstage catalog.",
  "context.backstage.enabled": "`true` lets Factoree suggest entries of the Backstage source to the refiner. The refiner can also search the source by itself.",
  "context.referenceRepositories": "Other repositories that a run can read.",
  "context.referenceRepositories.automaticDiscovery": "`true` lets Factoree select up to 3 related repositories by itself. A run reads them and never changes them.",
  "context.authority": "Globs of the Markdown files that state the architecture. With none, no file in `docs/` has authority in a conflict.",
  secrets: "The secrets that the repository needs. The values live on the product page.",
  "secrets.require": "Names that the product page shows as needed. Factoree does not check them and does not give them to a sandbox.",
  commits: "The format of the pull request titles and the commit subjects. Without it, the subject is `{title} ({key})`.",
  "commits.subject":
    "The template. The placeholders are `{type}`, `{scope}`, `{title}` and `{key}`. It must contain `{title}` one time.",
  "commits.types": "Replaces the word for a commit type, for example `feat: feature`.",
  "commits.maxLength": "The most characters of a subject. Factoree shortens the title to fit.",
  "commits.scopes": "Maps a glob to a scope. Factoree sets the scope only when every changed file gives the same one.",
};

/** The spec slugs of the keys that belong to one feature. The page says "Preview" while the generated preview list holds the slug. */
export const CONFIG_PREVIEW: Partial<Record<ConfigPath, string>> = {
  commits: "commit-format",
  "bootstrap.systemPackages": "system-packages",
  "verify.testReport": "test-review",
};

export const STEP_DOCS: Record<FactoreeConfig["accounts"][number]["steps"][number]["action"], string> = {
  goto: "Opens a path of the preview. The path must be relative, for example `/login`.",
  click: "Clicks the element.",
  fill: "Types a value into the element. The value can use `{username}` and `{password}`.",
  reload: "Loads the page again.",
  expectText: "Waits until the element shows the text.",
  expectVisible: "Waits until the element is visible.",
};

export const PRIVILEGE_KEY_DOCS: Record<(typeof PRIVILEGE_KEYS)[number], string> = {
  policy: "The policy of the product.",
  autonomy: "The autonomy level.",
  actionPolicy: "The permissions of an agent session.",
  riskCaps: "The highest autonomy level of a Linear label.",
  redaction: "The redaction of secrets.",
  "secrets.values": "The value of a secret.",
  checkFilePolicy: "What a change to a check does.",
};

/** The example at the top of the page. The generator parses it with `parseFactoreeConfig`. */
export const CONFIG_EXAMPLE = `version: 1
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
`;
