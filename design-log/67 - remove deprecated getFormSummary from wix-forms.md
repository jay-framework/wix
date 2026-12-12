# 67 - Remove the Deprecated `getFormSummary` from wix-forms

**Status:** [Implemented] (2026-12-08)
**Approval:** approved at design review (2026-12-08) after three independent review rounds (round 3 clean).
**Package:** `@jay-framework/wix-forms` (wix-bookings is read as a consumer only, unchanged)
**Builds on:** DL #47 (accepted residual risk 3), DL #49 (Q5, §4: the bookings Phase 2 query), DL #51 (deprecation, "removal is a tracked task for the next minor"), DL #58 (summary phone rules), DL #60 (`getParticipantForm` hardening). Paths are relative to `packages/` unless stated.

> **Line citations may drift.** `file:line` references were checked on `main` at `c0b0a1e`; re-anchor by symbol.

## Decisions for the Implementer (TL;DR)

1. **Remove the whole deprecated Summary surface**, not only the action. DL #51 deprecated four symbols together (`wixForms.getFormSummary`, `projectFormSummaryFields`, `validateFormSummaryField`, `FormFieldSummaryView`, DL #51 line "Deprecated: …"); all of them, and everything only they use, go in one breaking release. No caller exists anywhere in the repo outside wix-forms' own code and tests (inventory below).
2. **Removed:** the `getFormSummary` query and its deprecation warning; `lib/actions/get-form-summary.jay-action`; its `plugin.yaml` entry and `package.json` `exports` entry; `lib/wix-apis/get-form-summary.ts` (`getFormSummary`, `FormSummaryField`, `GetFormSummaryResponse`); `WixFormsService.getFormSummaryFields` (marker + implementation, `summaryWarnedFormIds`, `warnSummaryFieldsNotReturned`); `projectFormSummaryFields`, `validateFormSummaryField`, `summaryPhoneMessage`, `SUMMARY_FIELD_TYPES`; `toPostedSummaryValues`; the `FormFieldSummaryView` type; their exports from `lib/index.ts` and `lib/index.client.ts`.
3. **Narrow `UnsupportedFieldView.required` to `boolean`.** `'unknown'` was produced only by the Summary projection (`types.ts:78` says so). Every other producer (`unsupportedFieldOf`, `project-form-fields.ts:228-235`) sets `key.required: boolean`, and wix-bookings' `get-participant-form.jay-action:28` already declares it `boolean`. Narrowing an output type cannot break a reader.
4. **Kept (wix-bookings needs them):** `WIX_FORMS_SERVICE`, `WixFormsService.getRawForm`, `canonicalFormId`, `formIdPathSegment` (still used by `wix-apis/get-form.ts`), `validateFormField` / `checkFormField`, `phoneRulesOf`, `toPostedValues` and `postedPhone`, `checkPhone`, `phoneCountryMessage` (used by `checkFormField`'s message table, `project-form-fields.ts:366`), `readFieldKey` / `classifyFormField` / `readFieldView`, `ProjectedForm`, `UnsupportedFieldView`, `PhoneRules`, `RawForm`. Traced below.
5. **Tests:** delete the tests of removed code (`test/get-form-summary.test.ts`, `test/summary-phone.test.ts`, `forms-actions.test.ts`'s `getFormSummary` block, `wix-forms-service.test.ts`'s `getFormSummaryFields` block plus its `get-form-summary.js` mock, `getFormSummary` import, `mockGetFormSummary` and the `formSummaryFixture` import, `project-form-fields.test.ts`'s two summary `describe`s, `format-parity.test.ts` block (d)); drop `getFormSummary: vi.fn()` from the `forms-actions` mocks of the interactive tests and `getFormSummaryFields` from the generator stub; delete the `booking-form-summary.json` fixture and `formSummaryFixture`. Add one red-first regression test: `test/removed-get-form-summary.test.ts` asserting the action is absent from both entries, `plugin.yaml` and `package.json` `exports`.
6. **jay-feedback decision: no validation, no new guide; agent-kit text updated.** See [Agent feedback loop](#agent-feedback-loop).
7. **CHANGELOG** (`wix-forms`): a numbered item in the existing `## Unreleased` → `### Breaking` with the migration note. No version or dependency-range change; `## Unreleased` keeps its name. wix-bookings has no change and no CHANGELOG entry. **Known CHANGELOG state, accepted:** `## Unreleased` already holds items that shipped in 0.26.5–0.26.8 (the file jumps from `## Unreleased` to `## 0.26.4`), and no entry records the deprecation. Splitting released content out is the release owner's process, outside this log; the new item is placed as instructed and its text says which part was already released (the deprecation warning) and which is new (the removal).
8. **Earlier logs:** append a dated "Follow-up (DL #67)" note to DL #47 (after the Accepted residual risks table's section, at the end of the log) and DL #49 (end of log) saying residual risk 3 is retired. Their Design sections are not edited. `BACKLOG.md`'s "Replace the public `getFormSummary` schema read" item is removed (done).

## Background

`wixForms.getFormSummary({ formId })` was a public, unauthenticated GET query that read Wix's Form Summary API for any form GUID. It existed so wix-bookings could render a service's participant form. DL #49 hardened its path (GUID check, `formIdPathSegment`) but left it open (DL #47 residual risk 3: anyone can read any form's field schema, one Wix call per anonymous request). DL #51 Phase 1b replaced the bookings path with `wixBookings.getParticipantForm({ serviceId })`, which reads Get Form on the server through `WixFormsService.getRawForm`, and deprecated the Summary surface with a one-time server warning, planning removal "in the next minor". DL #60 then restricted `getParticipantForm` to listed services. The deprecation shipped in published 0.26.5–0.26.8.

## Problem

The public query is still registered (`plugin.yaml:17-18`) and served, so DL #47 risk 3 is still open although nothing in the repo needs it. The Summary helpers are dead weight: a second projection, a second validator and a second posting helper that must be kept in step with the Get Form path (DL #58 had to change both).

## Caller inventory

Searched the whole worktree (excluding `node_modules`, `dist`, `design-log`) for `getFormSummary`, `get-form-summary`, `FormSummary`, `formSummary`, `SummaryField`, `toPostedSummaryValues`, `SUMMARY_FIELD_TYPES`, `'unknown'`.

**Production code (all in wix-forms, all removed):**

| Where                                                                           | What                                                                                                     |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `wix-forms/lib/actions/forms-actions.ts:10-20`                                  | the `wixForms.getFormSummary` query                                                                      |
| `wix-forms/lib/actions/forms-actions.ts:49-73`                                  | `warnGetFormSummaryDeprecated`, `requireSummaryFormId` (used only by the query)                          |
| `wix-forms/lib/actions/get-form-summary.jay-action`                             | action metadata                                                                                          |
| `wix-forms/plugin.yaml:17-18`                                                   | action registration                                                                                      |
| `wix-forms/package.json:5` (`description` mentions it), `:39` (`exports` entry) | package surface                                                                                          |
| `wix-forms/lib/index.ts:7,15,17,135`; `lib/index.client.ts:6,14,16,95`          | exports of `getFormSummary`, `validateFormSummaryField`, `toPostedSummaryValues`, `FormFieldSummaryView` |
| `wix-forms/lib/wix-apis/get-form-summary.ts`                                    | Wix Summary API call + types                                                                             |
| `wix-forms/lib/services/wix-forms-service.ts:6,11,62,137-155,212-217`           | `getFormSummaryFields`, `summaryWarnedFormIds`, `warnSummaryFieldsNotReturned`                           |
| `wix-forms/lib/services/wix-forms-service-marker.ts:62-63`                      | `getFormSummaryFields` on the public `WixFormsService` interface                                         |
| `wix-forms/lib/utils/project-form-fields.ts:2,5,36,234-290,373-380`             | `projectFormSummaryFields`, `validateFormSummaryField`, `SUMMARY_FIELD_TYPES`, `summaryPhoneMessage`     |
| `wix-forms/lib/components/submission-values.ts:16,213-226`                      | `toPostedSummaryValues`                                                                                  |
| `wix-forms/lib/types.ts:57-65,76-79`                                            | `FormFieldSummaryView`; the `'unknown'` arm of `UnsupportedFieldView.required`                           |

**Docs / agent-kit (rewritten):** `wix-forms/agent-kit/plugin/wix-forms-setup.md:11,114-120`; `wix-forms/agent-kit/plugin/user-visible-messages.md:130-132`; `wix-forms/docs/01-setup-and-troubleshooting.md:22`; `wix-forms/BACKLOG.md:53-61`.

**Tests (wix-forms):** `test/get-form-summary.test.ts`, `test/summary-phone.test.ts`, `test/forms-actions.test.ts` (whole file is the `getFormSummary` block), `test/wix-forms-service.test.ts:9-10,21,31,118-166`, `test/project-form-fields.test.ts:10,13,181-270`, `test/format-parity.test.ts:6,139-147`, `test/support/form-kinds.ts:5,25-27`, `test/fixtures/form-kinds/booking-form-summary.json`, `test/form-contract-generator.test.ts:30`, and a `getFormSummary: vi.fn()` line in the `forms-actions` mock of eleven interactive/address tests (`wix-form-native-submit`, `-trimmed-values`, `-control-refresh`, `-multiselect`, `-address`, `-submit-outcome`, `-confirmation-focus`, `-validation-timing`, `-page-checks`, `wix-form-slow-render`, `address/per-form-address`).

**No caller:** wix-bookings `lib/` (imports from wix-forms: `WIX_FORMS_SERVICE`, `canonicalFormId`, `RawForm`, `WixFormsService`, `ProjectedForm`, `readFieldKey`, `validateFormField`, `phoneRulesOf`, `toPostedValues`, address helpers — none of the Summary symbols); wix-bookings `test/` (only two doc comments mention `validateFormSummaryField` historically, `participant-phone.test.ts:5`, `participant-phone.interactive.test.ts:5`, left as history); `examples/**` (no hit); no `.jay-html`, `.jay-contract` or other `.jay-action` names it; no other package. `CHANGELOG.md` mentions in released sections are history and stay.

## Prior Art / Adjacent Mechanisms

| Mechanism                        | Where                                                                                                                   | Relevance                                                                                                                                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| DL #51 deprecation               | `forms-actions.ts:10-13`, `types.ts:57`, `project-form-fields.ts:234,268`, marker `:62`                                 | Defines exactly the set being removed.                                                                                                              |
| `wixBookings.getParticipantForm` | wix-bookings `lib/actions/bookings-actions.ts`, `get-participant-form.jay-action`                                       | The replacement; reads `WixFormsService.getRawForm`.                                                                                                |
| Earlier action removal           | DL #40 retired the generic `wix-form` contract and added a validator error for it (`plugin.yaml` validator description) | A validator was justified there because a page's **contract binding** in `.jay-html` is not type-checked. An action call is TypeScript (see below). |
| Breaking-change convention       | `wix-forms/CHANGELOG.md` `## Unreleased` → `### Breaking` (numbered items with a migration line)                        | Reused.                                                                                                                                             |

**Null hypothesis:** this log adds no API; it only deletes. The one non-deletion, narrowing `required`, is justified in TL;DR 3.

## Q&A

- **Q1. Does anything wix-bookings needs live only in the removed code?** No. `phoneCountryMessage` is shared with `checkFormField` (kept); `postedPhone` is shared with `toPostedValues` (kept, its signature `(value, rules: PhoneRules | undefined)` unchanged); `checkPhone`/`callingCodesOf` stay used by `checkFormField`. `formIdPathSegment` stays used by `get-form.ts`. After removal `tsc` over wix-forms and wix-bookings is the proof (Verification).
- **Q2. Is one release of deprecation honoured?** At runtime, yes: the warning shipped in published 0.26.5 through 0.26.8 (it landed in `1a2541c`, before the 0.26.5 release). It was not in the CHANGELOG, so the removal item says so; this removal lands under `## Unreleased` → `### Breaking`, and the user's release process picks the version.
- **Q3. Why also remove `projectFormSummaryFields` etc., not only the action?** They were deprecated together with it, their only production caller is `getFormSummaryFields`, and keeping exported dead helpers means keeping the Summary API type too. Removing just the action would leave `WixFormsService.getFormSummaryFields` able to call the Summary API in-process, which is the same schema read.
- **Q4. What does an old client get after removal?** jay's dev/production server has no handler for `wixForms.getFormSummary`, so the request is expected to fail with jay's `ACTION_NOT_FOUND` response (HTTP 404, jay dev-server). Checked live in QA (L4) and recorded in Implementation Results. A project that imports `getFormSummary` from `@jay-framework/wix-forms` fails to compile.
- **Q5. Is narrowing `UnsupportedFieldView.required` breaking?** Not for readers (the type they handle shrinks). A third party constructing an `UnsupportedFieldView` with `'unknown'` would fail to compile; noted in the CHANGELOG item.
- **Q6. Comments naming removed symbols?** Any such comment is updated. Re-grep (excluding `node_modules`, `dist`, `.git`) after the change must find the removed names only in `CHANGELOG.md` released sections, design logs, and the two wix-bookings history comments.

## Design

Pure deletion as listed in TL;DR 2, plus:

- `types.ts`: `UnsupportedFieldView.required: boolean` with the doc comment "Wix's `required` flag." and `wixKind`'s comment "`wixKindOf(key)`.".
- `package.json` `description`: "Wix Forms package for Jay Framework — dynamic form schemas, form rendering, and the form schema service for cross-plugin use". Not a version or dependency change.
- `wix-forms-setup.md`: drop the `getFormSummary` bullet (line 11) and the "`getFormSummary` is deprecated" paragraph (114-120); line 5 "Per-form headless contracts (one per Wix form) and two server actions:" becomes "Per-form headless contracts (one per Wix form), the form schema service and one server action:". `user-visible-messages.md`: drop the `## getFormSummary (deprecated)` section. `docs/01-setup-and-troubleshooting.md:22`: drop the trailing "`getFormSummary` is deprecated." sentence.
- CHANGELOG item (appended as the next number under `### Breaking`):
  > **`wixForms.getFormSummary` is removed** (it has logged a one-time deprecation warning since 0.26.5, DL #51; that warning was not listed in this changelog). Also removed: `WixFormsService.getFormSummaryFields`, `projectFormSummaryFields`, `validateFormSummaryField`, `toPostedSummaryValues`, the `FormFieldSummaryView` type and the `./get-form-summary.jay-action` export; `UnsupportedFieldView.required` is now `boolean` (`'unknown'` came only from the Summary path). **Migration:** for a booking participant form use `wixBookings.getParticipantForm({ serviceId })` from `@jay-framework/wix-bookings`; validate with `validateFormField` and post with `toPostedValues`. For any other form, read the schema on the server with `WixFormsService.getRawForm(formId)`.

### Agent feedback loop

- **Validation: no.** A removed action can be referenced in two ways. (a) Importing `getFormSummary` from the package: a TypeScript error at build, deterministic already. (b) A hand-written fetch to `/_jay/actions/wixForms.getFormSummary`: not statically discoverable in a useful way, and fails loudly at runtime (unknown action). A `validate-plugin`/`jay-stack validate` rule for "removed action still referenced" would be a jay framework feature (generic stale-action detection), and jay is upstream; not warranted for one action with zero callers.
- **Agent-kit: update, no new guide.** Remove every mention that tells an agent the action exists (files above). The replacement path is already documented in `wix-forms-setup.md` §"Cross-plugin use" and wix-bookings' own guides.

## Implementation Plan

1. **Red:** add `test/removed-get-form-summary.test.ts`: (a) `import * as server from '../lib/index'` and `'../lib/index.client'` have no `getFormSummary`, `validateFormSummaryField`, `toPostedSummaryValues`; (b) `plugin.yaml` parsed with `js-yaml` (a wix-forms dependency) has no action named `getFormSummary`; (c) `package.json` `exports` has no `./get-form-summary.jay-action`; (d) build the service with the same factory `wix-forms-service.test.ts` uses and assert `'getFormSummaryFields' in service` is false (removal from the `WixFormsService` interface in the marker is proven by `build:check-types`: the generator-test stub and the service implementation fail to compile if they disagree with the marker). Run: fails.
2. Delete/edit the production code (TL;DR 2-3, Design).
3. Delete/edit tests (TL;DR 5). The new test goes green.
4. Docs, agent-kit, BACKLOG, CHANGELOG; appended notes in DL #47, #49.
5. Gates (`LC_ALL=en_US.UTF-8`): wix-forms `yarn build` (includes `validate-plugin`), `build:check-types`, `yarn test`; wix-bookings build (consumes wix-forms `dist`), `build:check-types`, tests; examples `npm run validate` for those depending on wix-forms/wix-bookings; root `yarn build`. Re-grep (Q6).
6. Live QA (below), then Implementation Results, status `[Implemented]` here and in `readme.md`.

## Examples

✅ `GET /_jay/actions/wixBookings.getParticipantForm?…serviceId=<listed service>` → fields (unchanged).
❌ `GET /_jay/actions/wixForms.getFormSummary?…formId=<guid>` → unknown action (404), no Wix call.
❌ `import { getFormSummary } from '@jay-framework/wix-forms'` → TS2305 at build.

## Trade-offs

- Outside callers of the public query break with no shim; accepted (one release of deprecation, DL #51 Trade-offs).
- Deleting the summary tests loses nothing: they tested only removed code; Get Form path phone/format tests (`format-parity` a–c, `participant-phone*` in wix-bookings) remain.

## Verification Criteria

1. New regression test red before, green after.
2. wix-forms and wix-bookings build, type-check and tests green; examples validate.
3. Re-grep (excluding `node_modules`, `dist`, `.git`) finds removed names only in released CHANGELOG sections, design logs and the two wix-bookings history comments.
4. Live QA on the `jay-forms-qa-studio` testbed (copy, `npm pack` tarballs, port 3004): L1 forms pages render; L2 a visitor submission succeeds (`QA …`, `qa+dl67@example.com`); L3 `/book` shows the participant fields through `getParticipantForm`; L4 `wixForms.getFormSummary` returns unknown action; no server errors.

## Scope pre-mortem

- _A helper turned out to be shared_ → `tsc` fails; keep it, note the deviation.
- _Examples import a removed symbol_ → inventory says none; `npm run validate` catches it.
- Out of scope: any wix-bookings change; any jay change; version bumps.

## Implementation Results (2026-12-08)

Implemented as designed; no design deviations.

- **Red first:** `test/removed-get-form-summary.test.ts` (6 tests) failed 6/6 before the removal (exports present in both entries, `plugin.yaml` listed `getFormSummary`, `package.json` exported the action file, the service had `getFormSummaryFields`), green after. Its `plugin.yaml` check asserts `not.toContain('getFormSummary')` (code-review nit: an exact list would break on any future action).
- **Removed** exactly the TL;DR 2 set; `UnsupportedFieldView.required` narrowed to `boolean`. The stale git-ignored `lib/actions/get-form-summary.jay-action.d.ts` was moved out of the tree.
- **Tests:** wix-forms 867/867 (50 files); wix-bookings 210/210 (18 files); root `yarn test` green. wix-forms `build` (incl. `validate-plugin`) and `build:check-types` clean; wix-bookings `build` and `build:check-types` clean against the new wix-forms `dist`. No example depends on wix-forms or wix-bookings, so no example `validate` applies.
- **Re-grep:** removed names remain only in released CHANGELOG sections and the Behaviour-changes item that now points to Breaking 3, design logs, the new regression test, and the two wix-bookings history comments.
- **CHANGELOG:** `### Breaking` item 3 with the migration note; Behaviour-changes item 1 gains "The Summary helpers named here are now removed (Breaking 3)." (design review round 3 nit).
- **Reviews:** design: three independent rounds (R1 ready with nits; R2 needs-work on the CHANGELOG state, resolved by recording it; R3 clean). Code: one independent review, APPROVED with three nits, all applied.
- **Live QA** (`jay-forms-qa-studio` copy, wix-forms + wix-bookings `npm pack` tarballs, jay 0.26.8, port 3004):
  - L1: `/contact`, `/book`, `/dl55`, `/qa-e2e-types` return 200; agent-kit and validate ran with no errors.
  - L2: visitor submit on `/contact` (`QA DL67`, `qa+dl67@example.com`) → `submitForm` 200, thank-you state shown. The submission was then deleted permanently through the Forms API (200). No dashboard change.
  - L3: `/book` → QA Consultation → first slot → `getParticipantForm` 200; First name, Last name, Email, Phone, message inputs rendered (the API also returns the Multi-line address; the testbed's `/book` page does not bind address parts yet, a known testbed gap). No page errors.
  - L4: `GET` and `POST /_jay/actions/wixForms.getFormSummary` → 404 `ACTION_NOT_FOUND` ("Action 'wixForms.getFormSummary' is not registered").
- DL #47 and DL #49 got an appended follow-up note; `BACKLOG.md` item removed.
