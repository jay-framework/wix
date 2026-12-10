# 70 - CDN Content Types for Well-Known Files

## Background

Jay's production server sets the RFC 9727 media type on `/.well-known/api-catalog` since
v0.26.9 (Jay DL #256), and `text/markdown` / `application/gzip` for agent-skill files (Jay DL #217),
in `fetchStaticFile()`.

## Problem

`https://www.jay-framework.dev/.well-known/api-catalog` returned `application/octet-stream`.
So did `/.well-known/agent-skills/jay/SKILL.md` and `jay.tar.gz`.

The installed `production-server` is 0.26.9 and contains `rfc9727`, so the version is not the cause.
On Wix BaaS, nothing reaches `fetchStaticFile`:

- `deploy-baas` uploads `frontend/` to the **Wix static CDN** as `staticFilesMetadata`. Each entry
  carries a `contentType`, and the CDN serves exactly that type (checked live: `.css` → `text/css`).
- `getMimeType()` in `deploy-baas.ts` mapped only 7 extensions (js/mjs/json/html/css/yaml/yml).
  Everything else, including png/svg/txt, was declared as `application/octet-stream`.
- The generated BaaS `entry.mjs` handles pages and actions only. Static paths never reach it.

The files themselves are present (all three return 200). `collectFiles` keeps dot-directories.
CORS is already open: the CDN adds `Access-Control-Allow-Origin: *`.

## Design

`lib/static-content-type.ts`: `staticContentType(sitePath)` mirrors Jay's `MIME_TYPES` plus the
exact-path `api-catalog` rule. Jay doesn't export these, so they are copied. (Superseded, see
Implementation Results.)

- `deploy-baas` declares `staticContentType('/' + relativePath)` for every CDN file.
- The local test server `dist/serve.mjs` embeds the same map and the api-catalog rule, and adds CORS
  on `/.well-known/*`, so local runs match the CDN.

## Trade-offs

- ~~The map is copied from Jay and can drift.~~ Resolved: Jay exports `staticContentType` (0.26.10).
- Content type is fixed when the file is uploaded, so the fix takes effect only after a redeploy.

## Verification

```bash
curl -sI https://www.jay-framework.dev/.well-known/api-catalog | grep -iE 'content-type|access-control'
curl -sI https://www.jay-framework.dev/.well-known/agent-skills/jay/SKILL.md | grep -i content-type
curl -sI https://www.jay-framework.dev/.well-known/agent-skills/jay/jay.tar.gz | grep -i content-type
```

## Implementation Results

### Deviation: use Jay's export (production-server 0.26.10)

The first version copied Jay's map into `lib/static-content-type.ts`. Jay now exports
`staticContentType(pathname)` from `@jay-framework/production-server/serve` (0.26.10), so the copy is gone:

- `deploy-baas` imports `staticContentType` from `production-server/serve`.
- The generated `entry.mjs` already bundles `production-server`, so it re-exports
  `staticContentType`. `dist/serve.mjs` calls `entry.staticContentType(pathname)` and adds CORS on
  `/.well-known/*`. No separate module resolution is needed from the standalone script.
- Jay's map has no `.mjs`/`.yaml` entries and does not lowercase extensions. The old copy did.
  Vite frontend output is `.js`, so this has no effect in practice.

Tests: `test/deploy-baas.test.ts` (fixture `test/fixtures/cdn-content-types/`, including a
`.well-known` dot-directory) plus serve/entry tests in `build-entry.test.ts`. 63/63 passing; build
and type check clean.

- Pending: redeploy jay-framework.dev and run the verification above.
