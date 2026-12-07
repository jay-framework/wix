# Design Log #63 — `/_wix/pages.json` from One Projected Listing

**Status: [Implemented]** (2026-12-07). Related: DL #31 (serve `/_wix/pages.json`), jay DL #175 (sitemap).

## Background

Wix Headless builds `/sitemap.xml` → `/pages-sitemap.xml` from the page inventory our BaaS entry serves at
`GET /_wix/pages.json` (DL #31). The Wix team reported that this endpoint is slow on jay-framework.dev.

## Problem

`streamPagesJson` called `listInstances(route)` for each route. On an empty list cache (a new or recycled BaaS
worker, which is exactly what a rare sitemap fetch hits), `WixDataArtifactStore.queryInstances` therefore:

1. fetched **full items**, including `content` (the rendered cache, ~37 KB each), only to read `params`;
2. ran **one query per route, sequentially**, in pages of 100;
3. queried static routes too, although their URL is the pattern.

Measured against the live collection (version `0.1.0-6f9324cd4593`, 14 routes, 439 pages), from a dev machine:

| Listing                                              | Queries | Payload | Time   |
| ---------------------------------------------------- | ------- | ------- | ------ |
| Per route, full items (before)                       | 16      | 17.4 MB | 9.7 s  |
| One query, `fields('path','params','route')` (after) | 1       | 83 KB   | 0.45 s |

A warm cache was already fast (about 0.3–0.45 s end to end). The list cache is stale-while-revalidate, so only
an empty cache blocks.

## Design

1. **Projection:** every listing query asks only for `path`, `params`, `route`. `content` stays in the DB.
2. **One query** for all instances of the version (`category = instance`, `version`), paged by 1000, Wix Data's
   maximum. Results aren't grouped: each item becomes a URL through its route's pattern.
3. **Static routes come from the manifest**, not from items. Instances of static, unknown, `devOnly` or
   `noIndex` routes are ignored, so each page is listed once, including a static page without a stored item.

```text
manifest.routes ──► static, indexable ─────────────────► /docs, /, …
instances (1 query) ─► route ∈ dynamic, indexable ─────► /docs/plugin/actions, …
```

### Live data shape (checked)

- Each static route also has an item with `params: {}`. Rule 3 ignores it.
- One stray item has neither `route` nor `params` (`pre-rendered/ecosystem/page_8f38f693.cache.json`). It is
  skipped. The per-route listing never saw it, because it queried by route.
- The home route's pattern is `''`, which `buildPagePath` maps to `/`.

## Questions and Answers

1. **Q: Can Wix be pointed at `https://www.jay-framework.dev/_wix/pages.json` instead of the apex domain?**
   A: There's no per-endpoint setting on our side. The apex already answers with a 301 to `www` in about
   0.3–0.5 s, which tells us `www` is the site's primary domain in Wix. So the apex URL is either shorthand in the
   report, or the sitemap service uses the bare connected domain. _Open — ask the Wix team which URL the service
   fetches and whether it follows the 301. (The site's API key can't read the published-URLs API: 403.)_
2. **Q: Keep streaming the response?**
   A: No. The whole listing is in memory before the first byte (one query), so the entry returns
   `JSON.stringify` of the entries. The body is 58 KB for 439 pages.

## Implementation Results

`packages/wix-deploy`:

- `lib/artifact-store.ts`:
  - `LISTING_FIELDS` projection on `queryInstances`.
  - New `listAllInstances()`: one query paged by 1000, with its own SWR cache, invalidated on
    `writeCacheData` and `removeInstance`.
  - Exported helpers: `pagePaths(routes, instances)` (pure), `buildPagePath`, and
    `listPagePaths(manifest, store)`. That last one uses `listAllInstances` on Wix Data and per-route listing on
    other stores, i.e. the filesystem store of a local serve.
- `lib/commands/build-entry.ts`: the generated entry imports `listPagePaths`. The template's `buildUrl` and
  `streamPagesJson` are removed. The handler uses `return await pagesJson(manifest)`, so a listing failure
  reaches the request's `catch`.
- Tests:
  - `test/artifact-store.test.ts` with `test/fixtures/page-inventory/`: static, dynamic, optional, `devOnly`,
    `noIndex`, and unknown-route cases, plus `buildPagePath` cases.
  - `test/build-entry.test.ts`: the entry imports and calls `listPagePaths`, and the generated source is valid
    JavaScript (esbuild transform).

**Tests:** 18/18 pass; `tsc` and `npm run build` (including `validate-plugin`) pass.

**Live verification:** `listPagePaths` with a real `WixDataArtifactStore` on the live collection returned
**439 paths, identical to the served `pages.json`** (no paths missing or extra, no duplicates, the same
58,272-byte body). It took 467 ms cold and 1 ms warm.

### Deviations from the design

- Static items are skipped rather than de-duplicated. The manifest is the source for static routes, so a stored
  item adds nothing.
- `buildPagePath` mirrors the framework's `buildUrlFromManifest`, because `production-server/serve` (what the
  BaaS bundle imports) doesn't export it. Exporting it from `/serve` would be a jay follow-up.
