# The docs site

The source of https://factoree-docs.pages.dev. `docs/specs/docs-site.md` holds the decisions.

- `just docs-dev` serves the site with live reload. `just docs` builds it and checks every link.
- `just docs-shots` takes the screenshots of the Factoree UI again, from invented demo data.
- `just docs-judge` lets fresh agents read the site and mark it.
- `just docs-deploy` deploys the site with the signed-in wrangler.
- `npm run gen` writes the pages of `reference/` that have `generated: true`. Never edit them by hand.

## Pages

| Directory | It answers |
|---|---|
| `overview/` | What is it, and is it for me? |
| `start/` | How do I get from an empty machine to the first pull request? |
| `concepts/run/` | What happens to one issue, stage by stage? |
| `concepts/system/` | What are the parts, and why can I trust the result? |
| `concepts/beyond/` | What does Factoree do outside one run? |
| `guides/` | How do I do this one task? |
| `operate/` | How do I keep an install healthy? |
| `troubleshoot/` | I see this. What does it mean, and what do I do? |
| `reference/` | What is the exact name, default and limit? |

The front matter of a page:

```yaml
title: Rotate the master key          # 2 to 6 words, a task for a guide and a noun for a concept
description: One sentence that says what the reader gets. An agent chooses the page by it.
since: 0.29.0                         # only for a feature that a release after 0.1.0 added
specs: [operations-and-key-rotation]  # the spec slugs of the feature: the title then shows "Preview" by itself
sidebar:
  order: 3
```

## Words

- Simple words, active voice, present tense, one instruction per sentence. No metaphor, no marketing.
- Say "Factoree does X", not "X is done". Say "you" for the reader.
- Start a page with the fact that the reader came for. Do not announce what the page will say.
- Use the domain words of `AGENTS.md` and link a word to `/reference/glossary/` at its first use.
- Name a control as the UI names it, in bold: **Settings > Install**. Name a value as the code names it: `READY_FOR_HUMAN`.
- State each default, limit and unit. Check it in the code, not in a spec: a later spec can have changed it.
- Say what the reader sees when a step works, and what to do when it does not.
- Never name a decision id, a spec section or a source file of Factoree. The reader has no checkout.
- Never use the name, address, workspace or install of a real person. Use `factoree.example.com`.

## Pictures

- `<Shot name="..." alt="..." caption="..." />` shows `src/assets/shots/<name>.png`. Names in `live/` come from a real run in Linear and GitHub.
- Put a picture below the step that it shows. Crop it to the part that matters.
- Use as many as the steps need. A page about something that has no screen has none.
- The alt text says what the picture shows, in at most 155 characters. The text of the page holds each fact that the picture shows.
- A diagram is a Mermaid code block with an `accTitle:` line. Use at most 12 nodes. Say the same facts in the prose beside it.
- A label with a special character needs quotes: `A["Ready (for a human)"]`.

## Components

`Steps`, `Tabs`, `TabItem`, `Aside`, `Card`, `CardGrid`, `LinkCard` and `LinkButton` from `@astrojs/starlight/components`, and `Shot`. The Markdown copy of a page fails the build on any other component: add it to `src/lib/markdown.ts`.
