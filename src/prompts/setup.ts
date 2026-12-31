import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import { registryMappingsBody } from "./registry-mappings.js";
import { PREVIEW_TIMEOUT_MAX_SECONDS, SERVICES_WAIT_TIMEOUT_MAX_SECONDS } from "~/domain/products/factoree-config.js";

/** SDD section 56 requires prompt versioning. Change this value whenever the template below changes. */
export const SETUP_PROMPT_VERSION = "setup@24";

/** DI-21.742. The one more session of a setup whose config Factoree cannot read. */
export const renderSetupConfigFixPrompt = (fields: { configPath: string; problem: string }): string =>
  [
    `You wrote ${fields.configPath}, and Factoree cannot read it:`,
    "",
    fields.problem,
    "",
    "Correct only what this message names, in that file. Keep each command and each other part as it is. When you rename a part, rename it in every file that you wrote. Change no file outside `.factoree/`, commit nothing, and then stop.",
  ].join("\n");

export interface SetupPromptFields {
  repository: string;
  /**
   * docs/specs/change-sets.md, DI-21.145. The other repositories of the product, as `owner/repo`.
   * A fake for the API of one of them names it. Absent in older setups.
   */
  productRepositories?: readonly string[];
  primaryRepositoryPath: string;
  productSlug: string;
  linearTeamKey: string;
  /** The test secret names the product holds. The values never reach the prompt. */
  testSecretNames: string[];
  /** The ecosystem host list the sandbox can reach now. */
  ecosystemHosts: readonly string[];
  /**
   * docs/specs/host-credentials.md. The hosts the product's host credentials reach, their redirect
   * hosts included. Factoree adds each credential outside the sandbox. Absent in older setups.
   */
  credentialHosts?: readonly string[];
  /**
   * docs/specs/registry-mapping.md. The registry mappings of the product. The rendered prompt holds
   * them, so the setup input key changes with them. Absent in older setups.
   */
  registryMappings?: readonly RegistryMapping[];
  /** The file the agent writes the app changes it needs to. */
  appChangesPath: string;
  /**
   * docs/specs/private-stack-onboarding.md. The file the agent writes the source of each part to.
   * Absent in a prompt rendered before it existed.
   */
  sourcesPath?: string;
  /**
   * GitHub issue 82. The file the agent writes each stack it finds and leaves out to. Absent in a
   * prompt rendered before it existed.
   */
  leftOutPath?: string;
  /**
   * docs/specs/proof-without-a-page.md. The file the agent writes the proof input of each probe to.
   * Absent in a prompt rendered before it existed.
   */
  probeInputsPath?: string;
  /** The text of the existing config, for a setup run that updates one, or null. */
  existingConfig: string | null;
  /**
   * DI-21.18. The parts the previous setup of this repository proposed and Factoree could not
   * prove, with the reason. A setup pull request holds only the proven parts, so without this
   * list the next agent sees nothing to repair and never tries them again.
   */
  previousNotProven: ReadonlyArray<{ kind: string; name: string; reason: string | null }>;
  /**
   * DI-21.20. The app changes of the repository whose Linear issue is still open. Factoree dedupes
   * on the change text, so the agent repeats a still-needed change word for word.
   */
  requestedChanges: readonly string[];
  /**
   * docs/specs/setup-speed-and-history.md. The parts the previous setup proved. On a repository
   * with a config, the agent runs only the parts it changes and their dependents.
   */
  previousProven: ReadonlyArray<{ kind: string; name: string }>;
  /**
   * docs/specs/setup-speed-and-history.md. The repository instruction file, as SDD section 34 gives
   * the implementer. opencode runs with OPENCODE_DISABLE_PROJECT_CONFIG=1 and loads none itself.
   */
  repositoryInstructions: { file: string; text: string } | null;
  /**
   * docs/specs/sandbox-memory-and-size.md. The sandbox fault of a run that started this setup:
   * the check, the killed processes and the peak. Null for any other setup.
   */
  sandboxFault?: string | null;
  /**
   * docs/specs/openspec.md. The OpenSpec files Factoree adds to this setup pull request, and the
   * digest of their content, so the setup input key changes with the shipped schema. Absent when the
   * setup adds none.
   */
  openSpecFiles?: { paths: string[]; digest: string };
}

