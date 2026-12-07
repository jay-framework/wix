# Design Log #61 — wix-deploy: Serve the Project's Agent-Discovery Files

**Status: [Implemented] — Phase 1 (wix-deploy); Phase 2 (website) pending**. Source: ora scan of `jay-framework.dev` (deployed with `wix-deploy`),
2026-12-07. Live state below was verified with `curl` the same day.
Related: DL #31 (txt sync + `/_wix/pages.json`), jay DL #175 (sitemap), jay DL #214 (llms.txt/robots.txt
generation), website PR #2 (www canonical host).

## Goal

For each agent-discovery file, visitors get **the project's file**: the one the author wrote in `public/`, or
the one the build generated. They get **Wix's default only when the project provides none**.

## Background

The production build writes these files into the build's **frontend dir** (`production-build`, end of
`buildVersion`):

1. copies `<projectRoot>/public/` into `frontend/`;
2. writes `frontend/sitemap.xml` when `site.baseUrl` is set;
3. writes `frontend/robots.txt` **if absent**: `User-agent: *`, `Allow: /`, `Sitemap: <baseUrl>/sitemap.xml`;
4. writes `frontend/llms.txt` **if absent** and `site.name` is set: a page index grouped by section.

So `frontend/` already holds what the project provides: authored files win, and generated files fill the gaps.
A pending jay fix clears the build/version folder before each build, so the frontend dir has no stale files.

On Wix Headless, each file reaches visitors through a different path:

