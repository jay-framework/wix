# 75 - wix-deploy: Export the Building Blocks of deploy-baas and deploy

**Status:** [Implemented] — approved (owner, 2026-12-26); live deploy (Verification 9) done 2026-12-27
**Package:** `@jay-framework/wix-deploy`
**Builds on:** DL #22 (pipeline), DL #32 (`./tools`), DL #70 (CDN content types), DL #72 D8 (publish credentials)

Claims: ✅ verified in this repo's code · ⚠️ assumed · ♻️ inherited. Line numbers are at `edb896f`.

## Decisions for the Implementer (TL;DR)

Settled by the owner:

| #   | Decision                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | `./tools` additionally exports: the static-file metadata builder (`[{path, hash, contentType, size}]`, exactly what `createAppDeployment` is sent today), the upload of those files to given upload URLs, the backend files for complete (Q4), `getDeployVersion`, and `syncTxtFiles`. `buildEntry` and `uploadBackend` stay as they are. |
| D2  | `deployBaas` and `deploy` run on the same functions: same order, same output, same CLI-login auth for the manage.wix.com calls. **Two behavior changes:** D4 and D6.                                                                                                                                                                      |
| D3  | No new configuration and no environment detection. `wix-manage-api.ts` stays internal to `deploy-baas`; the new exports never call manage.wix.com.                                                                                                                                                                                        |
| D4  | Each static upload request is tried up to 3 times (2 retries). If one still fails, the deploy **fails before complete**, so nothing is released (Q3).                                                                                                                                                                                     |
| D5  | Static files come from the build's frontend dir (`ctx.build.frontend`, `build/v*/frontend`), never from `dist/` (Q1). `dist/`, with `entry.mjs`, is sent as `files` at complete (Q2).                                                                                                                                                     |
| D6  | Only the `KUBERNETES` cloud provider is supported. Any other provider fails the deploy before uploading; the untested bucket upload is removed (Q5).                                                                                                                                                                                      |

Constraints that are easy to miss:

- `dist/` holds `config/.wix.yaml` with the site's API key or app secret, so it must never be listed as static files.
- Before D4 the upload had no retries, and a failed upload did not fail the deploy: a site could be released with files missing from the CDN.
- `deploy --dryRun` never calls `deployBaas`, so it cannot prove the refactor. The proof is a recorded run of the `deployBaas` handler (Verification 3).

## Background

`deploy-baas` does two kinds of work in one handler: local work (read files, hash, upload to the URLs it is given) and calls to manage.wix.com signed with the developer's Wix CLI login.

A managed publish environment has no Wix CLI login. There, a trusted service signs the four release calls (create deployment, complete, components override, release), and the machine only bundles and uploads.

## Problem

The local work is not reachable without the CLI login: `deployBaas` reads `~/.wix/auth/account.json` before it collects any file (✅ `deploy-baas.ts:88-92`), and even its dry run needs it. A managed environment would have to copy the hashing, content types and both upload protocols, and the copy would drift.

## Prior Art / Adjacent Mechanisms

