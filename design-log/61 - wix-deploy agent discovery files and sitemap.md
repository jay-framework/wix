# Design Log #61 — wix-deploy: Agent-Discovery Files, Sitemap, and the Platform MCP

**Status: [Design] — ready for review**. Source: ora scan of `jay-framework.dev` (deployed with `wix-deploy`), 2026-12-07.
Related: DL #31 (txt sync + `/_wix/pages.json`), jay DL #175 (sitemap), jay DL #214 (llms.txt/robots.txt generation),
jay DL #257 (markdown representations).

## Background

The production build writes the agent-discovery files into the build's **frontend dir**
(`production-build`, end of `buildVersion`):

1. copies `<projectRoot>/public/` into `frontend/`;
2. writes `frontend/sitemap.xml` when `site.baseUrl` is set;
3. writes `frontend/robots.txt` if absent (always includes `Sitemap: <baseUrl>/sitemap.xml`);
4. writes `frontend/llms.txt` if absent and `site.name` is set.

So `frontend/` already holds "the author's file if there is one, otherwise the generated one". A pending jay fix
clears the build/version folder before each build, so the frontend dir never holds stale files.

On Wix Headless, `/robots.txt`, `/llms.txt`, `/ads.txt` and `/sitemap.xml` are intercepted before they reach
our BaaS handler:

- the txt files come from Wix's TXT File Server, which `sync-txt-files` writes to at deploy time;
- `/sitemap.xml` is served by a Wix service that **fetches our site's `/sitemap.xml`**.

DL #31 assumed Wix builds the sitemap from `/_wix/pages.json`. That is not how the platform works.

## Problem

1. **The deployed `llms.txt`/`robots.txt` are Wix's, not Jay's.** `sync-txt-files.ts` reads only
   `<projectRoot>/public/`, so generated files never reach the TXT File Server. ✅ Verified: the website build
   logs `llms.txt generated` and `robots.txt generated`, and `public/` has neither file.
2. **`/sitemap.xml` is not found.** The Wix sitemap service calls our `/sitemap.xml`, but the BaaS entry
   (`build-entry.ts` `handler`) has no route for it. The request falls through to `resolveRequest`, which
   returns `notFound` (404). The build's `frontend/sitemap.xml` is uploaded to the CDN, but the handler doesn't
   serve it. Wix's default `llms.txt` links to the missing sitemap (`llms-txt-links-resolve` fails).
3. **Host drift**: `site.baseUrl` was `https://jay-framework.dev` while Wix serves `https://www.jay-framework.dev`,
   so every absolute URL (sitemap, canonical, JSON-LD, ARD) went through a redirect. _Fixed on the website
   (2026-12-07): `baseUrl` is now `https://www.jay-framework.dev`._ Nothing stops the next site from drifting.

Problems 1 and 2 are coupled: syncing Jay's `robots.txt` (fix 1) publishes `Sitemap: <baseUrl>/sitemap.xml`,
which returns 404 until fix 2 ships. **They ship together.**

```mermaid
sequenceDiagram
    participant C as Crawler / agent
    participant W as Wix Headless
    participant S as Wix sitemap service
    participant B as BaaS entry (ours)
    C->>W: GET /sitemap.xml
    W->>S: intercept
    S->>B: GET /sitemap.xml
    B-->>S: today 404 → after fix: sitemap XML
    S-->>C: sitemap
```

## Questions and Answers

1. **Q: Is `/_wix/pages.json` still read by any Wix service?** If not, it is dead code and should be removed
   along with the DL #31 rationale.
   A: _open — confirm with Wix Headless. Keep it until confirmed._
2. **Q: Which `baseUrl` does the runtime sitemap use for `<loc>`?** The route manifest has no `baseUrl` field.
   Options: (a) build-entry reads `site.baseUrl` from the `.jay` config and inlines it as a constant next to
   `STATIC_BASE_URL`; (b) jay adds `site.baseUrl` to the route manifest.
   A: _proposed (a): no framework change. (b) is the cleaner long-term choice; it can follow later._