| Path                                                | Served by           | How the project's file gets there                      |
| --------------------------------------------------- | ------------------- | ------------------------------------------------------ |
| `/robots.txt`, `/llms.txt`, `/ads.txt`              | Wix TXT File Server | `sync-txt-files` PUTs the content at deploy time       |
| `/sitemap.xml` → `/pages-sitemap.xml`               | Wix sitemap service | Wix builds it from our `GET /_wix/pages.json` (DL #31) |
| other `public/` files (e.g. `/jay-logo-spider.svg`) | CDN                 | `deploy-baas` uploads the frontend dir ✅ 200 live     |

`site.baseUrl` in `.jay` is the site's primary-domain config, and every absolute URL above is built from it.

## Live State (2026-12-07)

| File          | Project provides               | Served today            | Meets the goal?                                                            |
| ------------- | ------------------------------ | ----------------------- | -------------------------------------------------------------------------- |
| `robots.txt`  | authored `public/robots.txt`   | the authored file       | ✅ synced, but its content has no `Sitemap:` line (website fix, below)     |
| `llms.txt`    | generated (382 lines)          | **Wix's default**       | ❌ the sync reads only `public/`                                           |
| `ads.txt`     | nothing                        | Wix's default (404)     | ✅                                                                         |
| `sitemap.xml` | `/_wix/pages.json` (439 pages) | Wix's sitemap, 439 URLs | ✅ the plain URL serves a cached 404 to non-crawlers (reported to Wix, Q6) |

The gap is `llms.txt`, and any other file that only the build generates: `sync-txt-files` looks at the
author's `public/` copy, not at what the build produced.

## Questions and Answers

1. **Q: Does Wix read `/_wix/pages.json`?**
   A: Yes. `pages-sitemap.xml` has exactly the 439 URLs `pages.json` lists. Keep the route as it is.
2. **Q: Wix's default `llms.txt` links the Site MCP endpoint (`/_api/mcp`) and the sitemap. Jay's generated
   one links only pages. Should `wix-deploy` add those links?**
   A: No. The project's file is served as built, and `wix-deploy` never edits it. A site that wants the MCP link
   writes `public/llms.txt`, or the framework generator gains a way to add sections (a jay follow-up if needed).
3. **Q: The website's authored `robots.txt` has no `Sitemap:` line. Should `wix-deploy` check it?**
   A: No. Content checks belong in the framework's `seo-validator`, and the website fixes its file. The
   validator is part of the cause: its `public/robots.txt not found` warning predates robots.txt generation
   (jay DL #214), so it pushes authors to hand-write a file that then blocks the generated one. That's a jay
   follow-up: check that an authored file has a `Sitemap:` line instead of asking for one to exist.
4. **Q: Where does the site's primary domain come from?**
   A: `.jay` `site.baseUrl`. No Wix lookup and no deploy-time host check. If a site's value is wrong, it gets
   fixed there: for jay-framework.dev, website PR #2 moves it from the apex domain to `www`.
5. **Q: `sync-txt-files` hard-codes `subdomain: 'www'`. Should it come from `site.baseUrl`?**
   A: Yes, it follows from Q4. The subdomain is the leading label of the `site.baseUrl` host, which is `www` for
   jay-framework.dev once website PR #2 merges. See Design for the edge cases.
6. **Q: Who reports the platform items (the sitemap cache 404 and ora's findings on the Site Visitor Assistant
   MCP)?**
   A: Reported to Wix by the DL owner on 2026-12-07; the investigation runs in parallel. Out of scope here.

## Design

`sync-txt-files` reads each file from **`ctx.build.frontend`** instead of `<projectRoot>/public/`, and PUTs its
content unchanged.

| `public/<file>` | `frontend/<file>`      | Synced                          | Logged as                     |
| --------------- | ---------------------- | ------------------------------- | ----------------------------- |
| present         | copy of it             | the authored file               | `robots.txt (authored)`       |
| absent          | generated by the build | the generated file              | `llms.txt (generated)`        |
| absent          | absent                 | nothing, so Wix's default stays | `ads.txt (none, Wix default)` |

- If the frontend dir doesn't exist, log `Run build:production first` and sync nothing, the same as `deploy`.
- The `public/` check is only for the log label. The synced content always comes from the frontend dir.
- Update the command doc comment, which currently says it syncs `public/` files.
- **Subdomain from `site.baseUrl` (Q5).** Read the config with `loadConfig(ctx.projectRoot)` from
  `@jay-framework/jay-stack-cli`. It applies `JAY_SITE_BASE_URL`, so the sync sees the same `baseUrl` the build
  used. `ConsoleContext` doesn't carry `site`. Resolution order:
  1. an explicit `subdomain` input (kept as an override);
  2. the leading label of `new URL(site.baseUrl).host` when the host has more than two labels:
     `https://www.jay-framework.dev` → `www`;
  3. otherwise `www`, today's default, with a warning naming the host. That covers no `baseUrl` and an apex
     `baseUrl`, whose TXT File Server mapping isn't confirmed.

  Log the subdomain in use: `Synced robots.txt (authored), llms.txt (generated) to subdomain www`.

```text
✅ public/llms.txt absent  → frontend/llms.txt (generated) → PUT as is
✅ public/llms.txt present → frontend/llms.txt (authored)  → PUT as is
✅ neither                 → no PUT, Wix default stays
❌ read <projectRoot>/public/ only → generated files never reach Wix (today)
```

## Implementation Plan

**Phase 1 — wix-deploy**

1. `sync-txt-files.ts`: read from `ctx.build.frontend`, label each file authored/generated/none, derive the
   subdomain from `site.baseUrl`, and update the doc comment and log text. Move `@jay-framework/jay-stack-cli`
   from `devDependencies` to `peerDependencies`: it's the CLI that runs the command, so a project always has it.
2. Tests in `test/sync-txt-files.test.ts`, with a stub `WixClientService` that records the PUT bodies.
   Fixtures go in `test/fixtures/sync-txt-files/<case>/` (`public/`, `frontend/`, `expected-requests.json`),
   compared with `toEqual`:
   - `generated/`: generated `llms.txt` + `robots.txt`, no `public/` → both PUT unchanged;
   - `authored/`: authored `robots.txt` + `ads.txt` (copied into `frontend/`) → PUT unchanged;
   - `none/`: no `ads.txt` anywhere → no PUT for it;
   - `no-build/`: no frontend dir → nothing synced, clear message;
   - subdomain cases (`test.each`): `https://www.example.com` → `www`; `https://shop.example.com` → `shop`;
     `https://example.com` and no `baseUrl` → `www` + warning; an explicit `subdomain` input wins.

**Phase 2 — website**: merge PR #2 (`www` baseUrl), delete `public/robots.txt` so the generated one (with a
`Sitemap:` line) is served, upgrade `wix-deploy`, and redeploy.

**Follow-ups elsewhere**

- jay `seo-validator`: replace the "robots.txt not found" warning with a check that an authored file has a
  `Sitemap:` line (Q3).
- Wix platform: the sitemap cache 404 and the MCP findings (Q6), already reported.

## Verification

After Phase 2:

```bash
curl -s https://www.jay-framework.dev/robots.txt          # User-agent / Allow / Sitemap: https://www.jay-framework.dev/sitemap.xml
curl -s https://www.jay-framework.dev/llms.txt | head -3  # "# Jay Framework" — the generated page index, not Wix's
curl -s -o /dev/null -w '%{http_code}\n' https://www.jay-framework.dev/ads.txt   # 404 — none provided, Wix default
```

The deploy log lists each file with its label. Re-run the ora scan: the robots.txt and llms.txt checks pass.
`llms-txt-links-resolve` should pass too, because the generated `llms.txt` links only site pages on the `www`
host. The link that fails today is the sitemap link in Wix's default file.

## Trade-offs

- **The project's files replace Wix's defaults.** Wix's `llms.txt` advertised the Site MCP endpoint and its tool
  catalogue, and Wix's `robots.txt` blocked PetalBot, dotbot and AhrefsBot. A project that wants either writes
  its own `public/` file. Edits made in the Wix dashboard are overwritten on every deploy, because the repo is the
  source of truth. This goes in the changelog.
- **No content changes in `wix-deploy`.** Adding Wix links or a `Sitemap:` line at deploy time would be
  convenient, but it would make the deployed file differ from the repo without anyone seeing it. Content quality
  is the framework's job (generator and validator).

## Implementation Results (2026-12-07)

**Phase 1 — done.** Changes are in `packages/wix-deploy`:

- `lib/commands/sync-txt-files.ts`:
  - `syncTxtFilesToWix` reads from the frontend dir, labels each file authored or generated, and returns
    `synced: { fileName, source }[]` plus `subdomain` and `warnings`.
  - `resolveTxtSubdomain` implements Q5.
  - `readSiteBaseUrl` reads `.jay` `site.baseUrl` and applies `JAY_SITE_BASE_URL`.
  - The command handler wires these together and logs, for example,
    `Synced robots.txt (authored), llms.txt (generated) to subdomain www; skipped ads.txt (not in build output, Wix default)`.
- `lib/commands/deploy.ts`: prints the sync's warnings. `prefixCtx` silences sub-command warnings.
- `test/sync-txt-files.test.ts` + `test/fixtures/sync-txt-files/{generated,authored,site-config}/`.

**Tests:** 22/22 pass in `wix-deploy` (12 new); `tsc` and `npm run build` (including `validate-plugin`) pass.

**Dry run against the website build** (`jay-website` `main`, stub in place of Wix): robots.txt (authored,
23 chars) and llms.txt (generated, 96 KB) were PUT to subdomain `www`, and ads.txt was skipped. The apex
`baseUrl` on `main` produced the "no subdomain" warning, as designed. It goes away with website PR #2.

### Deviations from the design

1. **No `loadConfig` from `jay-stack-cli`.** Importing its entry runs the CLI (`program.parse(process.argv)` at
   module top level). `readSiteBaseUrl` reads `.jay` with `js-yaml`, which is already a dependency, and applies
   `JAY_SITE_BASE_URL` the same way the framework does (a non-blank value wins). `jay-stack-cli` stays a
   devDependency. A side-effect-free config export in jay would let wix-deploy reuse the framework's loader;
   that's a jay follow-up.
2. **The core logic takes `fetchWithAuth` only.** `WixClientService` is the whole `@wix/sdk` client, which a test
   can't stub without casts. The handler passes `(url, init) => wixClientService.fetchWithAuth(url, init)`.
3. **Test cases consolidated.** The planned `none/` case is covered by the `skipped` lists of `generated/`
   (no ads.txt) and `authored/` (no llms.txt). Added: HTTP failure reporting and `readSiteBaseUrl` (`.jay`,
   override, blank override, no `.jay`).
4. **An invalid `baseUrl` gets its own warning** (`… is not a valid URL`), separate from "not set".

### To watch on the first real deploy

- The generated `llms.txt` is 96 KB. The TXT File Server's size limit isn't documented. If the PUT is rejected,
  the deploy log shows it as a non-fatal txt error.
