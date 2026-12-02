# 58 - Server-Resolved Participant Form for wix-bookings

Status: [Implemented] — design approved at design review (2026-12-02, Option B; Q6 approved); implemented 2026-12-02. **Live QA passed 2026-12-02 (5/5); exports bug found and fixed.**

Retires **accepted residual risk 3 of DL #47** ("`getFormSummary` returns the field schema of any form GUID on the site; retired by the bookings Phase 2 query") and is the **Phase 2** that DL #49 §4 and Q5 tracked. Packages: `@jay-framework/wix-bookings` (new query, owner) and `@jay-framework/wix-forms` (deprecate the public `getFormSummary` query). Paths are relative to `packages/`. Line numbers are for branch `bookings-participant-form-query` at `origin/main` `8e543b0`. jay is referenced only by its public surface (`@jay-framework/fullstack-component`: `makeJayQuery`, `withServices`, `withCaching`, `ActionError`, `createJayService`, `makeJayInit`; `@jay-framework/stack-server-runtime`: `getService`, `registerService`). jay behaviour cited below (status codes, cache headers, ActionError detection, plugin init ordered by `package.json` dependencies) was read from jay's current source, not the version this repo pins (`@jay-framework/fullstack-component ^0.26.4`); **re-check it against the pinned version at implementation** (Phase 1 tests cover the parts we rely on).

## Decisions for the Implementer (TL;DR)