/** The name of a report part as the prompt writes it. */
const partName = (part: { kind: string; name: string }): string => (part.kind === part.name ? part.kind : `${part.kind} \`${part.name}\``);

/** docs/specs/setup-speed-and-history.md. What the agent runs itself before it stops. */
const ownRunRule = (fields: SetupPromptFields): string =>
  fields.existingConfig === null
    ? "Run the bootstrap, the verify commands, the stack, the coverage command, the test report, each probe with its proof input, and the preview yourself before you stop, so the configuration works. Factoree checks each part again in a fresh sandbox, and your own run is not evidence."
    : [
        "Run yourself only the parts you add or change, and every part that depends on them, in this order: bootstrap, services, seed, verify, test report, coverage, probes and preview, accounts. A change to the bootstrap means you run every part again.",
        "Do not run a part the previous setup proved and you leave unchanged. Factoree proves every part again in a fresh sandbox, and your own run is not evidence.",
        `The previous setup proved these parts:\n${list(fields.previousProven.map(partName), "None.")}`,
      ].join("\n");

const section = (title: string, body: string): string => `## ${title}\n\n${body}\n`;

const list = (items: readonly string[], empty: string): string =>
  items.length === 0 ? empty : items.map((item) => `- ${item}`).join("\n");

/** The config keys the setup agent writes, with one example. The parser in factoree-config.ts is the rule. */
export const CONFIG_SHAPE = `version: 1
identity:
  product: <product>
  linear:
    teamKey: <team key>
bootstrap:
  command: mise install && dotnet restore && (cd web && npm ci)
  keyFiles: ["mise.toml", "**/packages.lock.json", "web/package-lock.json"]
  systemPackages: []      # optional: Debian packages that mise cannot install, by name only
warm:                     # optional: fills build caches before a warm snapshot
  command: dotnet build
verify:
  commands:
    - name: build         # lower case letters, digits, dot, underscore and hyphen, so the script ui:lint is ui-lint
      run: dotnet build
    - name: test
      run: dotnet test
  coverage:               # optional: a test run that writes a coverage report to one fixed path
    run: <command>
    report: coverage/coverage.cobertura.xml
  testReport:             # optional: a report that names each test, its result and its time
    run: <command>        # leave out when the verify command named test writes the report
    report: test-report.xml
probes:                   # optional: read-only commands that read the state of a compose service
  db:
    run: docker compose -f docker-compose.yml -f .factoree/compose.yaml exec -T db psql -U app -d app -At -c "$FACTOREE_PROBE_INPUT"
    description: Runs one SQL query on the app database (PostgreSQL) and prints each row on a line, columns split by |.
services:                 # optional: the compose stack, started before the bootstrap
  compose: docker-compose.yml
  profiles: []
  seed: ./.factoree/seed.sh   # optional: runs once after the bootstrap
  waitTimeoutSeconds: 180
docker: false             # true for Testcontainers without a compose stack
preview:                  # optional: the app a browser check runs against
  enabled: true
  command: ./.factoree/preview.sh
  readyUrl: http://localhost:3000/
  timeoutSeconds: 180
  readySelector: "body[data-ready]"  # optional: shows once the page takes input
accounts:                 # optional: users the seed creates, for signed-in browser checks
  - name: member
    username: member@example.test
    password: local-password
    steps:
      - { action: goto, path: /login }
      - { action: fill, selector: "#email", value: "{username}" }
      - { action: fill, selector: "#password", value: "{password}" }
      - { action: click, selector: "button[type=submit]" }
    check: { action: expectVisible, selector: "[data-testid=user-menu]" }
context:                  # optional
  authority: ["ARCHITECTURE.md", "docs/design/**"]  # the docs that state current architecture
sandbox:
  allowedDomains: []      # Factoree fills this from what the bootstrap reached
  memoryMb: 8192          # optional: the least memory the repository needs, in MB
  diskMb: 32768           # optional: the least disk the repository needs, in MB
  vcpus: 4                # optional: the least vCPUs the repository needs
secrets:
  require: []             # the product test secret names the app reads
commits:                  # optional: the format of Factoree's pull request titles and commit subjects
  subject: "{type}({scope}): {title} ({key})"
  types: {}               # optional: renames a type, such as feat: "✨"
  maxLength: 100          # optional: the longest subject
  scopes:                 # optional: a path glob to a scope
    "packages/api/**": api`;

