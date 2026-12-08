# 66 - listSlots Uses the Looked-up Service Type

**Status:** [Implemented] — live QA passed 2026-12-08 (V1–V3; class half of V1/V2 limited, see results)
**Approval:** approved at design review (2 independent review rounds, round 2 READY-FOR-DEVELOPMENT).
**Package:** `@jay-framework/wix-bookings`
**Builds on:** DL #60 (listed-service lookup `getListedServiceById` before `listSlots`). This is DL #60's first follow-up ("`listSlots` could use the looked-up service's own type instead of the caller-supplied `serviceType`").

## Decisions for the Implementer (TL;DR)

1. **The slot API is chosen from the looked-up service, not from the caller.** `listSlots` keeps the result of `requireListedService(serviceId)` and dispatches on that service's type. `input.serviceType` is no longer read.
2. **One type rule, shared.** New `serviceTypeOf(raw)` in `lib/utils/format.ts` = `raw.type ?? 'APPOINTMENT'` (today's inline rule in `mapService`, `format.ts:60`). `mapService` and `listSlots` both call it (the `as` moves inward the cast `listServices` applies today before `mapService`: `RawBookingService.type` is `string`, so e.g. COURSE is typed as `BookingServiceType` while not in the union — a known quirk, behaviour unchanged), so the type a page receives from `listServices` and the type `listSlots` dispatches on can never differ.
3. **Dispatch is unchanged:** `'APPOINTMENT'` → `listAvailabilityTimeSlots`; anything else → `listEventTimeSlots` (`create-wix-bookings-service.ts:201-229`). Same args, same mapping, same errors.
4. **`serviceType` becomes optional and ignored** in the action input (`bookings-actions.ts:21`), the service interface (`wix-bookings-service-marker.ts:16`) and `list-slots.jay-action:6` (`serviceType?:`). Not removed: existing pages and agents that send it keep working. `booking-flow` stops sending it (`booking-flow.ts:300`).
5. **Still exactly one Query Services call per `listSlots` call**, and none before the GUID check. A unit test pins it.
6. **No version or dependency-range changes.** CHANGELOG entry under `## Unreleased`.

## Background

DL #60 made `listSlots` look up the service (`requireListedService`, `create-wix-bookings-service.ts:175-179`, called at `:192`) so hidden / other-app services are refused. The returned service is discarded; the slot API is picked from the caller-supplied `serviceType` (`:189`, `:201`).

## Problem

Traced on `main` (`c0b0a1e`):

1. **Premise check.** The task as handed over said `listSlots` "makes another Wix lookup to learn the service type". It does not: per call there is one `POST /bookings/v2/services/query` (`getListedServiceById`, `query-services.ts:93-110`) plus one slot call (`list-availability-slots.ts:38` or `list-event-time-slots.ts:38`). The type comes from the **caller**, not from Wix. So "one service lookup per call" already holds; the real gap is that the lookup's answer is not used.
2. **Two sources of truth for the type.** The server already holds the service's real `type` but trusts the caller's. A caller that sends the wrong type (stale page data, a hand-written agent call) gets the wrong slot API: an APPOINTMENT service queried through `listEventTimeSlots` returns no slots, silently.
3. **Redundant contract field.** Every caller must pass a fact the server knows. `booking-flow.ts:298-300` copies `service.type` from `listServices` only to satisfy it.

## Prior Art / Adjacent Mechanisms

- `mapService` (`format.ts:55-60`) already derives the page-facing type as `raw.type ?? 'APPOINTMENT'`. Reused (extracted), not redefined.
- `createBooking` → `bookAndCheckout` still uses `input.serviceType` (`create-wix-bookings-service.ts:305`) to pick appointment vs class booking. **Out of scope** (see Follow-ups); this log changes only `listSlots`.
- Null hypothesis — "leave it": rejected; the lookup is already paid for (DL #60 Q7), using its answer is free and removes a wrong-input failure mode.

## Q&A

- **Q1: Same slots and errors?** For every caller that sends the service's real type — including `booking-flow`, whose type comes from `mapService` — yes: same API, same arguments, same mapping. Errors are unchanged and in the same order: `INVALID_INPUT` (non-GUID / null) before any Wix call, `SERVICE_NOT_FOUND` for missing / hidden / other-app, slot API errors propagate as today. The only difference is for a caller that sends a **wrong** type: it now gets the service's real slots instead of the wrong API's (usually empty) result. Intended.
- **Q2: Reject a mismatched `serviceType` instead?** No. A new error for a field the server no longer needs only breaks callers; ignoring it is backward compatible.
- **Q3: Service types other than APPOINTMENT/CLASS (e.g. COURSE)?** Same as today for an honest caller: `mapService` passes the raw type through, `booking-flow` sends it, and anything not `'APPOINTMENT'` takes the event-slots branch. `serviceTypeOf` keeps that.
- **Q4: Remove `serviceType` from the input?** No — a contract break for no gain. Optional + documented as ignored.

## Design

`lib/utils/format.ts`:

```ts
/** The service's booking type; Wix omits it for appointments. One rule for listServices and listSlots. */
export function serviceTypeOf(raw: { type?: string }): BookingServiceType {
  return (raw.type ?? 'APPOINTMENT') as BookingServiceType;
}
```

`mapService` uses `type: serviceTypeOf(raw)`.

`create-wix-bookings-service.ts` `listSlots`:

```ts
async listSlots({ serviceId: rawServiceId, timezone, windowDays }) {
    const serviceId = requireServiceId(rawServiceId);
    // Sequential on purpose (DL #60 Q7); the looked-up service also decides which slot API (DL #66).
    const service = await requireListedService(serviceId);
    ...
    if (serviceTypeOf(service) === 'APPOINTMENT') { /* unchanged */ }
    /* unchanged event branch */
}
```

Interface / action / `.jay-action`: `serviceType?: BookingServiceType` (enum unchanged), with a one-line "ignored; the service's own type is used (DL #66)" note on the interface and in the `.jay-action` description. `booking-flow.ts:298-300`: drop `serviceType` from the call.

## Implementation Plan

1. Red tests in `test/wix-bookings-service.test.ts` (`describe('WixBookingsService.listSlots')`):
   - service looked up as APPOINTMENT (`type` absent), caller sends `'CLASS'` → `listAvailabilityTimeSlots` called, `listEventTimeSlots` not. **Fails on main.**
   - service `type: 'CLASS'`, caller sends `'APPOINTMENT'` → `listEventTimeSlots` called with `serviceIds: [id]`. **Fails on main.**
   - no `serviceType` sent, service looked up as APPOINTMENT → `listAvailabilityTimeSlots` called. **Fails on main** (a missing type takes the event branch today). Tests land before the interface change (`as never` where needed); they carry a bug note: a wrong caller type silently returned no slots.
   - regression guard (already green on main, not red-first): using the file's `useActualLookup()` helper, one listSlots call → exactly one `services/query` `wixFetch` before the slot call.
   - **Existing test rewritten:** "queries availability with the canonical id" (`test/wix-bookings-service.test.ts` ~274-284) mocks the lookup as `{ _id }` (no type) and expects the CLASS branch for caller `'CLASS'`. Under this design that service is APPOINTMENT, so its event-branch case must mock the lookup as `{ _id, type: 'CLASS' }`. Use `mockResolvedValueOnce({ _id })` then `mockResolvedValueOnce({ _id, type: 'CLASS' })` so both branches stay checked. That is the correct new expectation, not a false green.
   - Other DL #60 refusal tests and the action pass-through test (still forwards `serviceType`; the handler spreads input) stay unchanged.
2. Implement Design; type-check; `yarn test` and `yarn build` green for the package.
3. CHANGELOG under `## Unreleased` → `### Behaviour changes` (create the subsection if missing), Implementation Results, status.

## Verification Criteria

- Unit: the four tests above green; whole wix-bookings suite green; build green.
- Live (QA testbed, port 3003, packed tarballs, no dashboard changes, no bookings):
  - V1 `/book` lists slots for the appointment service (QA Consultation), and for a class service if the site has one.
  - V2 `listSlots` HTTP calls: non-GUID → 422 `INVALID_INPUT`; unknown GUID → 422 `SERVICE_NOT_FOUND`; valid id with **no** `serviceType` → slots; valid id with the **wrong** `serviceType` → the same slots as the right one (checked on a service with non-empty slots, otherwise it proves nothing).
  - V3 dev-server log shows no `INTERNAL_ERROR`.

## Trade-offs

- A silently ignored input field instead of removal — keeps every existing caller working; the cost is a dead field in the contract until a breaking release.

## Follow-ups (not in scope)

- `createBooking` could equally take the type from its looked-up service (`checkParticipantForm` already fetches it) instead of `input.serviceType` (`create-wix-bookings-service.ts:305`).

## jay-feedback Decision

- **Agent-kit guide:** none needed beyond the `.jay-action` description note: agents learn the field is optional from the contract they already read.
- **Validation:** none; runtime input handling, nothing to catch at build time.

## Implementation Results

Implemented as designed; no deviations.

- `serviceTypeOf` in `lib/utils/format.ts`, used by `mapService` and `listSlots` (`create-wix-bookings-service.ts`). `serviceType` optional in the interface, the action handler and `list-slots.jay-action` (description notes it is ignored). `booking-flow` stops sending it.
- Tests: three red-first tests failed on main as planned (wrong type both ways, missing type); the one-query guard passed on main as expected; the canonical-id test was rewritten per plan (`{ _id }` then `{ _id, type: 'CLASS' }`). wix-bookings suite **214/214** passing (18 files); type-check and package build green.
- Review: design log 2 independent rounds (round 1: plan missed an existing test the change breaks — fixed; round 2 READY-FOR-DEVELOPMENT). Code review: round 1 asked for this section, the CHANGELOG and status (done), plus wording/cast nits (done).
- Live QA (QA testbed on packed tarballs, port 3003, no dashboard changes, no bookings):
  - V1: `/book` → QA Consultation (appointment) shows 100 slot buttons; the browser's `listSlots` request carries no `serviceType`. Testing Masterclass (CLASS) shows "No available times" — the service has no scheduled sessions (0 slots even for a 365-day window), so the class branch returning real slots could not be shown live; it is covered by unit tests.
  - V2: per service (QA Consultation, Testing Masterclass, QA Training Course [COURSE]), right / wrong / missing `serviceType` returned identical results (QA Consultation: 100 APPOINTMENT slots each). Non-GUID and null input → 422 `INVALID_INPUT`; unknown GUID → 422 `SERVICE_NOT_FOUND`.
  - V3: no `INTERNAL_ERROR` in the dev-server log.
