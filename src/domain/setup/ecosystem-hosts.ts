/**
 * docs/specs/repository-setup-and-services.md. The ecosystem host list: the package, toolchain and
 * image hosts a setup sandbox can reach, so a setup agent can install a stack before anyone knows
 * which hosts the repository needs. It is fixed here and the same for every install, so nobody
 * writes an allow list by hand. A new ecosystem is a Factoree release.
 *
 * A general API or object store, such as api.github.com or storage.googleapis.com, stays out: any
 * account can write there, so it is an exfiltration path. A repository that needs one gets it
 * through the product allow list, which the setup report offers for each denied host.
 */
export interface EcosystemHostGroup {
  name: string;
  /** What the hosts serve, as the reference page shows it. */
  covers: string;
  hosts: readonly string[];
}

export const ECOSYSTEM_HOST_GROUPS: readonly EcosystemHostGroup[] = [
  {
    name: "Node.js and TypeScript",
    covers: "npm, Yarn, pnpm through Corepack, the Node.js downloads and the headers for native modules.",
    hosts: [
      "registry.npmjs.org",
      "registry.yarnpkg.com",
      "repo.yarnpkg.com",
      "nodejs.org",
    ],
  },
  {
    name: "Bun and Deno",
    covers: "Bun, Deno and JSR.",
    hosts: [
      "bun.sh",
      "deno.land",
      "dl.deno.land",
      "jsr.io",
      "npm.jsr.io",
    ],
  },
  {
    name: "Packages that download binaries",
    covers: "Prisma engines, Playwright and Cypress.",
    hosts: [
      "binaries.prisma.sh",
      "playwright.azureedge.net",
      "playwright.download.prss.microsoft.com",
      "cdn.playwright.dev",
      "download.cypress.io",
    ],
  },
  {
    name: ".NET",
    covers: "NuGet and the .NET SDK downloads.",
    hosts: [
      "api.nuget.org",
      "globalcdn.nuget.org",
      "dot.net",
      "aka.ms",
      "builds.dotnet.microsoft.com",
      "download.visualstudio.microsoft.com",
      "dotnetcli.azureedge.net",
      "dotnetcli.blob.core.windows.net",
      "ci.dot.net",
    ],
  },
  {
    name: "Azure Functions",
    covers: "The extension bundles that the Functions host downloads at its start.",
    hosts: [
      "cdn.functions.azure.com",
    ],
  },
  // The uv installer script on astral.sh downloads from releases.astral.sh.
  {
    name: "Python",
    covers: "PyPI, uv, Poetry and conda.",
    hosts: [
      "pypi.org",
      "files.pythonhosted.org",
      "astral.sh",
      "releases.astral.sh",
      "install.python-poetry.org",
      "conda.anaconda.org",
      "repo.anaconda.com",
    ],
  },
  {
    name: "Go",
    covers: "The module proxy, the checksum database, the vulnerability database and the toolchain.",
    hosts: [
      "proxy.golang.org",
      "sum.golang.org",
      "go.dev",
      "golang.org",
      "vuln.go.dev",
      "dl.google.com",
    ],
  },
  {
    name: "Rust",
    covers: "crates.io and rustup.",
    hosts: [
      "crates.io",
      "index.crates.io",
      "static.crates.io",
      "static.rust-lang.org",
      "sh.rustup.rs",
    ],
  },
  {
    name: "Java and Kotlin",
    covers: "Maven Central, Gradle with its wrapper and plugin portal, Google Maven for Android, and the JDK downloads.",
    hosts: [
      "repo.maven.apache.org",
      "repo1.maven.org",
      "plugins.gradle.org",
      "plugins-artifacts.gradle.org",
      "services.gradle.org",
      "downloads.gradle.org",
      "maven.google.com",
      "api.adoptium.net",
      "download.java.net",
      "corretto.aws",
      "cdn.azul.com",
      "download.jetbrains.com",
      "cache-redirector.jetbrains.com",
    ],
  },
  {
    name: "Ruby and PHP",
    covers: "RubyGems, the Ruby sources, Packagist and Composer.",
    hosts: [
      "rubygems.org",
      "index.rubygems.org",
      "cache.ruby-lang.org",
      "repo.packagist.org",
      "getcomposer.org",
    ],
  },
  {
    name: "Container images",
    covers: "Docker Hub, GitHub, Microsoft, Quay, Google and Amazon ECR Public.",
    hosts: [
      "registry-1.docker.io",
      "auth.docker.io",
      "production.cloudflare.docker.com",
      "production.cloudfront.docker.com",
      "ghcr.io",
      "pkg-containers.githubusercontent.com",
      "mcr.microsoft.com",
      "*.data.mcr.microsoft.com",
      "quay.io",
      "*.quay.io",
      "gcr.io",
      "public.ecr.aws",
    ],
  },
  {
    name: "GitHub downloads",
    covers: "Release files and raw files, which most toolchain installers use.",
    hosts: [
      "github.com",
      "codeload.github.com",
      "objects.githubusercontent.com",
      "release-assets.githubusercontent.com",
      "raw.githubusercontent.com",
    ],
  },
  // mise verifies the GitHub artifact attestation of an aqua tool, such as uv, against the Sigstore
  // trust root, and refuses the install when it cannot load that root.
  {
    name: "mise",
    covers: "The mise tool manager, and the Sigstore trust root with which it verifies a download.",
    hosts: [
      "mise.jdx.dev",
      "mise-versions.jdx.dev",
      "mise-java.jdx.dev",
      "tuf-repo-cdn.sigstore.dev",
    ],
  },
];

export const ECOSYSTEM_HOSTS: readonly string[] = ECOSYSTEM_HOST_GROUPS.flatMap((group) => group.hosts);
