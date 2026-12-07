# Design Log #61 — wix-deploy: Agent-Discovery Files, Sitemap, and the Platform MCP

**Status: [Design]**. Source: ora scan of `jay-framework.dev` (deployed with `wix-deploy`), 2026-12-07.
Related: jay DL #214 (llms.txt/robots.txt generation), jay DL #257 (markdown representations).

## Problem

1. **The deployed `llms.txt`/`robots.txt` are Wix's, not Jay's.** `sync-txt-files.ts` reads only
   `<projectRoot>/public/{robots,ads,llms}.txt`. Jay *generates* `llms.txt` and `robots.txt` into the
   **build output** (`build-pipeline.ts`, "generate-if-absent"), so a project without hand-written
   `public/` copies (the website) syncs nothing, and Wix serves its defaults. ✅ Verified: the website build
   logs `llms.txt generated` and `robots.txt generated`, and `public/` has neither file.
2. **`/sitemap.xml` is not found** on `www.jay-framework.dev`, although `build-entry.ts` serves
   `/_wix/pages.json` for Wix to build the sitemap from. Wix's default `llms.txt` then links to that
   missing sitemap (`llms-txt-links-resolve` fails). ⚠️ Not verified live: this environment cannot reach
   the site.
3. **Host mismatch**: `.jay` `site.baseUrl` is `https://jay-framework.dev`, but Wix serves
   `https://www.jay-framework.dev`, so every absolute URL (sitemap, canonical, JSON-LD, ARD) goes through a
   redirect. *Resolved on the website (2026-12-07): `baseUrl` is now `https://www.jay-framework.dev`.* The
   deploy-time warning below still prevents the next site from drifting.

## Design

1. `sync-txt-files`: resolve each file from **`public/` first, then the build's frontend dir** (where the
   generator wrote it). Same override semantics: the author's file wins, and the generated one beats Wix's default.
2. Sitemap: reproduce with `curl -sI https://www.jay-framework.dev/sitemap.xml` and
   `curl -s https://www.jay-framework.dev/_wix/pages.json | head`. If `pages.json` is correct and the
   sitemap is still missing, raise it with the Wix Headless team (sitemap generation is theirs). Otherwise
   fix the handler.
3. `deploy`: warn when `site.baseUrl`'s host differs from the deployed site's primary domain.

## Platform findings to forward (the Wix "Site Visitor Assistant" MCP at `/_api/mcp`)

The site has no MCP server of its own. ora scored the platform's server, and these items are Wix
platform work, not ours:

| Check | Finding |
| --- | --- |
| `mcp-tool-naming` | mixed naming conventions across the 10 tools |
| `mcp-instructions` | no `instructions` sent on initialize |
| `mcp-tool-annotations` | 3 of 6 read/write tools lack `readOnlyHint`/`destructiveHint` |
| `mcp-error-handling` | invalid tool call errors lack a structured code/message |
| `mcp-output-schema` | 0 of 10 tools declare an `outputSchema` |
| `registry-branding` | `/.well-known/mcp/server-card.json` has no `icons[]` |
| `mcp-registry-listed` | not listed in the official MCP Registry or Smithery |

## Trade-offs

- Syncing generated files means every deploy overwrites manual edits made in the Wix dashboard. That is
  intended: the repo is the source of truth.
