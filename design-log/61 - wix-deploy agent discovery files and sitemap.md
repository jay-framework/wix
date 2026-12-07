# Design Log #61 — wix-deploy: Agent-Discovery Files, Sitemap, and the Platform MCP

**Status: [Design] — ready for review**. Source: ora scan of `jay-framework.dev` (deployed with `wix-deploy`),
2026-12-07. Live findings below were verified with `curl` the same day.
Related: DL #31 (txt sync + `/_wix/pages.json`), jay DL #175 (sitemap), jay DL #214 (llms.txt/robots.txt
generation), jay DL #257 (markdown representations), website PR #2 (www canonical host).

## Background

The production build writes the agent-discovery files into the build's **frontend dir** (`production-build`,
end of `buildVersion`):

1. copies `<projectRoot>/public/` into `frontend/`;
2. writes `frontend/sitemap.xml` when `site.baseUrl` is set;
3. writes `frontend/robots.txt` **if absent**: `User-agent: *`, `Allow: /`, `Sitemap: <baseUrl>/sitemap.xml`;
4. writes `frontend/llms.txt` **if absent** and `site.name` is set: a page index grouped by section.

So `frontend/` already holds "the author's file if there is one, otherwise the generated one". A pending jay
fix clears the build/version folder before each build, so the frontend dir has no stale files.

Wix Headless intercepts these paths before they reach our BaaS handler:

