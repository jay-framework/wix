# Design Log #61 — npm Package Metadata

**Status: [Implemented]** (2026-12-07). Mirrors Jay [DL #258](https://github.com/jay-framework/jay/blob/main/design-log/258%20-%20npm%20package%20metadata%20and%20skill%20when-to-use.md), which listed "the same metadata pass for `jay-framework/wix`" as an out-of-repo follow-up.

## Problem

An ora scan of `jay-framework.dev` found no npm SDK / CLI for Jay. Agents confirm that a package is official
by its `homepage` / `repository`. None of the 12 published `packages/*/package.json` files here set
`homepage`, `repository`, `bugs` or `keywords` (✅ verified 2026-12-07; all other workspaces are `private`).

Jay DL #258's skill "Use when …" part does not apply: this repo publishes no skill (`SKILL.md`).

## Design

1. Every published `package.json`:
   ```json
   "homepage": "https://jay-framework.dev",
   "repository": { "type": "git", "url": "git+https://github.com/jay-framework/wix.git", "directory": "packages/<name>" },
   "bugs": "https://github.com/jay-framework/wix/issues",
   "keywords": ["jay", "jay-stack", "wix"]
   ```
   A package with a `bin` also gets `"cli"` (none has one today). `homepage` is the Jay site, same as Jay's
   packages, so all `@jay-framework/*` packages point to one official home.
2. Prevention: `scripts/check-package-metadata.mjs` (a copy of Jay's, with this repo's URLs and the extra
   `wix` keyword) fails when a non-private workspace lacks a field; `--fix` writes them. It runs first in
   `yarn confirm` (`check:package-metadata`) and at the start of `scripts/publish.cjs`, before the OTP prompt.

## Verification

- `node scripts/check-package-metadata.mjs` passes; deleting `homepage` from one package fails it (exit 1).
- After the next release, `npm view @jay-framework/wix-stores homepage repository` shows the values.

## Trade-offs

- Pure metadata, no runtime risk; takes effect with the next release.

## Implementation Results

- `--fix` filled all 12 packages; the check then passes. Removing `homepage` from `@jay-framework/wix-utils`
  fails it with exit 1. `prettier --check` passes on the changed files.
- `yarn install --immutable` reports an unrelated `util-deprecate` lockfile dedupe; `yarn.lock` is unchanged
  here and metadata fields do not enter it.
- No deviations from Jay DL #258 beyond the `wix` keyword and the skipped skill part.
