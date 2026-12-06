# 60 - Participant Form: Service Visibility and Errors

**Status:** [Implemented] — live QA passed 2026-12-02 (L1–L7)
**Approval:** design approved as written at design review (2026-12-02); `listSlots` in scope.
**Package:** `@jay-framework/wix-bookings`
**Builds on:** DL #51 (participant form read through Get Form, `wixBookings.getParticipantForm({ serviceId })`). Every DL #51 decision stands; this log only narrows which services the form path (and `listSlots`) accepts and how its refusals surface.

## Decisions for the Implementer (TL;DR)

1. **One visibility rule, shared.** A service is reachable through the form path only if `listServices` would list it: `appId === config.bookingAppId` (Wix query filter, as `queryBookingServices` does) **and** `!hidden` (one exported predicate `isListedService`, used by `listServices` and the new lookup). No second rule. Applied to `getParticipantForm`, `createBooking` and `listSlots`.
2. **New lookup `getListedServiceById(client, serviceId: unknown, bookingAppId)`** in `lib/wix-apis/query-services.ts`: first `requireServiceId(serviceId)` (canonicalise; non-GUID → `ActionError('INVALID_INPUT')`, **before any Wix call**), then filter `{ _id, appId }`, then `isListedService`. Returns the service or `undefined`. The id check lives here as defence in depth for in-process callers of the public `WIX_BOOKINGS_SERVICE` (DL #51 Q15: an object must never reach the query filter), on top of the action-level check. `getBookingServiceById` stays as is for its other caller (`wix-bookings-context.ts:201-202`).
3. **serviceId must be a GUID.** New `canonicalServiceId(raw: unknown): string | undefined` and `requireServiceId(raw: unknown): string` (throws the `INVALID_INPUT` below) in `lib/utils/service-id.ts` (trim, GUID regex, lowercase). Non-GUID → `ActionError('INVALID_INPUT', 'Service ID is not a valid service id.')` in all three handlers (`getParticipantForm`, `createBooking`, `listSlots`). Null / non-object input (`input?.serviceId`) is `INVALID_INPUT` too, never a `TypeError` 500. The canonical id is what goes into the filter.
4. **No existence oracle.** Nonexistent, hidden and other-app services give the **same** result: `getParticipantForm` throws `ActionError('SERVICE_NOT_FOUND', 'Booking service not found.')` (jay maps every `ActionError` to HTTP 422); `createBooking` returns the existing `formUnavailable` / `FORM_UNAVAILABLE` outcome and never calls Wix Create Booking; `listSlots` throws the same `SERVICE_NOT_FOUND` and never calls the Wix availability APIs.
5. **Other failures stay 500.** No form on the service, an invalid form id on the service, and Wix/Get Form failures keep throwing plain `Error` → jay `INTERNAL_ERROR` 500 (getParticipantForm) / `FORM_UNAVAILABLE` (createBooking). They are site or upstream faults, not caller input.
6. **`listSlots` in scope — approved at design review (2026-12-02).** Added after review: without it `listSlots` is an existence/slots oracle for hidden and other-app services. It costs one extra Query Services call per `listSlots` call (sequential, before the slots call); there is no per-instance service cache to reuse (§ Design → listSlots).
7. **Client unchanged.** `booking-flow.ts:342-345` maps any `getParticipantForm` throw to `FORM_UNAVAILABLE`; `booking-flow.ts:308-312` maps any `listSlots` throw to `SlotsFailure.UNKNOWN` with the error's message; a `createBooking` throw goes through `describeBookingError` (`booking-outcome.ts:46-79`) → `BookingFailure.UNKNOWN` (DL #51). A 422 lands in the same branches. `INVALID_INPUT` is only reachable from a page bug; `booking-flow` always sends a listed service's id.
8. **Existing tests migrate, assertions do not.** Seven test files mock `getBookingServiceById` and use non-GUID service ids; they switch to the `getListedServiceById` mock and GUID ids with no change to what they assert, except the expected id-related changes named in Implementation Plan step 1b (old `'Service ID is missing.'` message, the mocked function and id in `toHaveBeenCalledWith`, and `'svc-missing'` becoming the new `SERVICE_NOT_FOUND` red test). The service-level non-string test (`participant-form.test.ts:274-284`) is **kept** but its assertions change on purpose: it now expects `INVALID_INPUT` from the real `getListedServiceById` and no Query Services fetch (step 1b spells out the mocking).
9. **CHANGELOG** entry under `## Unreleased` (Fixed). No version bump.

> **Line citations may drift.** `file:line` references were checked on the design date; the implementer re-anchors each by its symbol (function / test name) rather than trusting the number.

## Background

DL #51 (Phase 1b) moved the participant form behind a bookings-owned query: the page sends a **service id**, the server reads the form id from the service and returns the projected Get Form. An earlier attempt duplicated #51 and was closed; this log is the follow-up hardening on top of what is on `main`.

## Problem

Traced on `main` (`439135d`):

1. **Visibility.** `getBookingServiceById` (`lib/wix-apis/query-services.ts:63-77`) filters only by `_id`. `getParticipantForm` (`lib/services/create-wix-bookings-service.ts:212-221`) and `createBooking` → `checkParticipantForm` (`:121-160`, lookup at `:128`) both use it. So a **hidden** service, or a service owned by **another booking app** on the site, has its participant form readable anonymously, and `createBooking` gets as far as Wix Create Booking for it (whether Wix then accepts it is checked live, L4). `listServices` (`:164-169`) shows neither: query filter `appId` (`query-services.ts:43`) plus `!item.hidden` client-side (`:168`).
2. **Missing service is a 500.** `loadParticipantForm` throws `new Error('Booking service not found.')` (`lib/services/participant-form-source.ts:45`). In jay's action runner a non-`ActionError` becomes `INTERNAL_ERROR` (HTTP 500); only `ActionError` becomes 422 (jay dev-server `getStatusCodeForError`: `isActionError → 422`). A caller mistake is reported as a server fault.
3. **Weak input check.** `getParticipantForm` (`lib/actions/bookings-actions.ts:39-41`, and again at `create-wix-bookings-service.ts:214-216`) only requires a non-empty string; `createBooking` (`bookings-actions.ts:45-49`) checks nothing — a null input is a `TypeError` 500 in `checkParticipantForm`. Any string reaches the Wix query filter.
4. **`listSlots` is an oracle.** `listSlots` (`bookings-actions.ts:14-29`) passes `input` straight to the service (`create-wix-bookings-service.ts:172-209`), which calls `listAvailabilityTimeSlots` (APPOINTMENT, `:179-188`) or `listEventTimeSlots` (CLASS, `:194-203`) with the raw `serviceId`. No GUID check, no visibility check: an anonymous caller learns that a hidden or other-app service exists and reads its free slots.

## Prior Art / Adjacent Mechanisms

| Mechanism                        | Where                                                                                                      | Reuse                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listServices` visibility        | `query-services.ts:27-43` (appId in query), `create-wix-bookings-service.ts:166-169` (`!hidden` at `:168`) | **The rule.** Extract `!hidden` into `isListedService`; reuse the `appId` filter shape.                                                                   |
| `canonicalFormId` GUID check     | `wix-forms/lib/utils/form-id.ts` (public export)                                                           | Same regex and canonicalisation; not reused directly because its name and docs are form-specific. A 3-line local `canonicalServiceId` keeps names honest. |
| `ActionError('INVALID_INPUT')`   | `bookings-actions.ts:40`                                                                                   | Same pattern, stricter check.                                                                                                                             |
| `formUnavailable` outcome        | `create-wix-bookings-service.ts:133-142`                                                                   | createBooking's existing "form could not load" result; unchanged (DL #51: form problems are returned, not thrown).                                        |
| Slug lookup with `hidden: false` | `wix-bookings-context.ts:193`                                                                              | Shows hidden services are already excluded on the page route. Not touched.                                                                                |

**Null hypothesis — change nothing.** Rejected: the hidden/other-app leak contradicts the "service id only resolves what the site lists" premise of DL #51, and a 500 for a bad id pollutes server error logs and alerts with caller noise. **Weaker alternative — only filter `hidden` in the existing `getBookingServiceById`:** rejected, it would change `serviceById` in the context too (out of scope) and misses other-app services.

## Q&A

**Q1. Same code for hidden, other-app and nonexistent?** Yes. Distinguishing them tells an anonymous caller that a hidden service exists. One code, one message, one status.

**Q2. Why `SERVICE_NOT_FOUND` and not `INVALID_INPUT`?** The id is well-formed; it just names nothing the site lists. Separate codes let the page tell a bug (INVALID_INPUT) from a stale link (SERVICE_NOT_FOUND). Neither reveals existence.

**Q3. Should "no form", "bad form id" and Wix failures become 4xx?** No. The caller cannot fix them; they mean the site's setup or Wix is wrong, which is what 500 + `INTERNAL_ERROR` + a server log is for. The client already shows `FORM_UNAVAILABLE` for any failure, so users see no difference. Consistent with DL #51 ("every failure throws; callers decide").

**Q4. Why does createBooking not throw `SERVICE_NOT_FOUND`?** DL #51 fixed its contract: form-loading problems are a returned `formUnavailable` outcome, never a throw. Only malformed input (non-GUID) is an `ActionError`, matching `getParticipantForm`.

**Q5. Should the context's `serviceById` adopt the rule?** Out of scope (it serves page rendering, not the anonymous query). Recorded in the pre-mortem.

**Q6. Why put `listSlots` in scope?** Q1's "no existence oracle" is false while `listSlots` answers for any id: slots for a hidden service prove it exists. Same rule, same codes as `getParticipantForm`. Approved at design review (2026-12-02) as a scope addition.

**Q7. Run the listSlots lookup in parallel with the slots call?** No. Sequential keeps the rule simple (no Wix availability call for an unlisted id, so nothing about it is fetched or logged) and the cost is one Query Services round trip on a user-triggered call that is not cached today. `listServices` is cached only at the action level (`withCaching({ maxAge: 300 })`, `bookings-actions.ts:8`) as a whole list; the service has no per-instance service cache to reuse, and adding one is not worth a second cache for one query.

## Design

### Shared predicate and lookup — `lib/wix-apis/query-services.ts`

```ts
// RawBookingService is unchanged: the appId half of the rule is in the Wix filter, so the predicate never reads appId.
/** The services the site lists (DL #60): the configured booking app's, and not hidden. */
export function isListedService(service: RawBookingService): boolean {
    return !service.hidden;
}

/** A listed service by id, or undefined when it is missing, hidden or another app's. */
export async function getListedServiceById(
    client: WixClient,
    serviceId: unknown,
    bookingAppId: string,
): Promise<RawBookingService | undefined> {
    const id = requireServiceId(serviceId); // throws ActionError INVALID_INPUT before any Wix call
    // POST /bookings/v2/services/query, filter { _id: serviceId, appId: bookingAppId }, limit 1
    const service = /* result.services?.[0] */;
    return service && isListedService(service) ? service : undefined;
}
```

`listServices` (`create-wix-bookings-service.ts:168`) becomes `.filter(isListedService)`. The appId half of the rule lives in both queries' filters (same shape as `query-services.ts:43`), the hidden half in the predicate. A unit test pins that both callers exclude the same fixture set.

### Service id — `lib/utils/service-id.ts`

`canonicalServiceId(raw: unknown): string | undefined` — non-string → undefined; trim; GUID regex without `m`; lowercase. `requireServiceId(raw: unknown): string` — `canonicalServiceId` or throw `ActionError('INVALID_INPUT', 'Service ID is not a valid service id.')`. Used by the actions and by `getListedServiceById`.

### Actions — `lib/actions/bookings-actions.ts`

- `getParticipantForm` (`:35-43`): `const id = canonicalServiceId(serviceId); if (!id) throw new ActionError('INVALID_INPUT', 'Service ID is not a valid service id.');` then `bookings.getParticipantForm(id, forms)`.
- `createBooking` (`:45-49`): same check on `input?.serviceId` (null / non-object input → `INVALID_INPUT`), then pass `{ ...input, serviceId: id }`.
- `listSlots` (`:14-29`): same check on `input?.serviceId`, then `bookings.listSlots({ ...input, serviceId: id })`.

### Service — `lib/services/create-wix-bookings-service.ts`

- `getParticipantForm` (`:212-221`): replace the string check (`:214-216`) — its job moves into `getListedServiceById`, which throws `INVALID_INPUT` before any Wix call for any in-process caller (same protection for `listSlots` and `createBooking`). `const service = await getListedServiceById(wixClient, serviceId, config.bookingAppId); if (!service) throw new ActionError('SERVICE_NOT_FOUND', SERVICE_NOT_FOUND_MESSAGE);` then `loadParticipantForm(service, forms)` as today.
- `checkParticipantForm` (`:128`): use `getListedServiceById`. Today the lookup sits **inside** the `try` (`:127-131`), whose catch turns every error into `formUnavailable` — so a lookup `INVALID_INPUT` would be swallowed. Therefore call `requireServiceId(input?.serviceId)` **above the `try`** so a non-GUID id from an in-process caller throws `INVALID_INPUT` out of `createBooking`, and pass the canonical id to `getListedServiceById` inside the `try` (its own check then always passes); `undefined` falls into the existing catch path via `loadParticipantForm`'s `!service` throw (`participant-form-source.ts:45`) → `formUnavailable` / `FORM_UNAVAILABLE`, Wix Create Booking not called. The log line keeps `serviceId` only.
- `loadParticipantForm` unchanged; its `!service` branch becomes defensive.
- `listSlots` (`:172-209`): first `const service = await getListedServiceById(wixClient, serviceId, config.bookingAppId); if (!service) throw new ActionError('SERVICE_NOT_FOUND', SERVICE_NOT_FOUND_MESSAGE);` then the existing slots code unchanged. Wix Query Services failures stay plain `Error` → 500.

### Error contract

| Case                                                 | `getParticipantForm`                     | `createBooking`                                                 | `listSlots`                                                        |
| ---------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| input null / serviceId not a GUID / not a string     | 422 `INVALID_INPUT`                      | 422 `INVALID_INPUT`                                             | 422 `INVALID_INPUT`                                                |
| nonexistent, hidden, or other app's service          | 422 `SERVICE_NOT_FOUND` (identical body) | 200 `formUnavailable` / `FORM_UNAVAILABLE`, no Wix booking call | 422 `SERVICE_NOT_FOUND` (identical body), no Wix availability call |
| no form / bad form id on service                     | 500 `INTERNAL_ERROR` (unchanged)         | `FORM_UNAVAILABLE` (unchanged)                                  | n/a                                                                |
| Wix Query Services / Get Form / availability failure | 500 `INTERNAL_ERROR` (unchanged)         | `FORM_UNAVAILABLE` (unchanged)                                  | 500 `INTERNAL_ERROR` (unchanged)                                   |

Client effect (`booking-flow.ts`): `getParticipantForm` throw → `FORM_UNAVAILABLE` (`:342-345`); `listSlots` throw → `SlotsFailure.UNKNOWN` + the error message (`:308-312`), so a stale link shows "Booking service not found." as the slots message — acceptable for a service the site no longer lists; `createBooking` throw → `describeBookingError` → `BookingFailure.UNKNOWN` (`booking-outcome.ts:75-78`).

`SERVICE_NOT_FOUND_MESSAGE = 'Booking service not found.'` exported from `lib/utils/booking-outcome.ts` next to `FORM_UNAVAILABLE_MESSAGE`.

## Implementation Plan (red first)

1. **Red tests** (fail on `main`):
   - `test/query-services.test.ts`: `getListedServiceById` sends `{ _id, appId }`; returns undefined for a hidden fixture; for the other-app case it asserts the **sent filter carries `appId: bookingAppId`** and that an empty Wix result gives undefined (the filtering itself is Wix's); `isListedService` true/false; `listServices` and the lookup agree on a mixed fixture set.
   - `test/participant-form.test.ts` (or the service test): `getParticipantForm` → `ActionError` `SERVICE_NOT_FOUND` for empty result, hidden, other-app, with **equal** code and message across the three; non-GUID (`'abc'`, `{}`, `' '`, GUID + `'\n'`) → `INVALID_INPUT`; upper-case GUID is lowercased into the filter.
   - `test/create-booking-validation.test.ts`: hidden / other-app service → `formUnavailable` and the Create Booking fetch is **never** called; non-GUID → `INVALID_INPUT`; `createBooking.handler(null)` and `(undefined)` → `INVALID_INPUT` (not a `TypeError`).
   - `test/wix-bookings-service.test.ts` (listSlots): empty / hidden / other-app lookup → `SERVICE_NOT_FOUND` with equal code and message, and neither availability API is called; listed service → slots as today, lookup filter `{ _id, appId }`; action-level non-GUID and null input → `INVALID_INPUT`.
     1b. **Migrate existing tests (no assertion changes).** These files mock `getBookingServiceById` and switch to mocking `getListedServiceById`: `test/booking-flow.interactive.test.ts`, `test/create-booking-validation.test.ts`, `test/participant-form.test.ts`, `test/participant-phone.interactive.test.ts`, `test/create-booking-address.test.ts`, `test/participant-phone.test.ts`, `test/wix-bookings-service.test.ts`. Their fixture service ids (e.g. `'svc-qa'`) become GUIDs, since the actions now reject non-GUIDs — e.g. `create-booking-validation.test.ts:183-190` calls `createBooking.handler` with `serviceId: 'svc-qa'` and would otherwise throw `INVALID_INPUT`. `wix-bookings-service.test.ts` drives the service's `listSlots`, so it also mocks the lookup for those tests (`booking-flow.interactive.test.ts:26` mocks the whole actions module, so it needs no lookup mock for `listSlots`). What each test asserts stays the same, except these expected id-related changes (grep of `test/` for `toHaveBeenCalledWith` / `'svc-` on the design date; re-grep when implementing):
   - `participant-form.test.ts:183` — `expect(mockGetBookingServiceById).toHaveBeenCalledWith(mockClient, 'svc-qa')` → the `getListedServiceById` mock called with `(mockClient, <GUID>, <bookingAppId>)`.
   - `participant-form.test.ts:325` — `bookings.getParticipantForm` called with `'svc-1'` → the GUID fixture id (the action passes the canonical id).
   - `participant-form.test.ts:269` — `'svc-missing'` with a mocked `undefined` lookup expecting a plain `Error('Booking service not found.')` → a GUID with an `undefined` lookup result expecting `ActionError` code `SERVICE_NOT_FOUND`; this is the new red test of step 1, not a migrated one.
   - `participant-form.test.ts:274-284` — kept, assertions change: expects `ActionError` `INVALID_INPUT` (not `'Service ID is missing.'`) and no Query Services fetch (not `mockGetBookingServiceById` not called).
   - `wix-bookings-service.test.ts:174-182` (round-4 review) — `listAvailabilityTimeSlots` called with `serviceId: 'svc-1'` → the GUID fixture id.
     No other test asserts on the service id passed to the lookup.
     **Canonical id downstream (round-4 review).** After the id check, the canonical id is what every in-process step uses: the service's `listSlots` passes it to `listAvailabilityTimeSlots` / `listEventTimeSlots`, and `createBooking` passes it to `bookAndCheckout` (`slotData.serviceId`). Tested with an upper-case, padded id.

   **Mocking for real-lookup tests.** `participant-form.test.ts:14` mocks the whole `query-services` module, so the non-GUID tests cannot reach the real `getListedServiceById`. Change the mock to a partial one: `vi.mock('../lib/wix-apis/query-services.js', async (importActual) => ({ ...(await importActual()), getBookingServiceById: vi.fn() }))`, keep `getListedServiceById` mocked per test with `vi.mocked(...).mockImplementation` / restore to the actual via `vi.importActual` in the non-GUID tests, and stub `wixFetch` by mocking `@jay-framework/wix-server-client/client` (the import at `query-services.ts:2`; the `:11` mock is only `stack-server-runtime`) to assert it is **not** called. The same partial-mock + `wixFetch` stub applies to the in-process non-GUID tests of the service's `listSlots` and `createBooking` (in `wix-bookings-service.test.ts` / `create-booking-validation.test.ts`).
   - Each test carries the bug doc comment (expected vs actual, "DL #60").

2. Implement Design; tests green; `yarn test` in wix-bookings, `yarn build`.
3. CHANGELOG `## Unreleased` → Fixed: hidden/other-app services no longer expose a participant form or slots, nor accept a booking; bad service ids are 422.
4. Live QA (below), demo video at the workspace root, then flip status to `[Implemented]` with Implementation Results.

## Verification Criteria

- **Unit:** all red tests above green; existing tests migrated per step 1b (GUID ids, `getListedServiceById` mock) with no change to what they assert, except the id-related changes listed in step 1b.
- **Live QA** on the QA testbed copy (`qa-testbed/`, "Jay Forms QA Studio", service "QA Consultation"; packed tarballs of the branch; visitor session):
  - [x] L1 listed service: `/book` → slot → participant fields render; `getParticipantForm` 200.
  - [x] L2 `getParticipantForm?serviceId=not-a-guid` → 422 `INVALID_INPUT`.
  - [x] L3 random GUID → 422 `SERVICE_NOT_FOUND`.
  - [x] L4 a hidden service (dashboard change needs explicit permission; otherwise use an already-hidden service or skip and record it) → 422 with the same `code` and `message` as L3; `createBooking` for it → `FORM_UNAVAILABLE`, no booking created.
  - [x] L5 `listSlots` (curl): `serviceId=not-a-guid` → 422 `INVALID_INPUT`; random GUID → 422 `SERVICE_NOT_FOUND` with the same `code` and `message` as L3; hidden service (if L4 available) → same `code` and `message`; listed service → 200 with slots, and the `/book` slot list still renders.
  - [x] L6 mismatch: `createBooking` with a listed `serviceId` but a slot `scheduleId`/`eventId` taken from a hidden service (if L4 available). Expected: Wix rejects it, no booking created. If Wix accepts it, record a follow-up in Implementation Results; do not widen scope.
  - [x] L7 dev-server log shows no `INTERNAL_ERROR` for L2–L5.
- Other-app case is covered by unit tests only (the QA site has one booking app).

## Scope Pre-mortem

- **`serviceById` in `wix-bookings-context.ts` still unfiltered** — deliberate; it feeds server-rendered pages. Revisit if it is ever exposed to an anonymous action.
- **`createUncheckedBooking` still unfiltered** (`create-wix-bookings-service.ts:240-248`, lookup at `:246`) — deliberate. It is the static-export browser path: it runs in the visitor's browser with the visitor's own Wix client, so a server-side check there guards nothing (the visitor can call Wix directly with the same client), and it has no server to throw `ActionError`s from.
- **Services with `appId` missing in the response** would be dropped by the `{ appId }` filter — the same as `listServices` today, so no new gap.
- **listSlots latency:** one extra Query Services round trip per slot load (Q7).
- **Message change** `'Service ID is missing.'` → `'Service ID is not a valid service id.'`: a page matching the old text breaks; no in-repo page does (checked by grep at implementation).
- **Slot from another service** — `bookAndCheckout` (`create-wix-bookings-service.ts:266-290`) books with `input.serviceId` plus the caller's `slot.scheduleId` / `slot.eventId`, which are not checked against that service. A caller could pair a listed service id with a hidden service's schedule or event. Expected to be rejected by Wix; checked live (L6). If not, it is a follow-up, not in this log's scope.
- **Hidden-but-linked service:** a site that hid a service but still links its booking page loses booking for it. Intended: hidden means not offered.

## Trade-offs

- A second Query Services shape (filter by `_id` + `appId`) instead of reusing `getBookingServiceById` — small duplication, but it keeps the context caller untouched.
- `SERVICE_NOT_FOUND` as 422 (jay has no 404 for actions) — status is coarse; the code carries the meaning.

## Follow-ups (not in scope)

- `listSlots` could use the looked-up service's own type instead of the caller-supplied `serviceType`, now that it fetches the service anyway.
- The browser-only static-export paths (`createUncheckedBooking`, the context's `serviceById`) still use `getBookingServiceById` with no GUID or visibility check. This is by design (they run in the visitor's own client, with no server to guard), and is listed so readers don't take it for a gap.

## jay-feedback Decision

- **Agent-kit guide:** none. Page authors keep using `booking-flow`, which already handles every failure; there is no new "do it this way".
- **wix validation:** none; this is runtime input handling.
- **Candidate jay validation (record only, not in scope):** "an action file declared in `plugin.yaml` is not listed in `package.json` `exports`". The plugin validator does not catch this today; a missing export shows up only as a dev-server warning at runtime (seen once on this package). To be proposed in jay on its own.

## Implementation Results

Implemented 2026-12-02 on `bookings-participant-form-hardening`. Live QA (L1–L7) passed 2026-12-02; see below.

**What landed**

- `lib/utils/service-id.ts`: `canonicalServiceId`, `requireServiceId`, `INVALID_SERVICE_ID_MESSAGE`.
- `lib/wix-apis/query-services.ts`: `isListedService`, `getListedServiceById` (id check, `{ _id, appId }` filter, predicate). `getBookingServiceById` unchanged (context and `createUncheckedBooking`).
- `lib/actions/bookings-actions.ts`: `requireServiceId(input?.serviceId)` in `listSlots`, `getParticipantForm`, `createBooking`; each passes the canonical id on.
- `lib/services/create-wix-bookings-service.ts`: a local `requireListedService` (lookup or `ActionError('SERVICE_NOT_FOUND')`) shared by `getParticipantForm` and `listSlots`; `listSlots` canonicalises first and uses that id for both availability APIs; `createBooking` canonicalises above `checkParticipantForm`'s `try` and books with that id; `listServices` filters with `isListedService`.
- `SERVICE_NOT_FOUND_MESSAGE` in `lib/utils/booking-outcome.ts`; CHANGELOG `## Unreleased` → Fixes.

**Deviations**

1. **GUID + `'\n'` is accepted, not refused.** Step 1 listed it as a non-GUID, but the Design's own rule is "trim, then GUID" (as `canonicalFormId`), and trim removes a trailing newline, so the id canonicalises to the plain GUID — which is what reaches the filter, so nothing widens. The tests use GUID + `'\nx'` and GUID + `'0'` (and the regex keeps no `m` flag) instead.
2. **An 8th test file migrated:** `test/generate-agent-kit.test.ts` mocked the whole `query-services` module and reaches `listServices`, which now imports `isListedService`; its mock became partial (`importActual` + override). No assertion changed.
3. **All migrated `query-services` mocks are partial** (`...importActual()` plus `vi.fn()` for `queryBookingServices`, `getBookingServiceById`, `getListedServiceById`), not only `participant-form.test.ts`, so `isListedService` stays real everywhere. Real-lookup tests restore the actual `getListedServiceById` per test and stub `wixFetch` (partial mock of `@jay-framework/wix-server-client/client`, keeping `WixApiError`).
4. **Fixture ids** live in a new `test/support/service-ids.ts` (`QA_SERVICE_ID`, `SERVICE_ID`, `DEFAULT_FORM_SERVICE_ID`); `QA_SERVICE.id` in the booking-flow harness is a GUID too.
5. Service-level `getParticipantForm` no longer has its own string check: `getListedServiceById` throws `INVALID_INPUT` for it (as designed). `'Service ID is missing.'` appears nowhere else in the repo (grep).

**Tests**

- Red first: 90 of 210 wix-bookings tests failed before the code change (the new DL #60 tests, plus migrated tests whose production path still called `getBookingServiceById`), each for the expected reason (missing `ActionError` codes, unfiltered lookup, no id check).
- After: wix-bookings 210/210 with `LC_ALL=en_US.UTF-8` (209/210 in the default locale: the known `formatSlotLabel` locale test); wix-forms 887/887. `yarn build` and `validate-plugin` pass for both; `tsc --noEmit` clean.

**Live QA (2026-12-02, QA testbed)** — L1–L7 all PASS (packed tarballs of the branch, visitor session).

- L1: full booking on a listed service, through to the checkout redirect.
- L2: non-GUID `serviceId` → 422 `INVALID_INPUT` on `getParticipantForm`, `listSlots` and `createBooking`.
- L3: random GUID → 422 `SERVICE_NOT_FOUND` on `getParticipantForm` and `listSlots`; `createBooking` → `FORM_UNAVAILABLE`.
- L4: hidden service → identical `code` and `message` to L3; `createBooking` created no booking. The raw-form cache did not leak a just-hidden service.
- L5: `listSlots` behaves the same for the hidden service; a listed service returns 200 with slots.
- L6: a listed `serviceId` paired with a hidden service's `scheduleId` → Wix rejects it with 428; no booking created.
- L7: no `INTERNAL_ERROR` in the dev-server log for L2–L5.
- The QA service hidden for L4–L6 was restored afterwards. The QA testbed's `/book` page needed address bindings added (a testbed gap, not this change).

**Findings outside scope**

- (a) The L6 Wix 428 reaches the caller as HTTP 500 `INTERNAL_ERROR` with no dev-server log line, which makes it hard to diagnose. Follow-up candidate.
- (b) In one QA attempt, re-booking an already-booked slot: Wix created a booking but `createBooking` returned 500 instead of the checkout redirect. Appears to be pre-existing booking-and-checkout behaviour. Follow-up candidate.
- (c) Services on the default form id (all zeros) return the site's default booking form fields (6) — DL #51 behaviour, unchanged here.