| Path                                          | Served by           | What we control                                |
| --------------------------------------------- | ------------------- | ---------------------------------------------- |
| `/robots.txt`, `/llms.txt`, `/ads.txt`        | Wix TXT File Server | `sync-txt-files` PUTs content at deploy time   |
| `/sitemap.xml` (index) → `/pages-sitemap.xml` | Wix sitemap service | built from our `GET /_wix/pages.json` (DL #31) |

The local `serve.mjs` serves files from the frontend dir before calling the entry handler, so locally
`/sitemap.xml` returns Jay's file. That isn't how production works.

## Findings

1. **Sitemap: works, but the plain URL serves a cached 404.** ⚠️ Wix platform issue, no code change on our side.

   | Request to `https://www.jay-framework.dev` | Result                                                        |
   | ------------------------------------------ | ------------------------------------------------------------- |
   | `/_wix/pages.json`                         | 200, 439 entries                                              |
   | `/pages-sitemap.xml`                       | 200, 439 URLs (`generatedBy="WIX"`), the same set             |
   | `/sitemap.xml?x=1` (cache miss)            | 200, `sitemapindex` → `pages-sitemap.xml`                     |
   | `/sitemap.xml`, Googlebot User-Agent       | 200                                                           |
   | `/sitemap.xml`, curl/ora User-Agent        | **404**, Wix classic HTML error page, `varnish;desc=miss_hit` |

   The 404 doesn't come from our handler (ours is `text/plain` and carries `x-wix-code-baas-*` headers). Wix's edge
   cache holds a 404 for non-crawler User-Agents. Crawlers get the sitemap. Agents and scanners don't, so
   `llms-txt-links-resolve` fails. Example request ID: `1796644797.909279761625492293`.

2. **`robots.txt` has no `Sitemap:` line.** The live file is the website's own `public/robots.txt`
   (`User-agent: *` / `Allow: /`), synced by the current command. Because an authored file exists, the build
   never generates one. The result is worse than Wix's default, which had a `Sitemap:` directive and blocked a
   few nuisance bots.

3. **`llms.txt` is Wix's default, not Jay's.** `sync-txt-files` reads only `<projectRoot>/public/`, and the
   website has no `public/llms.txt`. So Jay's generated page index (382 lines) never reaches Wix.

4. **Host drift.** `site.baseUrl` is `https://jay-framework.dev`, but Wix serves `https://www.jay-framework.dev`,
   so every absolute URL (sitemap, canonical, JSON-LD, ARD, llms.txt links) goes through a 301. Website PR #2
   (open) moves `baseUrl` to `www`. Nothing stops the next site from drifting.

## Questions and Answers

1. **Q: Does Wix still read `/_wix/pages.json`?**
   A: Yes. `pages-sitemap.xml` has exactly the 439 URLs `pages.json` lists. Keep it, and don't add a
   `/sitemap.xml` route to the entry.
2. **Q: Syncing Jay's `llms.txt` replaces Wix's default, which links the sitemap and the Site MCP endpoint
   (`/_api/mcp`). Jay's file links neither. Do we keep them?**
   A: Proposed: when the file is **generated** (no `public/llms.txt`), `wix-deploy` appends a short Wix
   section (Issue A). An authored file is synced unchanged. Wix-specific content belongs in `wix-deploy`, not in
   the framework generator.
3. **Q: An authored `robots.txt` without a `Sitemap:` line. Fix it, or flag it?**
   A: Flag it. `sync-txt-files` warns and never edits an authored file. The website deletes its
   `public/robots.txt` and gets Jay's generated one (Issue B).
4. **Q: Where does the site's primary domain come from (for the host-drift warning)?** `deployBaas` returns
   only the BaaS `releaseUrl`.
   A: _open — need the Wix API that returns the site's primary URL._
5. **Q: `sync-txt-files` hard-codes `subdomain: 'www'`. Should it come from `site.baseUrl`?**
   A: _open — depends on how the TXT File Server maps subdomains for apex-domain sites._
6. **Q: Who reports the platform items (the sitemap cache 404 and the MCP findings) to Wix, and where is it tracked?**
   A: _open — name an owner and link the ticket before closing this DL._

## Issue A — Sync txt files from the build output

**Design.** `sync-txt-files` reads each file from `ctx.build.frontend` instead of `<projectRoot>/public/`.
Because the build has already merged `public/` into it, the rules are:

| `public/<file>` | `frontend/<file>` | Synced content                                    |
| --------------- | ----------------- | ------------------------------------------------- |
| present         | copy of it        | the author's file, unchanged                      |
| absent          | generated by Jay  | Jay's file (`llms.txt`: plus the Wix section, Q2) |
| absent          | absent            | nothing, so Wix's default stays (e.g. `ads.txt`)  |

The Wix section appended to a generated `llms.txt` (`<base>` = `site.baseUrl` without a trailing slash):

```markdown
## Sitemap

- [Sitemap](<base>/sitemap.xml)

## AI Agent Access

This site runs on Wix and exposes a Model Context Protocol (MCP) endpoint for AI agents.

- [Site MCP Endpoint](<base>/\_api/mcp)
- [Wix Site MCP docs](https://dev.wix.com/docs/develop-websites/articles/get-started/about-the-wix-site-mcp)
```

Details:

- If the frontend dir doesn't exist, log `Run build:production first` and sync nothing, the same as `deploy`.
- Skip the append if `site.baseUrl` isn't set (the framework generator also needs it for absolute links).
- Update the command doc comment and the skip message (`not in public/` → `not in build output`).
- Per-file log: `llms.txt (generated + Wix section)`, `robots.txt (authored)`, and so on, so the deploy log shows
  what replaced Wix's defaults.

✅ / ❌

```text
✅ public/llms.txt absent  → frontend/llms.txt (generated) + Wix section → PUT
✅ public/llms.txt present → frontend/llms.txt (author's copy)            → PUT unchanged
❌ reading <projectRoot>/public/ only → generated files never reach Wix (today)
```

## Issue B — robots.txt without a `Sitemap:` directive

**Design.**

1. **`wix-deploy`:** when the synced `robots.txt` is authored (from `public/`), has no `Sitemap:` line, and
   `site.baseUrl` is set, warn through the top-level `ctx.warn` (`prefixCtx` silences sub-command warnings):

   ```text
   [deploy] robots.txt (from public/) has no Sitemap: directive; crawlers won't find <base>/sitemap.xml.
            Add "Sitemap: <base>/sitemap.xml" or delete public/robots.txt to use Jay's generated file.
   ```

   The file is synced unchanged. We never edit an authored file.

2. **Website:** delete `public/robots.txt`. Its content is what Jay generates anyway, minus the `Sitemap:`
   line. Issue A then syncs the generated file. This lands after website PR #2, so the `Sitemap:` URL uses the
   `www` host.

## Host-drift warning

After a successful deploy, compare `new URL(site.baseUrl).host` with the site's primary domain (Q4) and warn
on mismatch through the top-level `ctx.warn`. The warning is non-fatal. If the lookup fails, skip the check
silently.

## Implementation Plan

**Phase 1 — wix-deploy (one PR): Issues A and B**

1. `sync-txt-files.ts`: read from `ctx.build.frontend`; tell authored and generated files apart by checking
   for `public/<file>`; append the Wix section to a generated `llms.txt`; add the robots `Sitemap:` check.
   Return the check as a `warnings` array next to `errors`, so `deploy.ts` prints it with `ctx.warn`.
2. Tests in `test/sync-txt-files.test.ts`, with a stub `WixClientService` that records the PUT bodies.
   Fixtures go in `test/fixtures/sync-txt-files/<case>/` (`public/`, `frontend/`, `expected-requests.json`),
   compared with `toEqual`:
   - `generated/`: generated `llms.txt` + `robots.txt`, no `public/` → both synced, Wix section appended once;
   - `authored/`: author `llms.txt`, `ads.txt`, and a `robots.txt` without `Sitemap:` → synced unchanged, one
     warning;
   - `no-base-url/`: generated `llms.txt`, no `site.baseUrl` → synced without the section;
   - `no-build/`: no frontend dir → nothing synced, clear message.

**Phase 2 — website:** merge PR #2 (`www` baseUrl), delete `public/robots.txt`, upgrade `wix-deploy`, redeploy.

**Phase 3 — host-drift warning** in `deploy.ts`, after Q4 is answered, with a unit test for the host comparison.

**Phase 4 — platform report (Q6), no code:** the sitemap cache 404 (Finding 1) and the MCP findings below.

## Verification

After Phase 2:

```bash
curl -s https://www.jay-framework.dev/robots.txt              # User-agent / Allow / Sitemap: https://www.jay-framework.dev/sitemap.xml
curl -s https://www.jay-framework.dev/llms.txt | head -5      # "# Jay Framework" — Jay's page index
curl -s https://www.jay-framework.dev/llms.txt | tail -12     # Wix section: sitemap + /_api/mcp links
curl -s -o /dev/null -w '%{http_code}\n' -A Googlebot/2.1 https://www.jay-framework.dev/sitemap.xml  # 200
```

Re-run the ora scan. The robots and llms.txt checks should pass. `llms-txt-links-resolve` keeps failing on
`/sitemap.xml` until Wix fixes the cached 404 (Phase 4). Expect that failure, since the fix is outside this DL.

## Platform findings to forward (the Wix "Site Visitor Assistant" MCP at `/_api/mcp`)

The site has no MCP server of its own. ora scored the platform's server, and these items are Wix platform work,
not ours. Counts are as ora reported them.

| Check                  | Finding                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `mcp-tool-naming`      | mixed naming conventions across the 10 tools                                        |
| `mcp-instructions`     | no `instructions` sent on initialize                                                |
| `mcp-tool-annotations` | 3 of the 6 tools ora classified as read/write lack `readOnlyHint`/`destructiveHint` |
| `mcp-error-handling`   | invalid tool call errors lack a structured code/message                             |
| `mcp-output-schema`    | 0 of 10 tools declare an `outputSchema`                                             |
| `registry-branding`    | `/.well-known/mcp/server-card.json` has no `icons[]`                                |
| `mcp-registry-listed`  | not listed in the official MCP Registry or Smithery                                 |

## Trade-offs

- **Jay's files replace Wix's defaults.** Wix's `llms.txt` listed every Site MCP tool. Ours lists the site's
  pages and links the endpoint, but not the tool catalogue: agents get the tools from `tools/list`. Wix's
  `robots.txt` blocked PetalBot, dotbot and AhrefsBot. Jay's generated file doesn't, and authors who want that
  write `public/robots.txt`. Edits made in the Wix dashboard are overwritten on every deploy, because the repo
  is the source of truth. This goes in the changelog.
- **Augment generated files, never authored ones.** Appending the Wix section only to a generated `llms.txt`
  keeps authors in full control of their file. The cost is that an author who wants the MCP link has to write it.
- **Warn, don't fix, on robots.txt.** Adding a `Sitemap:` line to an author's file would be convenient, but it
  would make the deployed file differ from the repo without anyone seeing it.