- **New query `wixBookings.getParticipantForm`**, input `{ serviceId: string }`, output `{ fields: FormFieldSummaryView[] }`. The **server** reads the service from Wix, takes its `form.id`, and loads the summary fields. The browser never sends a form id.
- **No new wix-forms surface.** The server uses the already exported `WIX_FORMS_SERVICE.getFormSummaryFields(formId)` (`wix-forms/lib/services/wix-forms-service.ts:68-80`, exported at `wix-forms/lib/index.ts:26-29`).
- **New server-only service, not a new method on `WixBookingsService`.** `createWixBookingsService(wixClient, config)` is shared with the browser context (`contexts/wix-bookings-context.ts:153`; doc comment at `create-wix-bookings-service.ts:51`), where no `WIX_FORMS_SERVICE` exists. So the participant-form logic lives in a new server-only file `services/participant-form-service.ts`: `createParticipantFormService({ wixClient, config, formsService, now?, maxEntries?, ttlMs? })`, registered under a new marker `WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE`. The marker and the `ParticipantFormService` interface live in their own file `services/participant-form-service-marker.ts`, mirroring `wix-bookings-service-marker.ts` (imported at `bookings-actions.ts:2`); the action imports **only** the marker file, so the client import graph (`index.client.ts` → `bookings-actions.ts`) never pulls the resolver. It is built and registered **in `init.ts` `withServer`** (`init.ts:10-18`), with `getService(WIX_FORMS_SERVICE)` — wix-forms' init runs first because jay sorts plugin inits by `package.json` dependencies and wix-bookings depends on wix-forms (`wix-bookings/package.json:53`). **`provideWixBookingsService` (public, `index.ts:9`), `WixBookingsService` and the browser context are unchanged** — no breaking change, and the browser instance never gains the method.
- **One helper, one contract:** `getParticipantFields(serviceId): Promise<FormFieldSummaryView[] | undefined>`. `undefined` = not a visible service (missing, hidden, or not of `config.bookingAppId` — the `listServices` rule, `create-wix-bookings-service.ts:57-62`). Default-form service (all-zero id → `''` via `participantFormId`, `utils/format.ts:34-37`) → `[]`. It **rejects with a plain `Error`** on any Wix failure, including the forms service's own "no usable fields" error for an empty summary (`wix-forms-service.ts:76-78`). It never throws `ActionError`.
- **One throw site:** only the **action** throws `ActionError`. `requireServiceId` → `INVALID_INPUT`; `undefined` → `SERVICE_NOT_FOUND`; the `try/catch` wraps **only** the `getParticipantFields` call and rethrows as `FORM_UNAVAILABLE` — so `INVALID_INPUT` and `SERVICE_NOT_FOUND` are never rewrapped.
- **HTTP:** jay maps **every** `ActionError` to **422** whatever its code (400 only for jay's own request errors; any other thrown error → `INTERNAL_ERROR` 500). All three codes above are 422 with fixed generic messages (no Wix text, no form id). The client already shows `FORM_UNAVAILABLE` for any failure (`booking-flow.ts:228-232`). The query never answers 500 for expected failures.
- **Default form → `{ fields: [] }`**, and the client keeps its built-in fields. The client still short-circuits on `service.formId === ''` (`booking-flow.ts:214-217`), so default-form services cost no call.
- **Caching — two layers.** (1) `.withCaching({ maxAge: 300 })`, as `listServices` (`bookings-actions.ts:6`): in jay this only sets `Cache-Control: max-age=300` on a **successful GET** (browser/CDN hint; errors get no header). (2) A **per-instance memo** in the closure of `createParticipantFormService`: `serviceId → Promise<fields>`, TTL 300 s, max 200 entries, oldest-inserted evicted when full, expired entries deleted on read, clock (`now`), size and TTL injected. The **promise** is memoized so concurrent misses share one Wix round trip; it is deleted on rejection and when it resolves `undefined` (failures and non-visible services are never memoized). No module-level state.
- **Auth:** visitor-callable (as today), site client (API key) on the server. No identity: the data is public per *visible* service.
- **No namespace check** on the resolved form (OQ-1 measured: `wix.bookings.v2.bookings`). The form id comes from Wix's own service record, not from the caller.
- **Deprecation path (recommended, Option B):** this release — wix-bookings stops calling `getFormSummary`; `getFormSummary` gets `@deprecated` JSDoc, a one-time server `console.warn`, a CHANGELOG entry under `## Unreleased`, and agent-kit docs drop it. **Next release** — remove the query and its export (caret range `wix-bookings/package.json:53` means an old wix-bookings may meet a new wix-forms).
- **jay-feedback:** agent-kit guide update (yes); validation (no). See §jay-feedback.
- **No version bumps.** CHANGELOG entries under `## Unreleased` only (wix-forms has one; wix-bookings has none — Q6, awaiting product approval).

## Background

The booking flow (`wix-bookings/lib/components/booking-flow.ts:200-232`) loads a service's participant form fields when a visitor picks a slot. It calls the wix-forms public query `getFormSummary({ formId: service.formId })` (`booking-flow.ts:30`, `:219`). `service.formId` comes from `listServices` (`utils/format.ts:65` → `participantFormId`).

`getFormSummary` (`wix-forms/lib/actions/forms-actions.ts:10-16`) is a public, unauthenticated GET query. It checks the id is a GUID (`:39-50`, DL #49) and calls `forms.getFormSummaryFields(formId)` with the site's API-key client, which hits `GET /form-schema-service/v4/forms/{id}/summary` (`wix-forms/lib/wix-apis/get-form-summary.ts:21-30`).

DL #49 deliberately added **no allowlist** to it (Q5) because the participant form's namespace was unmeasured (OQ-1).

### OQ-1 — measured 2026-12-01 (QA testbed, read-only REST calls with the testbed API key)

| Service | `form.id` | Form namespace | Summary fields |
|---|---|---|---|
| QA Consultation (`78ff9d4d-…`) | `bbb199c4-9f44-46e8-baaa-05e101851965` | `wix.bookings.v2.bookings` | 6: first_name, last_name, email, phone, address (`MULTILINE_ADDRESS`), add_your_message |
| DL51 Consent Test (`754260e2-…`) | `265ec6fb-c8e2-4d78-b5de-b356ac7f309f` | `wix.bookings.v2.bookings` | 6 incl. `dl51_consent` (`BOOLEAN`) |
| QA Training Course, Testing Masterclass | `00000000-0000-0000-0000-000000000000` | (the site default "Booking form", also in `wix.bookings.v2.bookings`) | — |

- Booking participant form ids are **lowercase GUIDs**; the namespace is **`wix.bookings.v2.bookings`**, confirming the DL #49 Implementation Results line (`qa-13`).
- `GET /form-schema-service/v4/forms?namespace=wix.bookings.v2.bookings` lists 8 forms on the site (the two above, the default, and five "probe" forms) — i.e. today **anyone can read the schema of all 8** through `getFormSummary`, including forms no visible service uses.
- The service query returns `form: { id }` (plus `mobileSettings` on one service), matching `ServiceForm` (`utils/format.ts:25-28`).

## Problem

1. **Schema leak:** `getFormSummary` returns the field schema of **any** form GUID on the site — wix-forms forms in other namespaces, unused booking forms, probe forms — to any anonymous caller (DL #47 risk 3).
2. **Wrong owner:** the browser decides which form to read. "Service → participant form" belongs to wix-bookings and should be resolved on the server from Wix's own data.
3. **Cost:** one Wix call per anonymous request today (no `withCaching`, `forms-actions.ts:10-12`; jay's `withCaching` would only add a header anyway). A naive service-first query doubles this; the memo (§2) brings repeat requests for a visible service to zero.

## Prior Art / Adjacent Mechanisms

| Mechanism | Where | Relevance |
|---|---|---|
| `listServices` query with `withCaching({ maxAge: 300 })` | `wix-bookings/lib/actions/bookings-actions.ts:4-10` | The pattern to copy (query + service + caching). |
| `getBookingServiceById` | `wix-bookings/lib/wix-apis/query-services.ts:63-77` | Reads one service by id. **Does not filter `appId` or `hidden`** — the new service must (used today only by `createBooking`, `create-wix-bookings-service.ts:105`). |
| Visibility rule (appId + `!hidden`) | `query-services.ts:43`, `create-wix-bookings-service.ts:60` | Reused: only services the site lists can have their form read. |
| `participantFormId` (all-zero → `''`) | `wix-bookings/lib/utils/format.ts:30-37` | Reused unchanged (DL #49 Correction). |
| `WIX_FORMS_SERVICE.getFormSummaryFields` | `wix-forms/lib/services/wix-forms-service.ts:68-80` | Load + project fields; throws on missing id or empty projection; already exported. |
| Server service built in `init.ts` `withServer` with `getService(...)` | `wix-bookings/lib/init.ts:10-18` | Where the new service is built; `WIX_CLIENT_SERVICE` is fetched the same way. |
| Per-instance lazy cache in a closure | `contexts/wix-bookings-context.ts:140-151` (`settings` promise, reset on failure) | Same shape as the memo: promise cached, cleared on rejection, no module state. |
| Path guard + `formIdPathSegment` | DL #49; `get-form-summary.ts:27` | Still applies on the server path — defense in depth for the Wix-sourced id. |
| `requireSummaryFormId` → `ActionError('INVALID_INPUT')` | `wix-forms/lib/actions/forms-actions.ts:38-50` | Pattern for input errors. |
| `canonicalFormId` (GUID check) | `wix-forms/lib/utils/form-id.ts` | Not exported from the package index; the service id check uses a local GUID check (Q4). |
| `isSubmittableForm` allowlist | DL #50 | An allowlist on `getFormSummary` would block booking forms (different namespace) — another reason the fix is a bookings-owned query. |
| wix-forms dependency gate in setup | `wix-bookings/lib/setup.ts:30-34` | CLI setup already refuses to configure wix-bookings without wix-forms; runtime wiring is in `init.ts`. |

## Null Hypothesis — every new surface

| New surface | Why an existing primitive is not enough |
|---|---|
| Query `wixBookings.getParticipantForm` | `getFormSummary` takes a form id from the caller — that *is* the leak. `listServices` could embed fields per service, but would add one Wix call per custom-form service to every list render; a per-service lazy query keeps today's call pattern. |
| Service `WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE` (`createParticipantFormService`) | A method on `WixBookingsService` would also exist on the browser instance (shared factory, no forms service there) and would need either a breaking `provideWixBookingsService` signature or a throwing stub. A separate server-only service needs neither, owns its memo, and is testable with injected deps. |
| `isListedService(raw, bookingAppId)` in `query-services.ts` | Not new behaviour: extracts the existing rule so `listServices` and the new service share one definition. |
| `.jay-action` file `get-participant-form.jay-action` + `plugin.yaml` action and service entries | Every bookings action and service is listed in `plugin.yaml`; agents discover them there. |
| Error code `SERVICE_NOT_FOUND` | No existing code means "this service id is not a visible service"; `INVALID_INPUT` is reserved for malformed input. |
| No new wix-forms export | `WIX_FORMS_SERVICE` is already exported. |

## Questions and Answers

- **Q1. Should the query return built-in default fields for default-form services?** No. The client owns `DEFAULT_PARTICIPANT_FIELDS` and short-circuits before calling (`booking-flow.ts:214-217`). The server returns `{ fields: [] }` for that case so a direct caller is not broken; one authoritative representation of the defaults stays in the client.
- **Q2. Why accept `serviceId` and not keep `formId` with an allowlist?** An allowlist of booking forms still leaks unused/probe forms in that namespace (8 vs 2 in use, OQ-1). Only "forms of visible services" is the right set, and only the service record knows it.
- **Q3. Is caching safe, and what does it buy?** Safe: the key is the public service id, the value is public per visible service, there is no identity. Staleness (5 min) matches `listServices`; a dashboard form change shows within 5 minutes. What it buys: `withCaching` only sets `Cache-Control` on successful GETs (an attacker ignores it). The server memo caps Wix load for visible services: repeat calls cost 0 Wix calls for 5 min. See §2 Security for random GUIDs and hidden-service staleness.
- **Q4. How is `serviceId` validated?** Trim + GUID regex (Wix service ids are GUIDs, OQ-1 table) in the action, before any Wix call; non-GUID → `INVALID_INPUT`. It also keeps the id safe in the Wix query body (it is a JSON filter value, not a path, so no path risk).
- **Q5. Can `getFormSummary` just be removed now?** Not safely: wix-bookings declares `"@jay-framework/wix-forms": "^0.26.4"`, so a site could get a new wix-forms with an old wix-bookings that still calls it. Deprecate one release, remove the next (Option B). The residual risk stays open for one release; this is the accepted cost.
- **Q6. wix-bookings has no CHANGELOG.** **Awaiting product approval.** Create `wix-bookings/CHANGELOG.md` containing only `## Unreleased`, or record the change only in wix-forms' CHANGELOG? *Proposed:* create it (no version heading). The implementer must not create it until this is approved.
  **Answer (approved at design review, 2026-12-02):** create `wix-bookings/CHANGELOG.md` containing only an `## Unreleased` section describing `getParticipantForm`.
- **Q7. Should the deprecated `getFormSummary` also get `withCaching` meanwhile?** No — it is going away; adding behaviour to it is scope creep.
- **Q8. Does the summary keep dropping non-text fields (Address, Boolean)?** Yes, out of scope here: projection is unchanged (`projectFormSummaryFields`). OQ-1 shows the summary *does* carry `MULTILINE_ADDRESS` and `BOOLEAN`; that gap is a separate follow-up.

## Design

### 1. Query (`wix-bookings/lib/actions/bookings-actions.ts`)

```ts
export const getParticipantForm = makeJayQuery('wixBookings.getParticipantForm')
    .withServices(WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE)
    .withCaching({ maxAge: 300 })
    .withHandler(async (input: { serviceId?: string }, participantForms) => {
        const serviceId = requireServiceId(input.serviceId); // ActionError INVALID_INPUT
        const fields = await loadFieldsOrUnavailable(participantForms, serviceId);
        if (!fields) throw new ActionError('SERVICE_NOT_FOUND', 'This booking service is not available.');
        return { fields }; // [] for a default-form service
    });

async function loadFieldsOrUnavailable(participantForms, serviceId) {
    try {
        return await participantForms.getParticipantFields(serviceId);
    } catch (error) {
        console.error('[wix-bookings] getParticipantForm: participant form could not be loaded', error);
        throw new ActionError('FORM_UNAVAILABLE', 'Participant form is not available.');
    }
}
```

- `requireServiceId`: trim; missing or not a GUID → `ActionError('INVALID_INPUT', 'serviceId must be a booking service id.')`.
- `loadFieldsOrUnavailable` wraps **only** `getParticipantFields`; any rejection (service query failure, summary failure, empty summary) becomes `FORM_UNAVAILABLE` with the fixed message. The original error is logged server-side with `console.error` (fixed message plus the caught error object), never returned. The log line contains no caller input beyond the already GUID-validated `serviceId` that may appear inside Wix's own error text; the raw request input is never logged.
- Output: `{ fields: FormFieldSummaryView[] }`. `FormFieldSummaryView` is exported from both wix-forms entries (`wix-forms/lib/index.ts:46`, `index.client.ts:27`). Export the query from `wix-bookings/lib/index.ts` and `index.client.ts` like the other actions; export the marker and `ParticipantFormService` type from `index.ts`.

**Why one marker:** no `makeJayQuery`/`makeJayAction` in this repo uses two markers (only CLI commands do, e.g. `wix-deploy/lib/commands/deploy.ts:39`), so the query injects only the new service, which holds the forms service itself.

### 2. Participant-form service (`services/participant-form-service-marker.ts` + `services/participant-form-service.ts`, new)

```ts
// services/participant-form-service-marker.ts — safe for the client import graph
export interface ParticipantFormService {
    /** undefined = not a visible service; [] = default form; rejects (plain Error) on Wix failure or empty summary. */
    getParticipantFields(serviceId: string): Promise<FormFieldSummaryView[] | undefined>;
}
export const WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE =
    createJayService<ParticipantFormService>('WixBookingsParticipantForm');

// services/participant-form-service.ts — server-only (imported from init.ts withServer and tests)

export function createParticipantFormService(deps: {
    wixClient: WixClient;
    config: WixBookingsConfig;
    formsService: Pick<WixFormsService, 'getFormSummaryFields'>;
    now?: () => number;   // default Date.now
    maxEntries?: number;  // default 200
    ttlMs?: number;       // default 300_000
}): ParticipantFormService
```

Resolution (memo miss):

```ts
async function resolveFields(serviceId) {
    const raw = await getBookingServiceById(wixClient, serviceId);
    if (!raw || !isListedService(raw, config.bookingAppId)) return undefined;
    const formId = participantFormId(raw.form);
    return formId ? formsService.getFormSummaryFields(formId) : [];
}
```

Memo (closure state of one `createParticipantFormService` call — two instances never share entries):

- `entries: Map<serviceId, { promise, storedAt }>`.
- Read: if an entry exists and `now() - storedAt >= ttlMs`, **delete it** and treat as miss; else return its promise.
- Miss: `promise = resolveFields(serviceId)`; if `entries.size >= maxEntries`, delete the first key (oldest inserted); store `{ promise, storedAt: now() }`. Then `promise.then(fields => { if (fields === undefined) entries.delete(serviceId) }, () => entries.delete(serviceId))` (delete only if the entry still holds this promise). The caller awaits the same promise.
- Result: concurrent misses for one id share one Wix round trip; failures and non-visible services are never kept.

Wiring (`init.ts` `withServer`, after `provideWixBookingsService`):

```ts
registerService(
    WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE,
    createParticipantFormService({ wixClient, config, formsService: getService(WIX_FORMS_SERVICE) }),
);
```

`plugin.yaml` `services:` gains `wix-bookings-participant-form` with this marker. `withClient` is unchanged. `RawBookingService` gains `appId?: string` (`query-services.ts:6-21`; present in the Wix response, OQ-1 dump). `isListedService(raw, appId) = !raw.hidden && raw.appId === appId`; `listServices` keeps its query-side appId filter and uses `isListedService` for the `hidden` filter (behaviour unchanged).

**Security:**
- Hidden, other-app and nonexistent services all yield `SERVICE_NOT_FOUND` with one fixed message — no "exists but hidden" oracle.
- Random valid GUIDs cost **one uncached Wix service query each** and are **not rate-limited** — the same per-request cost as today's `getFormSummary`. Accepted residual; memory stays bounded because `undefined` results are not stored. While such a lookup is **pending** its promise does occupy a memo slot and counts toward the 200 cap, so a flood of random GUIDs can evict real entries (forcing refetches); memory is still bounded and FIFO eviction is accepted.
- A memo hit skips the visibility check, so a service hidden in the dashboard keeps serving its (already public until then) form for **up to 300 s**. Accepted: same staleness window as `listServices`' `Cache-Control`, and the data was public a moment before.
- Form ids still reach visitors through `listServices` (`formId`, `utils/format.ts:65`): harmless once `getFormSummary` is removed; during the deprecation release they remain usable against `getFormSummary` — the accepted residual of Option B.

### 3. Client (`booking-flow.ts:219`)

```ts
const result = await getParticipantForm({ serviceId: service.id });
```

Import from `../actions/bookings-actions.js`; drop the `getFormSummary` import (`:30`; `validateFormSummaryField` stays). Everything else in `onSelectSlot` is unchanged.

### 4. Trace (QA Consultation, visitor picks a slot)

1. `onSelectSlot` (`booking-flow.ts:200`) → `service.formId = 'bbb199c4-…'` non-empty → `getParticipantForm({ serviceId: '78ff9d4d-…' })` (GET).
2. Action: `requireServiceId` passes → `participantForms.getParticipantFields('78ff9d4d-…')` → memo miss → `getBookingServiceById` (`query-services.ts:63`) `POST /bookings/v2/services/query` filter `_id` → raw `{ appId: 13d21c63-…, hidden: false, form: { id: 'bbb199c4-…' } }` → listed → `participantFormId` → `'bbb199c4-…'`.
3. `formsService.getFormSummaryFields('bbb199c4-…')` (`wix-forms-service.ts:68`) → path builder (`get-form-summary.ts:27`, GUID + guard) → `GET /form-schema-service/v4/forms/bbb199c4-…/summary` → projected fields (today: first/last/email/phone/message; address dropped). Promise stays in the memo.
4. Action returns `{ fields }`; jay adds `Cache-Control: max-age=300`. Client `setFormFields(...)` (`booking-flow.ts:220-227`) — same shape as today.

Attack: hidden service id → `getParticipantFields` resolves `undefined` → action throws `SERVICE_NOT_FOUND`, no form call. `serviceId: '../x'` → `INVALID_INPUT`, no Wix call.

```mermaid
sequenceDiagram
  participant B as Browser (booking-flow)
  participant Q as wixBookings.getParticipantForm (action)
  participant PF as ParticipantFormService (memo)
  participant FS as WIX_FORMS_SERVICE
  participant W as Wix REST
  B->>Q: GET { serviceId }
  Note over Q: requireServiceId — else ActionError INVALID_INPUT
  Q->>PF: getParticipantFields(serviceId)
  alt memo hit (age < 300 s)
    PF-->>Q: fields
  else memo miss
    PF->>W: POST /bookings/v2/services/query
    W-->>PF: { appId, hidden, form.id }
    alt not listed
      PF-->>Q: undefined (entry dropped)
    else default form
      PF-->>Q: []
    else custom form
      PF->>FS: getFormSummaryFields(formId)
      FS->>W: GET /form-schema-service/v4/forms/{id}/summary
      FS-->>PF: fields (or Error)
      PF-->>Q: fields (or rejection; entry dropped)
    end
  end
  Note over Q: undefined → ActionError SERVICE_NOT_FOUND; rejection → ActionError FORM_UNAVAILABLE
  Q-->>B: 200 { fields } + Cache-Control max-age=300, or 422 { code, generic message }
```

### 5. `getFormSummary` deprecation (Option B, recommended)

| Option | What | Verdict |
|---|---|---|
| A. Remove now | Delete query + exports this release | Breaks old wix-bookings with a new wix-forms (caret range). Rejected. |
| **B. Deprecate one release, remove next** | `@deprecated` JSDoc on `getFormSummary` (`forms-actions.ts:10`) pointing to `wixBookings.getParticipantForm`; one-time `console.warn` on first server call (module-level `let deprecationWarned = false` in `forms-actions.ts`; fixed text naming the replacement only — never the form id or caller input); CHANGELOG `## Unreleased` → "Deprecated"; agent-kit drops it. Removal tracked as a follow-up for the release after. | **Recommended.** |
| C. Keep, add allowlist | — | Still leaks unused booking/probe forms; costs a schema read per call. Rejected. |

The removal follow-up must also delete `getFormSummary` from `wix-forms/lib/index.ts:7`, `index.client.ts:6`, its tests, and the `user-visible-messages.md:109` heading, and record DL #47 risk 3 as **retired** in this log's Implementation Results.

### Examples

✅ `getParticipantForm({ serviceId: service.id })`
❌ `getFormSummary({ formId: service.formId })` — caller picks the form.

## Implementation Plan

**Phase 1 — red first.**

0. Re-check the jay behaviour this log relies on (ActionError → 422, `Cache-Control` only on successful GET, dependency-sorted plugin init, `.method`/`.services` on query objects) against the pinned `@jay-framework/fullstack-component ^0.26.4` actually installed; record any deviation in Implementation Results before writing code.

*wix-bookings `test/participant-form-service.test.ts`* (vitest; mocks `wixFetch` like `wix-bookings-service.test.ts`; fake `formsService`; fake clock). Fixture `test/fixtures/participant-form/service-query-response.json` shaped like the real Wix response (`appId`, `hidden`, `form.id`, `mobileSettings`).
1. listed service with custom form → resolves the fake forms service's fields; `getFormSummaryFields` called with `bbb199c4-…` (fixture).
2. hidden service → resolves `undefined`; `getFormSummaryFields` not called.
3. service of another `appId` → resolves `undefined`.
4. missing service (empty query result) → resolves `undefined`.
5. all-zero form id → resolves `[]`; `getFormSummaryFields` not called.
6. `getFormSummaryFields` rejects (Wix failure, or "no usable input fields" for an empty summary) → rejects with a plain `Error`, not an `ActionError`.
7. memo: second call within TTL → no second `wixFetch`; two concurrent calls → one `wixFetch`; at TTL → refetch and the expired entry is gone; a rejected call and an `undefined` result are not stored (next call refetches); a stale promise that rejects (or resolves `undefined`) **after its entry was replaced** (expired and refetched) does not delete the new entry.
8. memo bounds: with `maxEntries: 2`, inserting a third id evicts the **first inserted**, keeps the second; two instances from separate `createParticipantFormService` calls do not share entries.

*wix-bookings `test/get-participant-form.test.ts`* (calls `getParticipantForm.handler(input, fake)` as `wix-forms/test/forms-actions.test.ts:27` does).
9. `getParticipantForm.services` deep-equals `[WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE]`, `getParticipantForm.method` is `'GET'`, and the handler calls the injected fake's `getParticipantFields` with the trimmed id.
10. non-GUID / missing `serviceId` → `ActionError` `INVALID_INPUT`; fake not called.
11. fake resolves `undefined` → `ActionError` `SERVICE_NOT_FOUND` with the fixed message; fake resolves `[]` → `{ fields: [] }`.
12. fake rejects with `Error('… bbb199c4-…')` (covers Wix failure and the empty-fields error) → `ActionError` `FORM_UNAVAILABLE`, message equals the fixed text and contains no form id.

*wix-forms `test/forms-actions.test.ts`* (existing file).
13. two `getFormSummary.handler` calls → `console.warn` called exactly once; text contains no form id. The warn-once flag is module-level, so the test isolates module state: `vi.resetModules()` then `await import('../lib/actions/forms-actions')` inside the test (spy installed before the import), so earlier `getFormSummary` calls in the file cannot pre-fire the warning.

Client change (`booking-flow.ts`) is checked by grep in Verification (no booking-flow unit harness exists in `wix-bookings/test`).

Run: all red (service, marker and query do not exist; no warning yet).

**Phase 2 — implement** §1–§3 and the `init.ts` wiring; tests 1–12 green. Add `get-participant-form.jay-action`, the `plugin.yaml` action and service entries; export from both indexes.

**Phase 3 — deprecate** §5 in wix-forms (test 13 green); CHANGELOG under `## Unreleased` (wix-forms: Deprecated; wix-bookings: per Q6). Update agent-kit (citations verified): `wix-bookings/agent-kit/plugin/wix-bookings-setup.md:15,135`; `wix-bookings-troubleshooting.md:40-45`; `wix-forms/agent-kit/plugin/wix-forms-setup.md:1,10,106-117`; `wix-forms/agent-kit/plugin/user-visible-messages.md:109-111` (heading names `getFormSummary` for bookings — retitle to the summary validator, mark the query deprecated).

**Phase 4 — verify** (below), `/demo-feature` video at workspace root, update this log's status and the index.

## Verification Criteria

- [x] Phase 1 tests red, then green; wix-bookings and wix-forms suites pass; root `yarn test`, `build:check-types`, `validate-plugin` for both packages. The `get-participant-form.jay-action` output schema declares `fields[]` (the `FormFieldSummaryView` shape), so `validate-plugin` checks it.
- [x] `grep -rn participant-form-service lib/index.client.ts lib/actions` (wix-bookings) matches only `participant-form-service-marker`.
- [x] `grep -rn getFormSummary wix-bookings/lib` → no match, and `grep -n "getParticipantForm({ serviceId: service.id })" wix-bookings/lib/components/booking-flow.ts` matches.
- [ ] **Live QA on the testbed** _(partial: custom-form path verified live 2026-12-02; default-form UI path not driven — no default-form service on the testbed has open slots; server returns `{"fields":[]}` for it)_ (site `4f200321-…`, copy at `qa-testbed/`, packed tarballs): book "QA Consultation" → custom fields shown; network shows `wixBookings.getParticipantForm?serviceId=78ff9d4d-…` and **no** `wixForms.getFormSummary`. "QA Training Course" (default form) → built-in fields, no form request.
- [x] `curl -i` without cookie: `serviceId=../x` → **422** `INVALID_INPUT`, no `Cache-Control`; random GUID → **422** `SERVICE_NOT_FOUND`, no `Cache-Control`; QA Consultation id → 200 with fields and `Cache-Control: max-age=300`. `FORM_UNAVAILABLE`'s body (generic message, no form id, no Wix text) is checked by test 12, since it cannot be forced live without a dashboard change. Memo is checked by tests 7–8.
- [x] Deprecated `getFormSummary` still returns 200 for `bbb199c4-…` and logs one deprecation warning.
- [x] Booking still completes end to end for QA Consultation (visitor, `QA …` data, deleted afterwards).

## Trade-offs

- Two Wix calls per memo miss (service + summary) instead of one; repeat calls for a visible service cost none for 5 min.
- Random/unknown GUIDs cost one service query each, uncached and not rate-limited — same as today; accepted residual.
- A memo hit skips the visibility re-check: a newly hidden service serves its form up to 300 s; accepted.
- A new service and marker instead of a method on `WixBookingsService`: one more registered service, in exchange for no browser stub and no public signature change.
- Per-instance memo state; bounded (200 entries, 300 s), failures never stored.
- Residual risk 3 stays open for one more release (Option B) — in exchange for not breaking mixed versions.
- Defaults stay in the client — the server returns `[]` for default-form services.

## Scope Pre-Mortem

*If this fails, why?*
- `getBookingServiceById` returns a service without `appId` for some setups → every form refused. Mitigation: live check; test 1 uses the field name from the real response.
- `getService(WIX_FORMS_SERVICE)` throws in `init.ts` if wix-forms' init has not run → server init fails loudly at boot (not silently per request). Relies on jay's dependency-sorted init (wix-bookings depends on wix-forms); live QA proves it.
- Service injection differs from assumed → test 9 pins `services` and handler args before Phase 2.
- Cached errors? Not possible: jay sets `Cache-Control` only on success, and the memo drops rejections and `undefined`.
- The pinned jay version differs from the source read here (status mapping, cache headers, init order) → re-check at implementation.

Refused scope creep: fixing dropped non-text fields (Q8), the site default "Booking form" fields, `required` in summaries, an allowlist on `getFormSummary`, rate limiting, removing `getFormSummary` this release.

## jay-feedback

- **Validation → no.** Calling a deprecated query is not a contract/page mistake that `jay-stack validate` can see; the removal next release makes it impossible anyway.
- **Agent-kit guide → yes (plugin agent-kit).** Agents copy "`getFormSummary({ formId })`" from `wix-forms-setup.md` and the bookings guides. Update them to: "participant fields come from `wixBookings.getParticipantForm({ serviceId })`; never pass a form id from the browser." Mark `getFormSummary` deprecated in `wix-forms-setup.md` and `user-visible-messages.md`.

## Implementation Results (2026-12-02)

**Approvals (recorded, Design section unchanged):** the design was approved at design review on 2026-12-02 as written — Option B (deprecate `getFormSummary` this release, remove next). Q6 approved: `wix-bookings/CHANGELOG.md` created with only `## Unreleased`.

**Round-4 reviewer notes folded in:** the marker file imports `FormFieldSummaryView` with `import type` only; the "delete only if the entry still holds this promise" guard covers both the rejection and the `undefined` handler; test 13 asserts only on the warn spy (no `instanceof` after `vi.resetModules`); a test checks the marker file has no runtime import of the resolver or wix-forms; a memo hit may return `[]` (tested).

### Phase 1 step 0 — jay re-check against the installed pinned version

Installed `@jay-framework/fullstack-component`, `stack-server-runtime`, `dev-server` all **0.26.4**. All four behaviours hold:

| Behaviour | Result (installed `dist`) |
|---|---|
| `ActionError` → 422 | `dev-server` `getStatusCodeForError`: `isActionError` → 422 whatever the code; runtime sets `isActionError` when `error.name === 'ActionError'`. ✅ |
| `Cache-Control` only on successful GET | Set when `requestMethod === 'GET' && result.success`. (Also set up front for `.withRequest()` actions — not used by this query.) ✅ |
| Plugin init ordered by deps | `dev-server` and `production-build` run `sortPluginsByDependencies` (DFS over `package.json` dependencies) before init. ✅ |
| `.method` / `.services` / `.handler` on the query | Present on the action definition (`JayActionDefinition`); test 9 uses them. ✅ |

No deviation.

### What was built

- `wix-bookings/lib/services/participant-form-service-marker.ts` (marker + interface), `participant-form-service.ts` (server-only resolver, per-instance promise memo: TTL 300 s, 200 entries, FIFO, injected clock).
- `query-services.ts`: `RawBookingService.appId`, `isListedService` (used by `getParticipantForm` only; see deviation 2).
- `bookings-actions.ts`: `getParticipantForm` (GET, `withCaching({ maxAge: 300 })`, `INVALID_INPUT` / `SERVICE_NOT_FOUND` / `FORM_UNAVAILABLE`); `get-participant-form.jay-action`; `plugin.yaml` action + service; exports from both indexes (marker/type from `index.ts` only).
- `init.ts`: registers the service with `getService(WIX_FORMS_SERVICE)`.
- `booking-flow.ts`: `getParticipantForm({ serviceId: service.id })`; no `getFormSummary` import.
- wix-forms: `@deprecated` JSDoc + warn-once on `getFormSummary`; CHANGELOG "Deprecated" under `## Unreleased`.
- Agent-kit: `wix-bookings-setup.md`, `wix-bookings-troubleshooting.md`, `wix-forms-setup.md`, `user-visible-messages.md` (heading retitled to `validateFormSummaryField`).

### Deviations

1. **Verification grep `grep -rn getFormSummary wix-bookings/lib`** matches `getFormSummaryFields` (the server-side `WIX_FORMS_SERVICE` method the design uses). Checked with a whole-word grep instead (`grep -rnw getFormSummary` → no match).
2. **`listServices` filter** keeps filtering only `!item.hidden`, as the design specifies ("behaviour unchanged"); the server-side query already filters by app id. The first implementation also checked `appId` in memory via `isListedService`, which would drop any service whose record lacks `appId`; code review caught it and it was reverted (see "Review and QA fixes"). The `appId` check stays for `getParticipantForm` only.
3. **Test count:** test 7/8 cases are split into separate `it`s (plus a `[]` memo-hit case and the marker import check), so the red/green counts below are per `it`, not per numbered item.

### Test results

- **Red first:** 25/25 new wix-bookings tests failed (modules missing) and test 13 failed (`warn` called 0 times) before implementation.
- **Green:** whole wix `yarn test` 941/942 passed. The one failure is pre-existing and environmental: `format.test.ts › formatSlotLabel` expects an English month but the machine locale is Hebrew; it passes with `LC_ALL=en_US.UTF-8` (19/19) and fails identically without this change.
- wix-bookings 87/88 (same locale test), wix-forms 578/578. `yarn build` ✅, `yarn build:check-types` ✅, `validate-plugin` ✅ for wix-bookings and wix-forms. No example uses wix-bookings, so examples `validate` was not run.
- Verification greps: `participant-form-service` in `lib/index.client.ts`/`lib/actions` matches only the marker; booking-flow grep matches.

### Live QA (2026-12-02, QA testbed, packed tarballs)

5/5 checks pass:

1. Booking flow calls `wixBookings.getParticipantForm` (network), 5 fields shown; no `wixForms.getFormSummary` request.
2. `curl -i`: QA Consultation → 200 with `Cache-Control: max-age=300`; `serviceId=../x` → 422 `INVALID_INPUT`; random GUID → 422 `SERVICE_NOT_FOUND`; neither 422 carries `Cache-Control`.
3. Deprecated `getFormSummary` → 200 and one deprecation warning.
4. `listServices` returns all 4 services.
5. Full booking → 200 → checkout.

**Finding:** `wix-bookings/package.json` `exports` lacked `./get-participant-form.jay-action`, so the dev server logged `[Actions] Could not resolve .jay-action file "get-participant-form.jay-action"` (the query still worked). Fixed below. A demo video was recorded.

### Review and QA fixes (2026-12-02)

Each fix has a test written first and seen red:

- **Exports bug (QA):** new `test/package-exports.test.ts` checks every `.jay-action` in `plugin.yaml` is exported from `./dist/actions/…` and that the build copies `lib/actions/*.jay-action` there. Red for `get-participant-form.jay-action`; fixed by adding the export.
- **`listServices` (code review, should-fix):** test "should keep visible services whose raw record lacks appId" — red (`[]`); fixed by filtering `!item.hidden` only.
- **`maxEntries < 1` (nit):** `createParticipantFormService` now throws for a bound below 1; test red, then green.
- **Agent-kit (nit):** `wix-bookings-troubleshooting.md` notes a newly hidden service's form may be served for up to 5 minutes (server memo + browser `max-age=300`).

**Results:** `yarn build` ✅ (includes `validate-plugin` for every package). wix-bookings 94/95 — the one failure is the pre-existing locale test (`format.test.ts › formatSlotLabel`); 95/95 with `LC_ALL=en_US.UTF-8`. wix-forms 578/578.

**jay-feedback candidate:** `validate-plugin` passes with the export removed (checked), so jay does not catch "`plugin.yaml` action file not exported by `package.json`". That is a candidate jay validation; this package's test covers it locally until then. jay was not changed.

### Pending

- Verification "QA Training Course (default form) → built-in fields" was not driven in the UI: no default-form service has open slots on the testbed. The server returns `fields: []` for it (covered by tests).
- Removal of `getFormSummary` next release (§5 follow-up); DL #47 risk 3 stays open until then.
