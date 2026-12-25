---
title: Ecosystem hosts
description: "The package, toolchain and image hosts that a setup sandbox can reach, by ecosystem, and who can reach them."
generated: true
editUrl: false
sidebar:
  order: 12
---

The ecosystem host list is the same for each install. No setting changes it.

## Who can reach the hosts

| Who | Access |
|---|---|
| The sandbox of a setup run | Each host of the list, and the allowed domains of the product. |
| The bootstrap of a run | Only the hosts that `bootstrap.allowedDomains` in `.factoree/config.yaml` names, and the allowed domains of the product. |
| An agent in a run | None of them, unless **Allowed domains** of the product names the host. |

To give a host that is not on the list, add it to **Allowed domains** on the product page for each repository of the product, or to `sandbox.allowedDomains` in `.factoree/config.yaml` for one repository.

## Hosts

### Node.js and TypeScript

npm, Yarn, pnpm through Corepack, the Node.js downloads and the headers for native modules.

- `registry.npmjs.org`
- `registry.yarnpkg.com`
- `repo.yarnpkg.com`
- `nodejs.org`

### Bun and Deno

Bun, Deno and JSR.

- `bun.sh`
- `deno.land`
- `dl.deno.land`
- `jsr.io`
- `npm.jsr.io`

### Packages that download binaries

Prisma engines, Playwright and Cypress.

- `binaries.prisma.sh`
- `playwright.azureedge.net`
- `playwright.download.prss.microsoft.com`
- `cdn.playwright.dev`
- `download.cypress.io`

### .NET

NuGet and the .NET SDK downloads.

- `api.nuget.org`
- `globalcdn.nuget.org`
- `dot.net`
- `aka.ms`
- `builds.dotnet.microsoft.com`
- `download.visualstudio.microsoft.com`
- `dotnetcli.azureedge.net`
- `dotnetcli.blob.core.windows.net`
- `ci.dot.net`

### Azure Functions

The extension bundles that the Functions host downloads at its start.

- `cdn.functions.azure.com`

### Python

PyPI, uv, Poetry and conda.

- `pypi.org`
- `files.pythonhosted.org`
- `astral.sh`
- `releases.astral.sh`
- `install.python-poetry.org`
- `conda.anaconda.org`
- `repo.anaconda.com`

### Go

The module proxy, the checksum database, the vulnerability database and the toolchain.

- `proxy.golang.org`
- `sum.golang.org`
- `go.dev`
- `golang.org`
- `vuln.go.dev`
- `dl.google.com`

### Rust

crates.io and rustup.

- `crates.io`
- `index.crates.io`
- `static.crates.io`
- `static.rust-lang.org`
- `sh.rustup.rs`

### Java and Kotlin

Maven Central, Gradle with its wrapper and plugin portal, Google Maven for Android, and the JDK downloads.

- `repo.maven.apache.org`
- `repo1.maven.org`
- `plugins.gradle.org`
- `plugins-artifacts.gradle.org`
- `services.gradle.org`
- `downloads.gradle.org`
- `maven.google.com`
- `api.adoptium.net`
- `download.java.net`
- `corretto.aws`
- `cdn.azul.com`
- `download.jetbrains.com`
- `cache-redirector.jetbrains.com`

### Ruby and PHP

RubyGems, the Ruby sources, Packagist and Composer.

- `rubygems.org`
- `index.rubygems.org`
- `cache.ruby-lang.org`
- `repo.packagist.org`
- `getcomposer.org`

### Container images

Docker Hub, GitHub, Microsoft, Quay, Google and Amazon ECR Public.

- `registry-1.docker.io`
- `auth.docker.io`
- `production.cloudflare.docker.com`
- `production.cloudfront.docker.com`
- `ghcr.io`
- `pkg-containers.githubusercontent.com`
- `mcr.microsoft.com`
- `*.data.mcr.microsoft.com`
- `quay.io`
- `*.quay.io`
- `gcr.io`
- `public.ecr.aws`

### GitHub downloads

Release files and raw files, which most toolchain installers use.

- `github.com`
- `codeload.github.com`
- `objects.githubusercontent.com`
- `release-assets.githubusercontent.com`
- `raw.githubusercontent.com`

### mise

The mise tool manager, and the Sigstore trust root with which it verifies a download.

- `mise.jdx.dev`
- `mise-versions.jdx.dev`
- `mise-java.jdx.dev`
- `tuf-repo-cdn.sigstore.dev`
