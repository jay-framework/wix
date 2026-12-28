# 72 - userTokenStrategy: the Token from the Wix CLI When None Is Set

**Status:** [Implemented] — rev 2 approved (owner, 2026-12-21); implemented and live-checked 2026-12-21
**Package:** `@jay-framework/wix-server-client`
**Source:** jay-dev-machine DL #0024 (clone over `jay-ci://`) and #0025 TL;DR 6 (Q1 decided by the owner, 2026-12-21: the CLI fallback goes here).

## Decisions for the Implementer (TL;DR)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Token order in `userTokenStrategy`: `token` in the file → `WIX_TOKEN` env → the Wix CLI (`npx --yes @wix/cli@latest token --site <siteId>`, the existing `getWixToken`). The CLI step needs `siteId`; with neither a token nor a `siteId` the load error stays, naming `siteId` as the third way.                                                                                                                                                                                        |
| D2  | `loadConfig()` stays **sync and CLI-free**: `UserTokenConfig.token` becomes optional, and no `token` means "from the CLI" (then `siteId` is set). `getDashboardUrl` reads only `siteId` and never runs the CLI.                                                                                                                                                                                                                                                                          |
| D3  | **One token per process.** The CLI is asked once, in `init` (and once in setup's verify step), and the token is used until the process exits. **No refresh, no expiry tracking, no 401 handling** (owner, 2026-12-21: freshness is unknown; restarting the dev server gets a fresh token).                                                                                                                                                                                               |
| D4  | When the token stops working, Wix calls fail as they do today (401), and the fix is to restart the dev server; if the CLI login itself has lapsed, the restart fails with the re-login message (D5). `init` logs one line when the token came from the CLI: `[wix-server-client] Using the Wix CLI login for site <siteId> (restart the dev server if Wix calls start failing with 401)`.                                                                                                |
| D5  | **No "CLI allowed" gate** (owner): if the CLI is missing or fails, init fails. Errors split as in jay-dev-machine `resolve-token.mjs`: `token --site` fails → run `whoami`. No email → `not logged in to the Wix CLI — run: npx @wix/cli@latest login`. Email → `cannot get a token for site <siteId> as <email> — is this account a collaborator on the site?` (plus the CLI's first stderr line in parentheses). Thrown as a plain `Error`: Jay prints `${error}`, one line, no stack. |
| D6  | Never written or logged: the token lives only in the in-memory `WixConfig`. No `~/.wix` read. CLI stderr is shown only on failure (the token is on stdout).                                                                                                                                                                                                                                                                                                                              |
| D7  | The CLI call is synchronous (`execSync`, as `getWixToken`), once at startup: 1–2 s before the server listens, never on a request. `wix-cli.ts` is loaded with a dynamic `import()` only when D1 reaches the CLI step, so `child_process` stays off the serve path's static graph (`tools.ts` header, Jay DL#179).                                                                                                                                                                        |
| D8  | **Publishing needs a lasting credential (Q1, owner).** wix-deploy `build-entry` (run by `deploy` too) fails before bundling unless `config/.wix.yaml` is `appStrategy` or `apiKeyStrategy`. BaaS therefore never receives a config that could reach the CLI. A visitor-only config is refused too (it could not read the artifact collection on BaaS anyway, ♻️ DL #56 table: visitor ✗ WDE0027).                                                                                        |
| D9  | `setup.ts` `hasValidCredentials`: a `userTokenStrategy` is valid when it has `token`, or `WIX_TOKEN` is set, or it has `siteId`. `connectionResult` resolves the token (D1) before `verifyServerAuth`, so setup proves the login. Summary: `Wix user token (from the Wix CLI)` when it came from the CLI.                                                                                                                                                                                |

## Background

- `parseServerAuth` (✅ `lib/config-loader.ts:52-81`) resolves the token once: `strategy.token || process.env.WIX_TOKEN`, else throws `"userTokenStrategy.token (or the WIX_TOKEN env)" must be a non-empty string` — the exact line the laptop prints (✅ jay-dev-machine #0025 Q1, P0 run on `test-11`).
- `userTokenStrategy()` (✅ `lib/server-auth.ts:19-25`) returns constant headers; nothing refreshes (♻️ DL #56 "Not covered: Expiry"). This DL keeps it that way.
- `getWixToken(projectRoot, siteId)` (✅ `lib/wix-cli.ts:41-55`) runs `npx --yes @wix/cli@latest token --site <siteId>` with `execSync`. Its header says it "runs only under the toolchain (`./tools`), never on the serve path" (✅ `wix-cli.ts:1-4`, `tools.ts:1-2`).
- Jay's plugin init catches a thrown init error and logs `[PluginInit] Failed to execute server init for "<plugin>": ${error}` — one line (✅ jay `stack-server-runtime/lib/plugin-init-discovery.ts:257-263`).

## Problem

A laptop clone has `userTokenStrategy: { siteId }` and no `WIX_TOKEN`, so the dev server cannot load. The developer is already logged in to the Wix CLI. A token taken from the CLI once would expire during a long dev session.

## Problem

A laptop clone has `userTokenStrategy: { siteId }` and no `WIX_TOKEN`, so the dev server cannot load. The developer is already logged in to the Wix CLI.

## Prior Art / Adjacent Mechanisms

| Mechanism                                                          | Solves / constrains                                                                                                                                                           |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getWixToken` (✅ `wix-cli.ts:41-55`)                              | **The command, reused.** Wrapped by a new `getSiteTokenForServer(projectRoot, siteId)` in the same file that adds the `whoami` split (D5).                                    |
| `ensureWixLogin` (✅ `wix-cli.ts:26`)                              | Interactive login for setup. Not used on the serve path: it would open a browser; init reports the fix instead (D5).                                                          |
| `verifyServerAuth` + `token-info` (✅ `server-auth.ts:8-17,51-64`) | Setup's check of a user token; unchanged, it now sees the CLI token too. Its hint for `userTokenStrategy` says `npx @wix/cli@latest login` instead of the appStrategy advice. |
| jay-dev-machine `resolve-token.mjs`                                | The error split (D5). Mirrored so both tools say the same thing.                                                                                                              |
| DL #56                                                             | Introduced `userTokenStrategy`; left expiry out of scope. This DL keeps that: one token per process.                                                                          |

**Null hypothesis**: "export `WIX_TOKEN=$(npx … token --site …)` before `npm run dev`". The owner rejected it (#0025 Q1 (b)): it needs a paste in every terminal.

## Questions and Answers

1. **Q: how is "dev only" enforced?** Jay's `_serverInit()` gets no mode (✅ jay `plugin-init-discovery.ts:249`, `production-server/lib/shared/init-services.ts:24`), and nothing in Jay sets `NODE_ENV` (✅ grep). `config/.wix.yaml` is copied into the BaaS bundle (✅ `build-entry.ts:746-750`), so a deploy of a laptop config would make BaaS try `npx`. Proposed: refuse on `NODE_ENV=production`, and have the BaaS entry set `JAY_WIX_CLI_TOKEN=off`.
   **A (owner, 2026-12-21):** "wix deploy plugin can check we have long lasting login before building production — either an AppConfig or ApiKeyConfig. UserTokenConfig is not valid for publishing." → D8. The runtime env gate is dropped: no new env key. The CLI may run in any process that loads wix-server-client on a developer's machine (dev, setup, agent-kit, a local `jay-stack-cli` build or production run); a published server cannot get such a config.
   **Publishing from the jay-dev-machine pod (owner, 2026-12-21):** the pod's config is `userTokenStrategy` (✅ #0025 TL;DR 1), so D8 refuses it as is. The pod's publish step must supply a lasting credential (app or API key) itself. That is jay-dev-machine's concern, not this repo's.
2. **Q: refresh the CLI token while the dev server runs?** Proposed in rev 1: a provider that re-mints near `exp` (from `token-info`) or after a 401.
   **A (owner, 2026-12-21):** no. "If it is not valid, we just fail and tell the user to re-login. We refresh it on every dev server restart." → D3, D4.
3. **Q: gate the CLI fallback at run time ("CLI allowed")?** **A (owner, 2026-12-21):** no. "If the Wix CLI is not available we just fail." → D5. Production is covered by D8.

## Design

```mermaid
flowchart LR
  L[loadConfig] -->|token or WIX_TOKEN| C[as today]
  L -->|siteId only| I[init: wix token --site, once]
  L -->|neither| E[error: token, WIX_TOKEN or siteId]
  I -->|ok| S[WixClient with that token until exit]
  I -->|fails| W{whoami}
  W -->|no| E2[not logged in: run login]
  W -->|email| E3[not a collaborator?]
  B[build-entry] -->|not app or apiKey| X[refuse publishing]
```

### `lib/config-loader.ts`

```ts
export interface UserTokenConfig {
  /** From the file or WIX_TOKEN. Unset until `resolveCliToken`: the Wix CLI login for `siteId` (DL #72). */
  token?: string;
  siteId?: string;
}

/** Fills a missing user token from the Wix CLI (DL #72). Every other config is returned as is. */
export async function resolveCliToken(config: WixConfig, projectRoot: string): Promise<WixConfig>;
```

`parseServerAuth`: `token = strategy.token || process.env.WIX_TOKEN`. No token and no `siteId` → `"userTokenStrategy.token (or the WIX_TOKEN env, or userTokenStrategy.siteId to use the Wix CLI login)" must be a non-empty string`.

### `lib/wix-cli.ts`

`getSiteTokenForServer(projectRoot, siteId): string`: `getWixToken`, and on failure `whoami` → the D5 messages. Fixture CLI outputs in `test/fixtures/wix-cli/` (logged out, wrong account); `execSync` is mocked.

### `lib/server-auth.ts`

`userTokenStrategy` throws `userTokenStrategy token not resolved` if `token` is still unset (a programming error: `resolveCliToken` was skipped).

### `lib/init.ts`

`const config = await resolveCliToken(loadConfig(), process.cwd())` before `provideWixClientService`, plus the D4 log line.

### `lib/setup.ts`

D9.

### wix-deploy `lib/publish-credentials.ts` (new)

`publishCredentialsError(config: WixConfig | Error): string | undefined`, called first in `build-entry`'s handler with `loadConfigFrom(<project>/config/.wix.yaml)`; on an error: `ctx.error` and `{ success: false }`. Message: `Publishing needs a lasting Wix credential in config/.wix.yaml: appStrategy (run: jay-stack-cli setup --interactive) or apiKeyStrategy. <found> is for local development only.` It replaces the `config/.wix.yaml not found` warning (✅ `build-entry.ts:751-755`, whose `WIX_API_KEY env vars` hint is stale: no such env is read).

## Verification Criteria

1. Laptop clone, logged in, no `WIX_TOKEN`: `npm run dev` serves the site. After a restart it gets a fresh token from the CLI.
2. `WIX_TOKEN` set (or `token` in the file): the CLI is never run (a unit test asserts `execSync` is not called), and the headers are identical to today (the existing `server-auth.test.ts` is unchanged).
3. Logged out: one `[PluginInit] … not logged in to the Wix CLI — run: npx @wix/cli@latest login` line, no stack, and no token in any output.
4. `build-entry` / `deploy` with `userTokenStrategy`, a visitor-only config or no `config/.wix.yaml`: fails before bundling with the D8 message. With app or apiKey, the build is unchanged (fixture test).

## Scope Pre-mortem

- **Not handled: a token that expires while the dev server runs.** By decision (Q2): Wix calls fail with 401; restart. Revisit if: dev sessions regularly outlive the CLI token.
- **Not handled: dependents' init lines after a logged-out failure** (e.g. wix-stores cannot find `WIX_CLIENT_SERVICE`). These already appear today when the token is missing.
- **Not handled: Windows** `npx` is not verified (jay-dev-machine #0024 is POSIX-only too).
- **Not handled: a non-Jay production runner** that loads wix-server-client with a token-less `userTokenStrategy` would call the CLI. This is documented in the package README but not enforced.

## Implementation Plan

1. Tests first: `config-loader.test.ts` (token sources, `resolveCliToken` calls the CLI only for a token-less `siteId` config), `wix-cli.test.ts` (the D5 split, fixture outputs), `setup.test.ts` (D9); wix-deploy `publish-credentials.test.ts` with fixture configs in `test/fixtures/publish-credentials/`.
2. wix-server-client: `config-loader`, `wix-cli`, `server-auth`, `init`, `setup`.
3. wix-deploy: `publish-credentials.ts`, `build-entry.ts`.
4. Docs: wix-server-client README / agent-kit note on the token order and "restart to refresh". Add a pointer in DL #56 "Expiry" → DL #72.
5. Live: a laptop-style run on an example with `userTokenStrategy: { siteId }`, logged in and logged out, and a deploy attempt that is refused.

## Trade-offs

- **One token per process vs. refresh:** much less code and state; the cost is a restart when the token lapses during a long session (Q2).
- **Sync CLI call at startup:** 1–2 s before listening, and never on a request; simpler than a spawn wrapper.
- **Build-time refusal vs. a runtime gate:** validation first (CLAUDE.md): the deploy fails on the developer's machine with the fix, rather than a BaaS server failing after upload. The cost is that it relies on every publish going through `build-entry`. Revisit if: Jay adds a run mode to `_serverInit`, or a second production entry appears.

## Implementation Results (2026-12-21)

Approved by the owner (rev 2, 2026-12-21) and implemented as designed, with the deviations below.

### Code

- `wix-server-client/lib/config-loader.ts`: `UserTokenConfig.token` is optional. A `userTokenStrategy` with only `siteId` loads as `{ siteId }`. New `resolveCliToken(config, projectRoot)` dynamically imports `wix-cli.js` and fills the token. Every other config is returned as is (same object).
- `lib/wix-cli.ts`: `getSiteTokenForServer(projectRoot, siteId)` wraps `getWixToken` and adds the `whoami` split. `siteId` must match `/^[A-Za-z0-9-]+$/`, because it goes into a shell command.
- `lib/init.ts`: `resolveCliToken(loadConfig(), cwd)` and the D4 log line. `lib/server-auth.ts`: `resolvedToken()` guard; a `userTokenStrategy`-specific hint in `verifyServerAuth`. `lib/setup.ts`: D9. `lib/index.ts` exports `loadConfigFrom` (used by wix-deploy) and `resolveCliToken`.
- `wix-deploy/lib/publish-credentials.ts` + `build-entry.ts`: D8. The stale `WIX_API_KEY` warning is removed.
- Docs: wix-server-client README (token order, errors, restart, no publishing), wix-deploy `agent-kit/devops/wix-baas-deployment.md` (+ the 6 example copies, regenerated by the build).
- Build: `dist/index.js` has no `child_process`. The serve chunk loads `wix-cli-*.js` with `import()` (✅ `grep` of the built files, D7).

### Tests

wix-server-client **122/122** (was 108): `wix-cli.test.ts` (4 fixture cases in `test/fixtures/wix-cli/` + success + site-id refusal), `config-loader.test.ts` (siteId-only load, `resolveCliToken` runs the CLI only for a token-less config), `setup.test.ts` (connects via CLI + token-info; logged out). wix-deploy **69/69**: `publish-credentials.test.ts` (fixtures in `test/fixtures/publish-credentials/`). Root `yarn build`, `yarn build:check-types` and `yarn test` all pass.

### Live (this machine, Wix CLI logged in, 2026-12-21)

| Check                                                                                    | Result                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveCliToken` for an owned site (`exotic-pet-shop`)                                  | ✓ token in 2.5 s; `token-info`: active, `USER`, **lifetime 240 min** (answers Q2's old "lifetime unknown")                                                                                                                 |
| `cms` example, `userTokenStrategy: { siteId }`, no `WIX_TOKEN`, `npm run dev` equivalent | ✓ `Using the Wix CLI login for site …` once, `GET /` → 200; Wix answered `WDE0110` (CMS app not installed on that site): an app error, not 401/403                                                                         |
| `store-light` on the same site                                                           | Auth ✓ (Wix 428 `CATALOG_V1_SITE_CALLING_CATALOG_V3_API`, `APP_NOT_INSTALLED`); pages 500 because the site has no V3 store, not because of auth                                                                            |
| Logged out (empty `HOME` + `.npmrc`)                                                     | ✓ one line `[PluginInit] … Error: not logged in to the Wix CLI — run: npx @wix/cli@latest login`, no stack, server up in 6 s, `GET /` → 200; plus wix-data's dependent `ServiceNotRegisteredError` line (Scope Pre-mortem) |
| `WIX_TOKEN` set, empty `HOME`                                                            | ✓ no CLI call, no CLI line                                                                                                                                                                                                 |
| Account not a collaborator (repo's exploration site `24405411…`)                         | ✓ `cannot get a token for site … as <email> (wix: Failed to renew access token.) — is this account a collaborator on the site?`                                                                                            |
| `jay-stack-cli run wix-deploy/build-entry` with that config                              | ✓ exit 1 before bundling, D8 message                                                                                                                                                                                       |
| No token in any output                                                                   | ✓ `grep -i 'oauthng\|JWS'` of every log: 0                                                                                                                                                                                 |

Not verified live: a run that passes the token's 240 min (by decision: restart), or Windows.

### Deviations

1. **A third error, "cannot run the Wix CLI".** If `whoami` fails without "not authenticated" (or "log in") in its stderr, the error is `cannot run the Wix CLI (npx --yes @wix/cli@latest): <its last line>`. D5 had said that any `whoami` failure means "not logged in". Found live: with no npm registry config, npx failed with `ECONNRESET`, and the first version reported "not logged in", which was wrong. This matches `resolve-token.mjs`, which the owner named as the model.
2. **A 120 s timeout** on the CLI calls (`getWixToken`, `whoami`). The failed-npx run above blocked startup for 2 × 70 s; a CLI that never answers must not stall startup forever.
3. **`whoami` output is `Logged in as <email>`**, not a bare email. The email is taken with `/\S+@\S+/`.

### Claims falsified

- jay-dev-machine `resolve-token.mjs` treats `whoami` stdout as the email (`who.stdout.trim()`). The CLI prints `Logged in as <email>` (✅ live, 2026-12-21), so its message reads "as Logged in as …". That is the other repo's code; filed as a suggestion.
- D5 (rev 2) "`whoami` fails → not logged in": not always (deviation 1).