/**
 * docs/specs/repository-setup-and-services.md. The setup agent reads one repository and writes its
 * Factoree configuration under `.factoree/`. Factoree proves each part in a fresh sandbox after
 * the session, so the prompt asks for a configuration that works, not for a claim that it does.
 */
export const renderSetupPrompt = (fields: SetupPromptFields): string =>
  [
    "# Setup instructions",
    "",
    `You are the setup agent for the repository ${fields.repository}. You run in a fresh context. ` +
      "Read the repository and write its Factoree configuration, so Factoree can build, test and " +
      "run it in a sandbox like a developer does after a clone.",
    "",
    section(
      "Repository",
      `The repository is at ${fields.primaryRepositoryPath}. Write only under ` +
        `${fields.primaryRepositoryPath}/.factoree/. Factoree refuses the setup when any other file changes.`,
    ),
    section(
      "Where the commands come from",
      [
        "Take each command from what the repository already runs, in this order:",
        "1. The CI workflows in `.github/workflows`: the install, build, lint and test steps of the job that runs on a pull request.",
        "2. `.devcontainer/devcontainer.json`, with its features and `postCreateCommand`.",
        "3. The Dockerfile.",
        "4. The task runner: `Makefile`, `justfile`, `Taskfile.yml`, or the `package.json` scripts.",
        "Write a command of your own only when none of these holds one. The CI workflow is the build the team knows passes.",
        "A CI step that needs what a sandbox lacks, such as a cloud login, a deploy secret or a self-hosted runner, stays out. When a product test secret would serve it, say so in the app changes file as the secret name it needs; when the app must change, write that change.",
        ...(fields.sourcesPath === undefined
          ? []
          : [
              `Write one line per part to ${fields.sourcesPath}, in the form \`<part>: <file> step "<step name>"\`, or \`<part>: none\` for a command of your own. ` +
                "The parts are `bootstrap`, `services`, `preview`, `verify <name>`, `coverage`, `test-report`, `probe <name>`, `account <name>` and `commits`. " +
                "For `commits`, name each file you read and the number of commits you counted, such as `commits: commitlint.config.js, release-please-config.json, 100 commits`. " +
                'For example: `verify test: .github/workflows/ci.yml step "Run tests"`. The setup report shows each source.',
            ]),
      ].join("\n"),
    ),
    section(
      "What to write",
      [
        "Write `.factoree/config.yaml` with this shape:",
        "",
        "```yaml",
        CONFIG_SHAPE,
        "```",
        "",
        `Set identity.product to "${fields.productSlug}" and identity.linear.teamKey to "${fields.linearTeamKey}".`,
        "Install each toolchain the image lacks with mise: write `.factoree/mise.toml` when the repository has no mise.toml or .tool-versions, and start the bootstrap with `mise install`. Every command already reads `.factoree/mise.toml` through MISE_CONFIG_FILE, so a command needs no mise prefix. A global.json names the .NET SDK version.",
        "List in bootstrap.keyFiles every lockfile and toolchain file the bootstrap reads.",
        "When a library or a tool that the build or the tests load has no mise package, such as a shared library a native module links, name its Debian package in bootstrap.systemPackages. Factoree installs those as root from the Debian release of the sandbox image, with no recommended packages, before any repository command. This session cannot install a system package: write the name, and the proof installs it in a fresh sandbox and reports whether the bootstrap passes with it. The bootstrap command runs as `agent`, so apt-get, dpkg and sudo in it fail.",
        "The bootstrap runs in every sandbox: once in a fresh one, and again in each sandbox that Factoree restores from a warm snapshot, where everything it installed is already there. It must pass both times, from the caches. Factoree proves both. Some tools refuse to run when a network check fails, even with their cache full: Azure Functions Core Tools stops `func bundles download` when it cannot reach its CDN within two seconds. Skip such a download when its result already exists, as in `test -d <cache> || <download>`.",
        "warm.command runs only before Factoree takes a warm snapshot, after the bootstrap. Use it only to fill build caches that speed up later commands, such as a first build. Never put in it what a verify command, the seed or the preview needs: a provider with no snapshots never runs it.",
        "List in context.authority the Markdown files that state the current architecture or design, as paths or globs relative to the root, with no leading `./`. " +
          "Leave out plans, per-ticket notes, reports, guides and runbooks: the agents read them anyway, and only a listed file can make Factoree ask which document governs. " +
          "ADRs need no entry, because Factoree reads their status. Leave context.authority out when no document states the architecture.",
        "Use the repository's own compose file in services.compose. Put every extra service, and every fake, in `.factoree/compose.yaml`. Factoree passes it after the repository file, so it can add a service and change the environment of an existing one.",
        "A seed creates the data and the accounts the app needs, through the app's own path: its CLI, its migrations, or its registration endpoint. Put a seed script in `.factoree/`.",
        "A preview command starts every process the app needs, such as an API and a front end, and answers on readyUrl.",
        `preview.timeoutSeconds is at most ${PREVIEW_TIMEOUT_MAX_SECONDS} and services.waitTimeoutSeconds is at most ${SERVICES_WAIT_TIMEOUT_MAX_SECONDS}. Factoree refuses the whole configuration when a value is over its limit. A preview or a stack that needs longer is a part to leave out, not a limit to raise.`,
        "The preview must listen on every interface, 0.0.0.0 or [::], and not on localhost alone: Factoree and its browser reach it through the sandbox's exposed port, from outside the sandbox. Write readyUrl with localhost and the explicit port.",
        "Factoree sends each browser request to the preview as localhost:<port>, so the app needs no allowed-hosts or trusted-origins setting for Factoree.",
        "Set preview.readySelector only when the app renders its markup before it attaches its handlers, as Blazor Server, Phoenix LiveView and Hotwire do: a click before then does nothing. Pick a selector that shows only once the page takes input. Before the first click or fill after each page load, Factoree waits for it, as well as for the load event and network idle.",
        "agent-browser is installed. Use it against your running preview to find each account's sign-in steps and its check, and to confirm that they sign the account in, before you write them. Factoree signs each account in again with its own browser.",
        "When the sign-in goes through an external identity provider, such as Entra ID, Auth0, Okta or Keycloak, add a fake identity provider to `.factoree/compose.yaml`, such as an OIDC mock server, and point the app at it through its environment. When the app cannot read its provider from its configuration, write that as an app change. Never turn the sign-in off and never add a sign-in path that skips the app's own auth: Factoree then checks a path that production never runs.",
      ].join("\n"),
    ),
    section(
      "Commit format",
      [
        "Factoree writes the title of each pull request and the subject of each commit itself. Write `commits` only when the repository shows a format for them. Leave it out otherwise: the default is the work item title and the Linear key.",
        "Read these files, at the root and in `package.json`: a commitlint config (`.commitlintrc*`, `commitlint.config.*`, the `commitlint` key), `release-please-config.json`, a semantic-release config (`.releaserc*`, `release.config.*`, the `release` key), and a GitHub workflow that checks pull request titles, such as amannn/action-semantic-pull-request.",
        "Then read the subjects of the last 100 commits on the default branch that are not merges: `git log --no-merges -n 100 --format=%s`.",
        "Write `commits` when one of those files exists, or when most of the subjects follow one format.",
        "- `subject` is a template. Its placeholders are `{type}`, `{scope}`, `{title}` and `{key}`, and it needs `{title}`. Conventional commits are `{type}: {title} ({key})`, or `{type}({scope}): {title} ({key})` when the history uses scopes. A key prefix is `[{key}] {title}`.",
        "- `{type}` is always one of feat, fix, perf, refactor, docs, test, build, ci, chore, style and revert. Use `types` only to rename one, such as gitmoji `feat: \"✨\"`, `fix: \"🐛\"`.",
        "- Copy a commitlint `header-max-length` to `maxLength`. Copy a commitlint `scope-enum` to the scope names of `scopes`, each with the path glob it covers. Leave `scopes` out when no path decides the scope.",
      ].join("\n"),
    ),
    section(
      "Build, probes, coverage and test report",
      [
        "Name the verify command that compiles the code `build`, and make it compile the test code too: `tsc --noEmit`, `go vet ./...`, `dotnet build`, `cargo test --no-run` or `mvn test-compile`. Factoree runs the tests of a change against the old code, and only a build that compiles the tests tells a missing symbol from a failed assertion.",
        "",
        "Write a probe in `probes` for each database, cache and message broker in the compose files. A probe is a command that reads the state of one service and takes its input from the variable FACTOREE_PROBE_INPUT. The validator uses it to check what a change stored.",
        "- Run the read tool of the service image inside the service with `docker compose exec -T <service>`, with the same `-f` files and `--profile` flags that Factoree uses for the stack: services.compose, then `.factoree/compose.yaml`. The sandbox image has no psql, redis-cli, rabbitmqadmin or kcat.",
        "- Pass the input to the tool as its query or command. For example: `psql -U <user> -d <db> -At -c \"$FACTOREE_PROBE_INPUT\"` for PostgreSQL, or `redis-cli $FACTOREE_PROBE_INPUT` for Redis.",
        "- Write a probe that only reads. Nothing stops a write, but a probe that changes the state it reads proves nothing.",
        "- Write a description that names the service, the input the probe takes and what it prints.",
        ...(fields.probeInputsPath === undefined
          ? []
          : [
              `- Write one line per probe to ${fields.probeInputsPath}, in the form \`<probe>: <input>\`, with a trivial read that prints something, such as \`db: SELECT 1\` or \`cache: PING\`. ` +
                "Factoree runs each probe with that input after the stack starts, and keeps the probe only when it exits with code 0 and prints output. A probe with no line is left out.",
            ]),
        "",
        "Write verify.coverage for the stack of the main app: `run` is a test command that writes a coverage report, and `report` is the repository path of that report. The report must be lcov, Cobertura XML, a Go coverprofile or JaCoCo XML. Factoree reads no other format, such as Clover, HTML or a JSON summary.",
        "- JavaScript and TypeScript: Vitest `--coverage --coverage.reporter=lcov`, Jest `--coverage --coverageReporters=lcov`, or `c8 --reporter=lcovonly`, which write coverage/lcov.info.",
        "- Python: `coverage run -m pytest && coverage xml -o coverage.xml`. Rust: `cargo llvm-cov --lcov --output-path lcov.info`. Go: `go test -coverprofile=coverage.out ./...`.",
        "- .NET: coverlet in Cobertura format. Java and Kotlin: JaCoCo XML, such as target/site/jacoco/jacoco.xml from `mvn test jacoco:report`.",
        "- `report` names one fixed file. When the tool writes into a generated directory, such as a GUID directory of `dotnet test`, the command copies the report to a fixed path.",
        "- The bootstrap installs the coverage tool when the repository lacks it. Never change a repository file to add it.",
        "Factoree runs the coverage command once in its proof and reads the report. It leaves the coverage command out when the command fails, writes no report, or writes a format it does not read.",
        "",
        "Write verify.testReport for the tests of the verify command named `test`: a report that names each test with its result and its time. Factoree reads JUnit XML, TRX and `go test -json`, and no other format.",
        "- When the command `test` from the repository already writes such a report to one fixed path, write only `report`.",
        "- Otherwise write `run`: the same tests as the command `test`, with the reporter flag of the runner. Keep the command `test` as the repository runs it.",
        "- Vitest: `--reporter=junit --outputFile=<path>`. Jest: jest-junit when the repository has it. Node: `node --test --test-reporter=junit --test-reporter-destination=<path>`. Python: `pytest --junitxml=<path>`.",
        "- Go: `go test -json ./... > <path>`. .NET: `dotnet test --logger trx --results-directory <directory>`, then join the TRX files into the fixed path with `cat`.",
        "- Java and Kotlin: Maven Surefire and Gradle write one XML file per class. Join them into the fixed path with `cat`, and delete the files of an earlier run first.",
        "- The command exits with the exit code of the tests: join the reports in a way that keeps it.",
        "- `report` is a path that git ignores, or a path under a build output directory.",
        "Factoree runs the command once in its proof and reads the report. It leaves verify.testReport out when the command fails, or the report is missing, names no test or has another format.",
      ].join("\n"),
    ),
    section(
      "Memory and disk",
      [
        "Rootless Docker in the sandbox runs without cgroups, so a compose `mem_limit` or `deploy.resources` limit has no effect.",
        "A service that takes a share of all memory by default fills any sandbox. Cap each one in `.factoree/compose.yaml` through its own setting: `MSSQL_MEMORY_LIMIT_MB` for SQL Server, `ES_JAVA_OPTS: -Xms512m -Xmx512m` for Elasticsearch and OpenSearch, `JAVA_OPTS_KC_HEAP` or `JAVA_OPTS` for Keycloak, `KAFKA_HEAP_OPTS` for Kafka. Pick the smallest cap the tests pass with.",
        "The file /tmp/factoree-peak holds the peak memory and disk of your sandbox since it started, in MB: `<peak memory> <peak disk> <total memory> <total disk>`. Read it after the bootstrap, the services and each verify command ran.",
        "When the peak memory is above 80% of the total memory, set sandbox.memoryMb to the peak times 1.25, rounded up to a multiple of 512. Do the same for sandbox.diskMb with the disk. Set no sandbox size when the peaks are below 80%.",
        "A test command that runs out of memory exits 137. Lower the parallel test workers of the test runner, as `maxParallelForks` in Gradle, `-T` in Maven or `--maxWorkers` in Jest, before you raise the sandbox size.",
        ...(fields.sandboxFault === undefined || fields.sandboxFault === null
          ? []
          : [
              "",
              "A run of this repository stopped on this sandbox fault, and Factoree started this setup to repair it. Add the service caps or the sandbox size that stop it, and keep every other part that works:",
              "",
              fields.sandboxFault,
            ]),
      ].join("\n"),
    ),
    ...(fields.openSpecFiles === undefined
      ? []
      : [
          section(
            "OpenSpec",
            [
              `Factoree adds these OpenSpec files to the setup pull request itself (Factoree schema ${fields.openSpecFiles.digest.slice(0, 12)}):`,
              ...fields.openSpecFiles.paths.map((path) => `- ${path}`),
              "You must not write any file under openspec/.",
            ].join("\n"),
          ),
        ]),
    section(
      "External APIs",
      [
        "For each external API the app calls, choose one way:",
        "- When the product holds a test secret for it, use the real API: name the secret in secrets.require and map it to the variable the app reads.",
        "- Otherwise, add a fake: a WireMock service in `.factoree/compose.yaml` with mappings under `.factoree/fakes/`, built from the API documentation, with the label `factoree.fake: \"<API name>\"`. Point the app at the fake through its environment.",
        ...((fields.productRepositories ?? []).length === 0
          ? []
          : [
              `- When one of these repositories of the product serves the API, add the label \`factoree.fake.repository: "<owner/repo>"\` beside \`factoree.fake\` on its fake: ${(fields.productRepositories ?? []).join(", ")}. ` +
                "Publish the fake's port on the host, and point the app at that host port, such as http://localhost:4010. When Factoree checks both repositories in one change, it answers that port with the real repository's preview in place of the fake.",
            ]),
        "",
        `The product holds these test secrets: ${fields.testSecretNames.length === 0 ? "none" : fields.testSecretNames.join(", ")}.`,
      ].join("\n"),
    ),
    section(
      "Network",
      `The sandbox reaches only these hosts, the ecosystem host list:\n${list(fields.ecosystemHosts, "None.")}\n\n` +
        "Factoree records the hosts the bootstrap reaches and writes sandbox.allowedDomains itself. " +
        "When a download fails because a host is denied, leave the part out. Factoree reports each denied host itself, so never name a host in your app changes file.\n\n" +
        "Only the bootstrap, the services and the seed reach the ecosystem hosts. The verify commands and the preview reach only sandbox.allowedDomains, so a download they make at run time fails in Factoree's sandbox although it passes in yours. " +
        "A test that starts a container, as Testcontainers does, pulls its image at run time. After you run the tests, run `docker image ls`, and pull every image they pulled in the bootstrap with `docker pull <image>:<tag>`, the Testcontainers Ryuk image included. Set docker to true for them." +
        ((fields.credentialHosts ?? []).length === 0
          ? ""
          : "\n\nThe sandbox also reaches these private hosts, and Factoree adds their credentials to each request outside the sandbox:\n" +
            list(fields.credentialHosts ?? [], "None.") +
            "\n\nRestore private packages and pull private images from them with no login: no `docker login`, no `npm login`, no token. " +
            "Commit no credential entry, such as `_authToken` in `.npmrc` or `<packageSourceCredentials>` in `nuget.config`. A file names the source and nothing more. " +
            "A private git dependency on github.com fetches with no token too.") +
        ((fields.registryMappings ?? []).length === 0
          ? ""
          : "\n\n" +
            registryMappingsBody(fields.registryMappings ?? []) +
            "\nWrite no registry mapping in a file of the repository or of .factoree/. Factoree applies the mappings in every sandbox and never commits them."),
    ),
    section(
      "What you cannot configure",
      `When a part needs a change to the app itself, such as a hard-coded API URL with no environment override, ` +
        `leave that part out and write one line per needed change to ${fields.appChangesPath}. Never change the app. ` +
        "Factoree turns each line into a Linear issue that a coding agent implements, so each line names one change on its own: " +
        "the file, what to change, and what the setup can then configure. For example: " +
        "\"src/Api/TmdbClient.cs hard-codes https://api.themoviedb.org. Read the base URL from TMDB__BaseUrl, so the setup can point it at a fake.\"" +
        (fields.requestedChanges.length === 0
          ? ""
          : "\n\nThese app changes already have an open Linear issue. When the setup still needs one, copy its line exactly as it is here, so Factoree does not create a second issue:\n\n" +
            list(fields.requestedChanges, "None.")),
    ),
    section(
      "Existing configuration",
      fields.existingConfig === null
        ? "The repository has no Factoree configuration yet."
        : `The repository already has this configuration. Keep every part that still works, repair what fails, and add every part it lacks that the repository supports: a test command, the accounts, the fakes:\n\n\`\`\`yaml\n${fields.existingConfig}\n\`\`\``,
    ),
    section(
      "Previous setup",
      fields.previousNotProven.length === 0
        ? "No previous setup of this repository left a part unproven."
        : "The previous setup proposed these parts, and Factoree could not prove them in its fresh sandbox, so they are not in the configuration. Try each again: find the cause in the reason, and fix it from `.factoree/` when you can.\n\n" +
            list(
              fields.previousNotProven.map((part) => `${partName(part)}: ${part.reason ?? "no reason recorded"}`),
              "None.",
            ),
    ),
    section(
      "Rules",
      [
        "You must not change a file outside .factoree/.",
        "You must not put a real credential in the configuration. An account password is a local test value.",
        ownRunRule(fields),
        "Factoree proves the configuration in a fresh sandbox that holds only the repository and your `.factoree/` files. Nothing else you do in this session carries over: no `mise use --global`, no `npm install -g`, no file outside the repository. The bootstrap must install everything the verify commands, the seed and the preview need.",
        "The session stops after 60 minutes. Write the configuration as soon as one part works, and improve it after. Factoree proves what the files hold when the session stops.",
        "A test suite can run for many minutes and print nothing until it ends. Give such a shell command a timeout of up to 30 minutes, or run it in the background with its output in a file and read that file until the command ends.",
        ...(fields.leftOutPath === undefined
          ? []
          : [
              `When the repository holds a stack, an app or a test suite that you leave out of the configuration, write it to ${fields.leftOutPath}: one line \`<stack>: <what you ran> failed: <the error>\`, then the last lines of its output, each indented by two spaces. ` +
                'For example: `dotnet: dotnet restore failed: error NU1301: Unable to load the service index for source https://nuget.pkg.github.com/acme/index.json`. The setup report lists each one under "Not proven, so left out".',
            ]),
      ].join("\n"),
    ),
    section(
      "Repository instructions",
      fields.repositoryInstructions === null
        ? "The repository has no AGENTS.md, CLAUDE.md or CONTRIBUTING.md."
        : `The repository's ${fields.repositoryInstructions.file} follows. It names how the repository builds, tests and runs. Where it conflicts with the rules above, the rules above win: you still write only under .factoree/.\n\n${fields.repositoryInstructions.text}`,
    ),
  ].join("\n");
