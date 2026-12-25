// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightImageZoom from "starlight-image-zoom";
import starlightLinksValidator from "starlight-links-validator";
import starlightLlmsTxt from "starlight-llms-txt";
import starlightOpenAPI, { createOpenAPISidebarGroup } from "starlight-openapi";
import { pageIndex } from "./src/lib/pages.mjs";

const site = process.env.DOCS_SITE ?? "https://factoree-docs.pages.dev";
const api = createOpenAPISidebarGroup();
const group = (label, directory, collapsed = false) => ({ label, collapsed, items: [{ autogenerate: { directory } }] });

export default defineConfig({
  site,
  trailingSlash: "always",
  integrations: [
    starlight({
      title: "Factoree",
      description:
        "Factoree is a self-hosted control plane for coding agents. It takes a Linear issue, runs an agent in an isolated sandbox, checks the change itself, and opens a GitHub pull request with the proof.",
      logo: { src: "./src/assets/logo.svg", replacesTitle: false },
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/alternayte/factoree" }],
      editLink: { baseUrl: "https://github.com/alternayte/factoree/edit/main/site/" },
      lastUpdated: false,
      customCss: [
        "@fontsource/geist-sans/400.css",
        "@fontsource/geist-sans/500.css",
        "@fontsource/geist-sans/600.css",
        "@fontsource/geist-mono/400.css",
        "@fontsource/geist-mono/500.css",
        "./src/styles/theme.css",
      ],
      components: {
        PageTitle: "./src/components/PageTitle.astro",
        Hero: "./src/components/Hero.astro",
      },
      sidebar: [
        group("Overview", "overview"),
        group("Get started", "start"),
        {
          label: "How it works",
          items: [
            group("Life of a run", "concepts/run"),
            group("The system", "concepts/system"),
            group("Beyond one run", "concepts/beyond", true),
          ],
        },
        {
          label: "Guides",
          items: [
            group("Work with runs", "guides/work"),
            group("Configure", "guides/configure", true),
            group("Connect", "guides/connect", true),
            group("Background work", "guides/background", true),
          ],
        },
        group("Operate", "operate", true),
        group("Troubleshoot", "troubleshoot", true),
        { label: "Reference", collapsed: true, items: [{ autogenerate: { directory: "reference" } }, api] },
      ],
      plugins: [
        starlightOpenAPI([
          {
            base: "reference/api",
            schema: "../api/openapi.json",
            sidebar: { label: "HTTP API", group: api, collapsed: true, operations: { badges: true, labels: "summary" } },
          },
        ]),
        starlightImageZoom({ showCaptions: true }),
        starlightLlmsTxt({
          projectName: "Factoree",
          description:
            "Factoree is a self-hosted control plane for coding agents: a Temporal worker and an HTTP API with PostgreSQL, a web UI, a Linear app and a GitHub App. It takes a Linear issue, runs a coding agent in an isolated sandbox, checks the change itself and opens a GitHub pull request.",
          details: pageIndex(site),
        }),
        // The validator does not see the pages of starlight-openapi.
        starlightLinksValidator({ exclude: ["/llms.txt", "/llms-full.txt", "/openapi.json", "/reference/api/**"] }),
      ],
    }),
  ],
});