3. **Q: Generate the sitemap at request time, or serve the build's `frontend/sitemap.xml`?**
   A: Request time, from the manifest + artifact store, like `streamPagesJson`. Instances added after the build
   (TTL-refreshed listings, DL #36) then appear without a redeploy, and the BaaS worker needs no access to the
   frontend files.
4. **Q: Where does the deployed site's primary domain come from (for the host-drift warning)?**
   `deployBaas` returns only the BaaS `releaseUrl`, which is not the site's domain.
   A: _open — need the Wix API that returns the site's primary URL (Site Properties / site URLs)._
5. **Q: `sync-txt-files` hard-codes `subdomain: 'www'`. Should it come from `site.baseUrl`?**
   A: _open — depends on how the TXT File Server maps subdomains for apex-domain sites. If the mapping is
   simple, derive it from the baseUrl host; otherwise keep `www` and rely on the host-drift warning._
6. **Q: Who owns forwarding the platform MCP findings?**
   A: _open — name an owner and link the ticket before closing this DL._

## Design

### 1. Serve `/sitemap.xml` from the BaaS entry

In the generated entry handler, next to the `/_wix/pages.json` route:

```js
if (url.pathname === '/sitemap.xml') return streamSitemapXml(manifest);
```

`streamSitemapXml` reuses the walk `streamPagesJson` already does (routes × `artifacts.listInstances`, skip
`devOnly`/`noIndex`, static routes with no instances emit their pattern). Each path is emitted as
`<url><loc>${SITE_BASE_URL}${path}</loc></url>`, with XML escaping, and the response has
`Content-Type: application/xml`. Refactor the shared walk into an `async function* listPagePaths(manifest)` so
both routes use it.

`SITE_BASE_URL` is inlined by build-entry from `site.baseUrl` (Q2). If `site.baseUrl` is missing, build-entry
warns and the route returns 404, matching the framework, which skips the sitemap without a baseUrl.

### 2. `sync-txt-files` reads the build's frontend dir

Read each file from `ctx.build.frontend` instead of `<projectRoot>/public/`. The build already merged
`public/` into it, so the semantics stay the same: the author's file wins, the generated file beats Wix's
default, and a missing file leaves Wix's default. This covers `ads.txt` too (copied from `public/`).

- Update the command doc comment and the log text (`not in public/` → `not in build output`).
- If the frontend dir doesn't exist, log `Run build:production first` and skip, the same as `deploy`.

### 3. Host-drift warning in `deploy`

After a successful deploy, compare `new URL(site.baseUrl).host` with the site's primary domain (Q4). On
mismatch:

```
[deploy] site.baseUrl host (jay-framework.dev) differs from the site's primary domain (www.jay-framework.dev);
         sitemap, canonical and JSON-LD URLs will redirect.
```

It goes through the top-level `ctx.warn`: `prefixCtx` silences `warn` for sub-commands. The warning is
non-fatal. If the domain lookup fails, skip the check silently.

## Implementation Plan

**Phase 1 — sitemap + txt sync (one release, because of the coupling above)**

1. `build-entry.ts`: extract `listPagePaths`, add `streamSitemapXml` and the `/sitemap.xml` route, and inline
   `SITE_BASE_URL`.
2. `sync-txt-files.ts`: read from `ctx.build.frontend`.
3. Tests (fixtures under `test/fixtures/`):
   - `sitemap/`: manifest + instances → `expected-sitemap.xml` (`toEqual`); covers `noIndex`, `devOnly`,
     a static route, a dynamic route with no instances, and XML escaping.
   - `sync-txt-files/`: a frontend dir with generated `llms.txt`/`robots.txt` and no `public/` → both synced;
     an author `ads.txt` → synced; no frontend dir → nothing synced, clear message.

**Phase 2 — host-drift warning** (after Q4 is answered)

4. `deploy.ts`: look up the primary domain and warn on mismatch, with a unit test for the host comparison.

**Phase 3 — platform findings**: forward the table below (Q6). No code.

## Verification

After deploying the website with Phase 1:

```bash
curl -sI https://www.jay-framework.dev/sitemap.xml          # 200, application/xml
curl -s  https://www.jay-framework.dev/sitemap.xml | head   # <loc>https://www.jay-framework.dev/...
curl -s  https://www.jay-framework.dev/robots.txt           # Jay's: Allow: / + Sitemap: line
curl -s  https://www.jay-framework.dev/llms.txt | head      # Jay's generated llms.txt, not Wix's
```

Re-run the ora scan: the sitemap check and `llms-txt-links-resolve` pass.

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

- **Generated txt files now overwrite Wix's.** A site that relied on Wix's defaults, or edited these files in
  the Wix dashboard, gets Jay's versions on its next deploy. That is intended, because the repo is the source of
  truth. It goes in the changelog, and the deploy log already names each synced file.
- **Request-time sitemap vs. the build file.** Generating at request time costs a manifest walk per sitemap
  fetch. Wix's service fetches it rarely, and `listInstances` is TTL-cached. In exchange, the sitemap stays
  current without a redeploy.
- **`SITE_BASE_URL` inlined at bundle time.** Changing `site.baseUrl` needs a rebuild and redeploy. That is the
  same as every other absolute URL the build emits.