| Mechanism                                               | Does it solve this?                                                                                                                                                                                                     |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buildEntry`, `uploadBackend` in `./tools`              | Yes, for their steps ✅ `tools.ts:12-13`. Both use `config/.wix.yaml`, not the CLI login (♻️ DL #68 table).                                                                                                             |
| `collectFiles` (`deploy-baas.ts:43`)                    | Already the metadata builder, exported from its module for DL #70's test but not from `./tools`.                                                                                                                        |
| `getDeployVersion` (`constants.ts`), `syncTxtFiles`     | Already separate and used by `deploy` ✅ `deploy.ts:52,85`. Only the export is missing.                                                                                                                                 |
| `staticContentType` (`production-server/serve`, DL #70) | The one source of content types. The builder keeps using it.                                                                                                                                                            |
| DL #72 D8                                               | Unchanged, and it applies to a managed environment too: `buildEntry` refuses to bundle unless `config/.wix.yaml` has `appStrategy` or `apiKeyStrategy` ✅ `publish-credentials.ts`. This DL removes only the CLI login. |
| DL #32                                                  | These are tools-time functions, so they belong on `./tools`, never on `.`.                                                                                                                                              |

**Null hypothesis:** import `collectFiles` and the rest from existing entries. Not possible: `package.json` `exports` has only `.`, `./artifact-store` and `./tools`, and the upload is inline in the handler (✅ `deploy-baas.ts:166-221`). Validation or documentation cannot replace an export.

## Questions and Answers

1. **Q: which directory do the static files come from?** The request said `dist/`, and also "exactly what `createAppDeployment` is sent today". These differ:
   - Today `staticFilesMetadata` is built from `ctx.build.frontend` only ✅ `deploy-baas.ts:136,152-159`, since the first version of the command (✅ `0fb9190`).
   - `dist/` goes only into `files` at complete, base64 encoded ✅ `deploy-baas.ts:137,224-235`.
   - Listing `dist/` would upload `dist/config/.wix.yaml` (✅ copied by `build-entry.ts:130-165`) to the static CDN. ⚠️ CDN files are presumably public, which would publish the site's credentials.

   **A (owner, 2026-12-26):** use `ctx.build.frontend`, as `wix:deploy` does. → D5.

   **Checked:** the Jay production build copies the project's `public/` into the frontend dir (✅ Jay repo, `production-build/lib/builder/build-pipeline.ts:735-738`). Nothing copies `dist/` there: `build-entry` creates `dist/` in the project root after the build ✅ `build-entry.ts:535`. So the frontend dir contains neither `entry.mjs` nor the credentials.

2. **Q: does `createAppDeployment` require `entry.mjs` among the static files?** The request stated it as a fact, but the current command never lists it there.

   **A (owner, 2026-12-26):** `entry.mjs` probably goes elsewhere, through the BaaS API; check. **Checked:** yes. `collectFiles(dist/)` → `backendFiles` → `appDeployment.files` in the complete call ✅ `deploy-baas.ts:137,224-235`, `wix-manage-api.ts:106-123`. Deployments made this way work (♻️ DL #22 "Validated On", DL #69 deployed check). The claimed requirement is **dropped from the contract**.

3. **Q: retries.** The request said "retries as today", but there are none ✅: each request is tried once, a non-2xx is only logged, and the deploy goes on to complete and release. A network error throws.

   **A (owner, 2026-12-26):** add retries (2), and fail completely if they all fail. → D4. It applies to `deployBaas` too, so the two paths stay the same.

4. **Q: the backend files for complete.** The mapping to `files: [{path, content}]` (no leading `/`, base64) is inline in `deployBaas` ✅ `deploy-baas.ts:224-227`, so a consumer would copy it.

   **A (owner, 2026-12-26):** aren't backend files bundled into `entry.mjs`? If so, build it just the same and make it available for the environment to upload. → `buildEntry` builds it, `toBackendFiles` prepares it.

   **Checked:** the backend _code_ (server elements, plugins, actions) is bundled into `entry.mjs`, but `entry.mjs` is not enough alone. All of `dist/` is sent, as today:

   | In `dist/`                                   | Used at run time                                                                       |
   | -------------------------------------------- | -------------------------------------------------------------------------------------- |
   | `entry.mjs`                                  | the server                                                                             |
   | `route-manifest.json`, `build-metadata.json` | eager files, read from the entry's directory ✅ `build-entry.ts` (`distDir: entryDir`) |
   | `config/*.yaml`                              | plugin configuration and the Wix credential                                            |
   | `entry.meta.json`                            | not used (esbuild metafile); still sent, as today                                      |

   The remaining backend files (page parts, instance caches) go to the data collection through `uploadBackend`. There is no separate upload for `dist/`: it travels inside the signed complete call.

5. **Q: fix the Cloudflare upload?** For deployments that are not `KUBERNETES`, the current code differs from the documented protocol ([Cloudflare static assets upload](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/static-assets/#2-upload-file-contents)) in two ways:

   |                                      | Documented                                                                                        | `deployBaas` today                                   |
   | ------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
   | Multipart part content               | base64                                                                                            | raw bytes ✅ `deploy-baas.ts:201-205`                |
   | `staticsCompletionToken` at complete | `result.jwt` of the last upload response; `uploadAuthToken` only when there was nothing to upload | always `uploadAuthToken` ✅ `deploy-baas.ts:229-235` |

   ⚠️ Not tested. The deployments known to work may all be `KUBERNETES`, which uses neither.

   **Owner (2026-12-26):** only `KUBERNETES` is supported today, probably hard-coded in wix-deploy.

   **Checked:** it is not hard-coded. wix-deploy never asks for a provider ✅ `wix-manage-api.ts:87-99`; Wix picks one, and `deployBaas` branches on the `cloudProviderOverride` it gets back ✅ `deploy-baas.ts:167`. That all Jay sites get `KUBERNETES` is ⚠️ likely, not confirmed.

   **A (owner, 2026-12-26, on our proposal):** yes, support only `KUBERNETES`. Remove the untested bucket upload, and reject any other provider before uploading: `Unsupported cloud provider <name>: wix-deploy supports KUBERNETES only`. This needs less code than fixing it, and `uploadStaticFiles` needs no completion token. It is a second exception to D2, for deployments that are not `KUBERNETES`. Before removing the branch, confirm the provider on a real deployment. → D6.

## Design

### New module `lib/static-files.ts`

Code moves out of `deploy-baas.ts`; nothing here imports `wix-manage-api.ts` at run time.

```typescript
export interface StaticFileMetadata {
  path: string; // '/shared/a.js'
  hash: string; // md5, hex
  contentType: string; // staticContentType(path)
  size: number;
}

export interface DeployFile extends StaticFileMetadata {
  content: Buffer;
}

/** Every file under `dir`, dot-directories included. Moved as is. */
export function collectFiles(dir: string): DeployFile[];

