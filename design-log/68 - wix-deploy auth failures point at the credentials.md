# 68 - wix-deploy: Auth Failures Point at the Credentials

**Status:** [Implemented] (2026-12-09)
**Package:** `@jay-framework/wix-deploy`
**Builds on:** DL #62 (sync-txt-files), DL #54 / #56 (config/.wix.yaml server auth strategies)

## Background

`deploy` runs three uploads. They use two different credentials:

| Step                                                         | Credentials                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `sync-txt-files` (robots / ads / llms.txt), `upload-backend` | wix-server-client server auth from `config/.wix.yaml` (`apiKeyStrategy`, `appStrategy`, `userTokenStrategy`) |
| `deploy-baas` (Manage API, `wix-manage-api.ts`)              | `wix login` account token (`~/.wix/auth/account.json`)                                                       |

## Problem

Syncing `llms.txt` failed with HTTP 403 because the API key in `config/.wix.yaml` lacked the permission. The log printed `llms.txt: HTTP 403 <the whole HTML error page>`, with nothing saying the key was the cause. A new API key with the right permissions fixed it.

## Design

New `lib/http-errors.ts`:

- `isAuthFailure(status)`: 401 or 403.
- `summarizeBody(body)`: drops an HTML page (`<!doctype`, `<html`, `<?xml`), folds whitespace, cuts at 300 chars.
- `describeHttpFailure(status, body)`: `HTTP 403` + summary.
- `authFailureHint(status, 'site-config' | 'wix-login')`: what to fix. `site-config` names `config/.wix.yaml` (new API key with the needed permissions, or `wix login` again for a user token); `wix-login` says run `wix login` again.

Use:

- `syncTxtFilesToWix`: per-file error is `llms.txt: HTTP 403`; one `site-config` hint is appended to `errors` after the files (all files share the credentials, so no repeat).
- `createWixManageClient.fetch`: the thrown error is `Wix API <path>: HTTP 403. <wix-login hint>`; other failures also go through `describeHttpFailure`.

Example `deploy` output:

```
[deploy] Some txt files failed to sync (non-fatal):
[deploy]   txt  | llms.txt: HTTP 403
[deploy]   txt  | Wix refused the server credentials in config/.wix.yaml (HTTP 403: missing a permission this call needs). For apiKeyStrategy, create an API key with the needed permissions for this site and put it in config/.wix.yaml; for userTokenStrategy, run `wix login` again and refresh the token.
```

## Trade-offs

- The hint does not name the exact Wix permission: Wix does not return it, and a guessed name would mislead.
- `upload-backend` goes through the Wix SDK (`bulkSave`), which throws its own errors; out of scope here.

## Implementation Results

- `test/http-errors.test.ts` (new) and a 403-with-HTML case in `test/sync-txt-files.test.ts`; fixture `test/fixtures/http-errors/forbidden-page.html`.
- wix-deploy tests: 47/47 passing; `tsc --noEmit` clean.
- No deviations.

## Follow-up: requestId, serverErrorCode and data (2026-12-09)

Feedback: dropping the HTML page also dropped what Wix support needs. Every failure line now carries Wix's identifiers when the response has them:

```
llms.txt: HTTP 403 (requestId: 1765262000.123456789, serverErrorCode: -15, data: {"permission":"…"})
```

`extractErrorDetails(body, headers)` in `lib/http-errors.ts`:

- `requestId`: the `x-wix-request-id` header, else the body.
- JSON body: first `requestId`, `serverErrorCode`, `data` key at any depth (so `details.applicationError.data` is found). Empty `data` (`{}`) is omitted.
- HTML page: `requestId` / `serverErrorCode` as `"key":"v"` or `key: 'v'`; `data` as the balanced `{…}` / `[…]` after `data:` (JSON or JS literal; string-aware brace matching).
- `data` is cut at 300 chars.

`describeHttpFailure` now takes the `Response` (for headers) instead of the status.

Tests: 55/55 (fixtures `forbidden-page.html` with embedded details, `plain-forbidden-page.html`, `forbidden.json`). The real Wix page layout is not yet confirmed against a captured page; the HTML parsing is a best effort over the forms above.