/** The `staticFilesMetadata` of createAppDeployment: `files` without their content. */
export function toStaticFilesMetadata(files: DeployFile[]): StaticFileMetadata[];

/** What createAppDeployment answered, as far as the upload needs it. */
export interface StaticFilesUploadTarget {
  appDeployment?: { cloudProviderOverride?: string };
  staticFilesUploadUrls?: { uploadUrl?: string; staticFileMetadata?: { path: string } }[];
}

/**
 * Uploads `files` where `target` says. Each request is tried up to 3 times.
 * Rejects when a request still fails, or when the provider is not KUBERNETES:
 * do not call complete then.
 */
export function uploadStaticFiles(
  files: DeployFile[],
  target: StaticFilesUploadTarget,
  output: { log(message: string): void; error(message: string): void },
): Promise<void>;

/** The `files` of complete, from `collectFiles(distDir)`: no leading '/', base64 content. */
export function toBackendFiles(files: DeployFile[]): { path: string; content: string }[];
```

Metadata building is two functions because the upload needs the content of the same files that were hashed. Reading the directory twice could upload bytes that do not match the declared hash.

`uploadStaticFiles` keeps the `KUBERNETES` requests unchanged: one `PUT` per upload URL, in order, with the file's `Content-Type`. Entries with no matching file or no URL are skipped. It then logs `Uploaded <n> CDN files`. With no upload URLs there is no request and no output, as today.

Any other `cloudProviderOverride`, or none, rejects before the first request (D6): `Unsupported cloud provider <name>: wix-deploy supports KUBERNETES only`.

**Retries (D4).** Any non-2xx or network error is retried, after 1 s and then 2 s. One rule for all statuses: a pointless retry of a 403 costs 3 seconds. ⚠️ Repeating a request is assumed safe: a `PUT` replaces the same file.

| Moment                | Output                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------- |
| success, first try    | as today                                                                                 |
| failed attempt 1 or 2 | `log`: `  <path> failed (<status or error>), retrying (1/2)`                             |
| failed attempt 3      | `error`: `  FAILED <path>: <status or error>`, then reject; remaining files are not sent |

### Exports (`lib/tools.ts`)

```typescript
export {
  collectFiles,
  toStaticFilesMetadata,
  uploadStaticFiles,
  toBackendFiles,
} from './static-files.js';
export type { DeployFile, StaticFileMetadata, StaticFilesUploadTarget } from './static-files.js';
export { getDeployVersion } from './constants.js';
export type { BuildMetadata } from './constants.js';
export { syncTxtFiles } from './commands/sync-txt-files.js';
```

### The two commands

- `deployBaas`: calls the functions above in the places the code was. Config and auth checks, file count line, dry run and all manage.wix.com calls stay where they are. When `uploadStaticFiles` rejects, it logs the error and returns `{ success: false }`, without complete, override or release.
- `deploy`: already composed of `buildEntry`, `uploadBackend`, `deployBaas`, `getDeployVersion` and `syncTxtFiles` ✅ `deploy.ts:16-20`, which are the functions `./tools` exports. No code change is needed: a `deployBaas` failure already prints `BaaS deployment failed` and makes the command fail ✅ `deploy.ts:88-94`.
- `wix-manage-api.ts`: imports the `StaticFileMetadata` type instead of declaring its own.

### One file through the real code

`build/v1/frontend/shared/a.js` → `collectFiles` gives `{path: '/shared/a.js', hash, contentType, size, content}` (✅ `:43-63`) → content is dropped for `createAppDeployment` (✅ `:152-159`) → the answer has an upload URL for that path → the file is found by path and sent with its content type (✅ `:171-180`) → complete is sent the `dist/` files (✅ `:224-235`). Only the owner of the middle steps changes.

### Consumer contract

- **Static files** are the frontend dir (`build/v*/frontend`). **Backend files** are all of `dist/`, including `entry.mjs`, sent as `files` at complete.
- `createAppDeployment` rejects `files` together with `staticFilesMetadata`; send backend files at complete. ⚠️ Stated by the owner. The current command is consistent with it, since it never sends both.
- `uploadStaticFiles` rejects after its retries. Stop there: do not complete or release.
- `staticsCompletionToken` at complete is `uploadAuthToken` today ✅ `deploy-baas.ts:229-235`. It is not needed for `KUBERNETES`, the only supported provider (D6).
- The complete body holds everything in `dist/`, including the credential in `config/.wix.yaml`. Whoever sends or forwards it must not log or store it. Base64 makes it a third larger than `dist/`.
- The signing side also needs the app's latest production version for the components override. `deployBaas` reads it with a fifth manage.wix.com call and uses `0` when that fails (first deployment) ✅ `deploy-baas.ts:243-248`.
- `uploadBackend.handler(input, wixClient, ctx)` and `syncTxtFiles.handler(input, wixClient, ctx)` need a `WixClientService`, built from `config/.wix.yaml`. They call Wix APIs as the site, not manage.wix.com.
- `buildEntry` needs a lasting credential in `config/.wix.yaml` (DL #72 D8).
- `./tools` also loads the static-filename validator, so its compiler peer dependencies must be installed ✅ `static-filename-validator.ts:6-8`.

## Verification Criteria

1. **Metadata:** a fixture directory (nested, dot-directory, extensionless file) → `expected-metadata.json`, compared with `toEqual`. Fields are exactly `path, hash, contentType, size`.
2. **Upload, against a local HTTP server:** method, content types and bytes as received; no upload URLs; an unsupported provider rejects with no request. Retries: fails twice then succeeds → 3 requests with the same body, resolves; fails 3 times → rejects and sends no further file; a dropped connection is retried like a 500.
3. **`deployBaas` unchanged when uploads succeed:** run the handler with a temporary home directory (fake `account.json`) and a stubbed `fetch`. Record requests in order, log lines and result **on the code before the refactor**, commit that as the fixture, then refactor. Also record `deploy-baas --dryRun`.
4. **`deployBaas` when an upload keeps failing:** returns `{ success: false }`, and the stubbed `fetch` sees no complete, override or release call.
5. **`deploy --dryRun` unchanged:** same output before and after on an example, apart from timings.
6. **No manage.wix.com:** the stubbed `fetch` in 2 sees only the given upload URLs, and `static-files.ts` does not import `wix-manage-api.ts`.
7. `toBackendFiles`, `getDeployVersion` (with and without a source hash) and `syncTxtFiles` are tested through `lib/tools.ts`.
8. Existing wix-deploy tests pass. Only the import path in `test/deploy-baas.test.ts` changes.
9. **Live:** one real `wix-deploy/deploy` of an example site with the CLI login, then check a page and a static file's content type. Needs the owner's go-ahead, since it releases a site.

## Scope Pre-mortem

| Gap                                                                                                       | Decision                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signing service, its API and its auth                                                                     | Out of scope: the consumer's                                                                                                                          |
| Retries for the manage.wix.com calls                                                                      | Not included: the owner asked for upload retries only                                                                                                 |
| Txt files and backend data are sent in parallel, so they may be live or stored when the BaaS upload fails | As today for any `deployBaas` failure. Backend data is keyed by deploy version, so the running site reads it only when the source hash did not change |
| The unfinished deployment left on Wix after a failed upload                                               | Left there, never released ⚠️ assumed harmless                                                                                                        |
| An upload URL or hash that matches no local file                                                          | Skipped silently, as today                                                                                                                            |
| Consumer lists `dist/` as static files and leaks credentials                                              | Documented in the contract and in the JSDoc of `toStaticFilesMetadata`                                                                                |
| Stability of the exports                                                                                  | Public API of `./tools` from now on: a breaking change needs a DL                                                                                     |
| Memory: every file's content is held at once                                                              | As today                                                                                                                                              |

## Implementation Plan

1. **Record.** Add the `deployBaas` characterization test and fixtures on the current code (Verification 3) and capture the dry runs.
2. **Extract.** Tests for `static-files.ts` first, then move the code and call it from `deployBaas`. The phase 1 fixtures must not change.
3. **Retry.** Failing tests for D4 (Verification 2 and 4), then the retries and the early failure.
4. **Export.** `lib/tools.ts`, then build and check the names and types in `dist/tools.d.ts`.
5. **Check.** Update `agent-kit/devops/wix-baas-deployment.md` (a failed upload now fails the deploy). Full wix-deploy tests, type check, dry runs, then the live deploy once approved.

## Examples

```typescript
import {
  collectFiles,
  toStaticFilesMetadata,
  toBackendFiles,
  uploadStaticFiles,
} from '@jay-framework/wix-deploy/tools';

// ✅ frontend dir → static files; dist/ → backend files at complete
const files = collectFiles(frontendDir);
const created = await signer.createDeployment(toStaticFilesMetadata(files));
await uploadStaticFiles(files, created, console); // rejects after 2 retries: nothing is released
await signer.complete(created, toBackendFiles(collectFiles(distDir)));

// ❌ puts dist/config/.wix.yaml on the CDN
toStaticFilesMetadata(collectFiles(distDir));
```

`signer` stands for the consumer's own client.

## Trade-offs

- **Small functions over one `deploy({ signer })`.** An injected signer would share the order of the calls too, but it adds a new abstraction to `deployBaas` and fixes the signer's interface here. Revisit if a consumer's call order drifts from `deployBaas`.
- **More public surface** in exchange for one implementation of hashing, content types and upload.
- **Failing the deploy (D4)** can stop a release that would have gone out before, with a file missing. A clear failure is better than a broken page, and running the deploy again is safe.

## Implementation Results (2026-12-26)

- `lib/static-files.ts` holds the local half of the deploy; `deployBaas` calls it. `deploy.ts`, `build-entry.ts`, `upload-backend.ts` and `sync-txt-files.ts` are unchanged.
- `./tools` exports `collectFiles`, `toStaticFilesMetadata`, `toBackendFiles`, `uploadStaticFiles`, `getDeployVersion`, `syncTxtFiles` and their types (✅ checked in the built `dist/tools.d.ts`).
- **Provider check before removing the bucket upload:** all 8 past deployments that could be read back from one Jay site were `KUBERNETES`. Wix picks the provider for each deployment, so D6's error covers a future change.

**Tests:** wix-deploy 85/85 (was 69); type check, build and plugin validation pass.

| Verification             | Result                                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2, 6, 7               | ✅ `test/static-files.test.ts`, with a local HTTP server                                                                                       |
| 3 `deployBaas` unchanged | ✅ requests, output, result and dry run recorded from the old code (`test/fixtures/deploy-baas/expected-*run.json`) and equal after the change |
| 4 failing upload         | ✅ no complete, override or release call; also for an unsupported provider                                                                     |
| 5 `deploy --dryRun`      | ✅ old and new code compared on a minimal generated build, apart from timings; not run on a full example site                                  |
| 8 existing tests         | ✅ one import path changed                                                                                                                     |
| 9 live deploy            | Not run: it releases a site and needs a fresh Wix CLI login                                                                                    |

### Deviations

- `syncTxtFiles` is only checked to be exported; its behavior is covered by the existing `sync-txt-files.test.ts`.
- Two more types are exported, `BackendFile` and `UploadOutput`, because the exported functions use them.
- `deployBaas` also refuses an unsupported provider when Wix returns no upload URLs. Before, it went on to complete.

### Claims falsified

- The request: static files come from `dist/`; `createAppDeployment` requires `entry.mjs` among them; uploads are retried today (Q1–Q3).
- "The cloud provider is hard-coded in wix-deploy" (Q5): Wix picks it.

## Live deploy (2026-12-27)

Verification 9 ✅: one real `wix-deploy/deploy` of `examples/store-light` with the CLI login, 33 frontend and 6 server files, released in 13 s. This replaces "Not run" in the table above.

- All 15 pages return 200. The 17 JS and CSS files they load match the local build byte for byte, and so do all other frontend files except `sitemap.xml`, where Wix serves its own.
- Content types are right: `application/javascript` for `.js`, `text/css` for `.css`.
- `config/.wix.yaml` and `entry.mjs` return 404 on the live site, so the backend files are not public.
- Wix returned upload URLs for 15 of the 33 files; the other 18 are served correctly too. ⚠️ assumed: Wix asks only for content it does not have yet.
- The account must have access to the app: with another account, creating the deployment failed with 403 `VELO.APP_PROJECT_READ`, and nothing was released.

Found on the way, not caused by this DL and not fixed here:

- `--dry-run` and every other flag of the `wix-deploy` commands is ignored: `plugin.yaml` points at `.jay-command` files that are not at that path. `deploy --dry-run` therefore runs a real deploy. Verification 5 called the handler directly, so it did not show this.
- Syncing `robots.txt` failed with HTTP 428 (non-fatal, cause unknown). The live file already had the same content.
