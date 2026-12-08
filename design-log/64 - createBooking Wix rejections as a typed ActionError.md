# 64 - createBooking: Wix Rejections as a Typed ActionError

**Status:** [Implemented] (2026-12-08; live L2 passed, L1 not run)
**Approval:** approved at design review (2026-12-08) after two independent review rounds (round 2: READY-FOR-DEVELOPMENT).
**Package:** `@jay-framework/wix-bookings`
**Builds on:** DL #60 (Implementation Results, live check L6 and follow-up (a)), DL #51 (server re-validation in `createBooking`), DL #52 (Create Booking 400 form violations → `invalid`), DL #46 (booking outcomes as contract variants plus English default text).

## Decisions for the Implementer (TL;DR)

1. **One new `ActionError` code: `BOOKING_REJECTED`.** When Wix Create Booking (`createBookingRecord`, `POST /bookings/v2/bookings`) fails with a `WixApiError` whose status is a 4xx **other than** 401, 403 and 429, and the existing DL #52 form-violation mapping did not claim it, `bookAndCheckout` throws `new ActionError('BOOKING_REJECTED', BOOKING_REJECTED_MESSAGE)`. Jay maps every `ActionError` to HTTP 422 (dev-server `getStatusCodeForError`: `isActionError → 422`). The observed case is HTTP 428 (slot `scheduleId` of another/hidden service, DL #60 L6).
2. **User-safe, stable text.** `BOOKING_REJECTED_MESSAGE = 'This time slot could not be booked. Please choose another time and try again.'`, exported from `lib/utils/booking-outcome.ts` next to `SERVICE_NOT_FOUND_MESSAGE` / `FORM_UNAVAILABLE_MESSAGE`. No Wix text reaches the visitor (today the raw `Wix API 428: /bookings/v2/bookings` does).
3. **One server log line per rejection, no PII.** `console.error('[wix-bookings] Wix rejected Create Booking', { status, wixCode })` — `wixCode` is `details.applicationError.code` from the Wix response body when it parses, else `undefined`. Never the response body, Wix's message/description, form values, email, name or phone. Style matches the existing `console.error('[wix-bookings] could not load the participant form', …)` (`create-wix-bookings-service.ts:143`).
4. **Unchanged paths.** 400 with located form violations stays `invalid` on the server path (DL #52, checked first) and a 400 _with violations_ is never mapped to `BOOKING_REJECTED` on either path (see Q3). 401/403 (credentials/permissions — a site setup fault) and 429 (DL #46 rate-limit text, `describeBookingError` matches `Wix API 429`) keep throwing the original error. 5xx and non-`WixApiError` throws are unchanged. Cart / checkout / place-order errors are untouched (the booking already exists there).
5. **Server-only mapping, shared text.** The classifier (`bookingRejectionFrom(error)`) lives in `create-wix-bookings-service.ts` (it already imports `WixApiError` and `ActionError`); `booking-outcome.ts` only gains the message constant, because it is also bundled into the browser.
6. **Client unchanged.** `booking-flow.ts` catches a `createBooking` throw and calls `describeBookingError` (`booking-outcome.ts:49-82`) → `BookingFailure.UNKNOWN` with the error's message; the client runtime rethrows a 422 as `ActionError(code, message)`, so the page shows `BOOKING_REJECTED_MESSAGE`. No contract / `outputSchema` change: `BOOKING_REJECTED` is an error code, like `SERVICE_NOT_FOUND` (DL #60), not a new outcome variant.
7. **Feedback loop:** agent-kit **yes** (one troubleshooting entry: what `BOOKING_REJECTED` means and where to look in the server log); jay validation **no** (Wix's decision at request time cannot be checked at build time).
8. **CHANGELOG** under `## Unreleased` → Fixes. No version or dependency-range change.

> Line citations were checked on `origin/main` at design time; re-anchor by symbol if they drift.

## Background

DL #60 live check L6 paired a listed `serviceId` with a hidden service's `scheduleId`. Wix refused it (no booking created) with HTTP 428. Its Implementation Results record follow-up (a): the 428 reaches the caller as HTTP 500 `INTERNAL_ERROR` and the dev server logs nothing.

## Problem

Traced on `origin/main`:

- `bookAndCheckout` (`lib/services/create-wix-bookings-service.ts:270-339`) wraps `createBookingRecord` in a `try` (`:312-325`). The `catch` asks `invalidFromFormViolations` (`:348-379`), which only handles `WixApiError` status 400 with parsed violations; anything else is rethrown (`:324`).
- `createBookingRecord` (`lib/wix-apis/create-booking.ts`) calls `wixFetch`, which throws `WixApiError(status, path, responseBody)` (`packages/wix-server-client/lib/wix-fetch.ts:145-154`, message `Wix API <status>: <path>`).
- In jay's action runner (`stack-server-runtime`), a non-`ActionError` becomes `{ code: 'INTERNAL_ERROR', message: error.message }` → HTTP 500, and no log is written on that path. So: a visitor-triggerable Wix refusal is reported as a server fault, the visitor sees `Wix API 428: /bookings/v2/bookings`, and the site owner has nothing in the log.

## Prior Art / Adjacent Mechanisms

| Mechanism                                                     | Where                                                                      | Reuse                                                                                                |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `ActionError('SERVICE_NOT_FOUND', SERVICE_NOT_FOUND_MESSAGE)` | `create-wix-bookings-service.ts:174-178`, constant in `booking-outcome.ts` | **Same pattern**: code + exported English constant.                                                  |
| `ActionError('INVALID_INPUT', …)`                             | `lib/utils/service-id.ts` (DL #60)                                         | Same 422 route.                                                                                      |
| `invalidFromFormViolations`                                   | `create-wix-bookings-service.ts:348-379`                                   | Runs **first**; this log only handles what it returns `undefined` for.                               |
| `describeBookingError` 429 text                               | `booking-outcome.ts:72-77`                                                 | Left alone: 429 is excluded so its "busy, wait a minute" text still applies.                         |
| Participant-form load log                                     | `create-wix-bookings-service.ts:142-147`                                   | Log prefix and `console.error(label, {…})` shape.                                                    |
| `isPermissionDenied` (403)                                    | `wix-server-client/lib/wix-fetch.ts:164-166`                               | Why 403 is excluded: a permission refusal is a setup fault (DL #43), not a visitor-facing rejection. |

## Null Hypothesis

_Could an existing primitive cover this?_

- **Client-side matching in `describeBookingError`** (like the 429 branch): fixes the text but not the 500 status nor the missing log, and keeps Wix text on the wire. Rejected.
- **Reuse `FORM_UNAVAILABLE` / `formUnavailable` outcome:** wrong meaning (the form is fine; the slot/booking was refused), and it hides the form on the page. Rejected.
- **Reuse `SERVICE_NOT_FOUND`:** the service is listed; misleading. Rejected.
- A new `ActionError` code is the smallest typed surface; no contract change, no new outcome variant.

## Q&A

- **Q1 Why not only 428?** Wix documents several Create Booking refusals (e.g. slot unavailable / already booked, policy violations) with different 4xx statuses; all are "Wix refused this booking request" from the visitor's point of view. Mapping the 4xx family (minus 401/403/429) gives one predictable code. The log keeps the precise `status` + `wixCode` for diagnosis.
- **Q2 Why exclude 400 entirely?** Not excluded: a 400 **without** parseable violations (e.g. malformed slot) is also a rejection. A 400 **with** violations is claimed earlier by DL #52.
- **Q3 Browser context (`createUncheckedBooking`)?** It shares `bookAndCheckout` but passes no `checked`, so `invalidFromFormViolations` is skipped there (`checked ? … : undefined`). So that a form-violation 400 never becomes "choose another time" on that path, `bookingRejectionFrom` itself skips a 400 whose `parseBookingFormViolations(responseBody)` is non-empty; it is rethrown unchanged, exactly as today. Other rejections throw the same `ActionError` there; the log goes to the browser console (same fields, no PII).
- **Q4 Interaction with a parallel follow-up that maps a specific Create Booking error?** A more specific mapping must be checked before this generic one; keep this as the last branch in the `catch` so a merge only adds lines above it.

## Design

`lib/utils/booking-outcome.ts` — add:

```ts
/** A Wix Create Booking refusal (DL #64): the visitor sees no API text. */
export const BOOKING_REJECTED_MESSAGE =
  'This time slot could not be booked. Please choose another time and try again.';
```

`lib/services/create-wix-bookings-service.ts` — in `bookAndCheckout`'s `catch`:

```ts
} catch (error) {
    const invalid = checked ? invalidFromFormViolations(error, input, checked) : undefined;
    if (invalid) return invalid;
    throw bookingRejectionFrom(error) ?? error;
}
```

and a module function below `invalidFromFormViolations`:

```ts
/** Statuses that are not the visitor's booking being refused: setup faults and rate limiting. */
const NOT_A_BOOKING_REJECTION = new Set([401, 403, 429]);

/**
 * A Wix 4xx refusal of Create Booking (e.g. 428 for a slot of another service, DL #60 L6) as a
 * 422 BOOKING_REJECTED with fixed text; logged with status and Wix code only (no PII).
 */
function bookingRejectionFrom(error: unknown): ActionError | undefined {
  if (!(error instanceof WixApiError)) return undefined;
  if (error.status < 400 || error.status >= 500 || NOT_A_BOOKING_REJECTION.has(error.status))
    return undefined;
  // A located form problem is a field error, never "choose another time" (browser path has no `checked`).
  if (error.status === 400 && parseBookingFormViolations(error.responseBody).length)
    return undefined;
  console.error('[wix-bookings] Wix rejected Create Booking', {
    status: error.status,
    wixCode: wixApplicationErrorCode(error.responseBody),
  });
  return new ActionError('BOOKING_REJECTED', BOOKING_REJECTED_MESSAGE);
}

function wixApplicationErrorCode(responseBody: string): string | undefined {
  try {
    const code = JSON.parse(responseBody)?.details?.applicationError?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}
```

(The implementer may split the logging into its own small function for command/query separation; behaviour is what is specified.)

## Implementation Plan

1. **Red first** — in `test/create-booking-validation.test.ts` (it already mocks `createBookingRecord` and builds the real service), add a `describe('createBooking: Wix rejections (DL #64)')` with a bug-repro doc comment:
   - 428 with body `{"message":"…ada@example.com…","details":{"applicationError":{"code":"SOME_CODE"}}}` → rejects with `ActionError` `{ name: 'ActionError', code: 'BOOKING_REJECTED', message: BOOKING_REJECTED_MESSAGE }`; `console.error` called once with `'[wix-bookings] Wix rejected Create Booking', { status: 428, wixCode: 'SOME_CODE' }`; the logged arguments do not contain the email; cart is not called.
   - `it.each` 404, 409, and 400 without violations → `BOOKING_REJECTED`.
   - Unparseable body → `wixCode: undefined`, still `BOOKING_REJECTED`.
   - `it.each` 401, 403, 429, 500 → rejects with the original `WixApiError` (not an `ActionError`), no `console.error` with the rejection label.
   - 400 with located violations → still `invalid` on the server path (regression guard).
   - Unchecked (browser) path via `createUncheckedBooking`: 400 with located violations → rethrows the original `WixApiError` (not `BOOKING_REJECTED`); 428 → `BOOKING_REJECTED`.
     Run and confirm the new rejection cases fail red.
2. Implement Design. Run `LC_ALL=en_US.UTF-8 yarn test` in `packages/wix-bookings`; build.
3. Agent-kit: add a `BOOKING_REJECTED` entry to `agent-kit/plugin/wix-bookings-troubleshooting.md` (symptom, meaning, check the server log (the browser console on a static-export site) for `status` / `wixCode`, typical cause: slot/schedule not belonging to the service, slot no longer available).
4. CHANGELOG `## Unreleased` → Fixes entry.

## Examples

- ✅ Listed service + hidden service's `scheduleId` → HTTP 422 `{ code: 'BOOKING_REJECTED', message: 'This time slot could not be booked. …' }`; server log `[wix-bookings] Wix rejected Create Booking { status: 428, wixCode: '…' }`.
- ✅ Wix 429 → unchanged: 500 with `Wix API 429: …`, page shows the DL #46 "busy" text.
- ❌ Logging `error.responseBody` — Wix echoes submitted values in messages; never logged.

## Trade-offs

- Broad 4xx mapping vs. a whitelist of known statuses: broad is predictable and safe (only text changes, and the log keeps details); the cost is that a future 4xx that is really a site fault shows the generic slot text. 401/403 are excluded for that reason. A 400 without violations can also be a site config fault (e.g. a bad `staffResourceTypeId`; Wix rejects an empty resource type id): the visitor then sees the slot text, and the server log line's `status` / `wixCode` points at the cause.
- No new contract variant: pages cannot branch on `BOOKING_REJECTED` through `bookingFailure` (it is `UNKNOWN`). Acceptable now; a variant can be added later without breaking this code.

## Scope Pre-mortem

- _Swallowing the 429 text_ → excluded explicitly, tested.
- _Leaking PII in logs_ → only status and a parsed code string; test asserts the email is absent.
- _Merge conflict with a sibling Create Booking error change_ → one-line change in the `catch` plus an appended function; generic branch stays last.
- _Out of scope:_ validating `scheduleId`/`eventId` against the service before calling Wix (DL #60 decided Wix is the guard); cart/checkout errors; new contract variants.

## Verification Criteria

- Unit: all step-1 tests green; whole `wix-bookings` suite green with `LC_ALL=en_US.UTF-8`; build green.
- Live (QA testbed, dev server port 3001, visitor):
  - **L1** a normal free booking still confirms (then cancelled).
  - **L2** `createBooking` with a listed `serviceId` and a fabricated/other `scheduleId` via a direct action POST → HTTP 422 `BOOKING_REJECTED` with the fixed message, and one `[wix-bookings] Wix rejected Create Booking` log line with status and code, no PII. (If reproducing the exact 428 needs a hidden service, that requires a dashboard change and is not permitted for this task; record what status Wix returns for the variant tried.)

## Implementation Results

Implemented as designed in `lib/services/create-wix-bookings-service.ts` (`bookingRejectionFrom`, split into `isBookingRejection` / `logBookingRejection` / `wixApplicationErrorCode`) and `lib/utils/booking-outcome.ts` (`BOOKING_REJECTED_MESSAGE`). Agent-kit entry in `agent-kit/plugin/wix-bookings-troubleshooting.md`; CHANGELOG under `## Unreleased` → Fixes.

**Deviations**

- Tests are in a new `test/create-booking-rejection.test.ts` instead of `test/create-booking-validation.test.ts`: the rejection cases need both the server and the unchecked (browser) path and their own `console.error` spy, so a separate file keeps each file to one concern. The form-violation 400 reuses the DL #52 LB0 capture (the wix-forms address fixture), as `create-booking-address.test.ts` does.

**Tests**

- Red first: 6 of the 12 new tests failed before the fix (the mapped cases); the 6 guards for unchanged behaviour passed.
- After: `wix-bookings` 222/222 (19 files) with `LC_ALL=en_US.UTF-8`; typecheck clean; repo `yarn build` green.

**Reviews**

- Design: round 1 NEEDS-REVISION (blocking: on the browser path, which has no `checked`, a form-violation 400 would have become `BOOKING_REJECTED`; fixed by skipping a 400 with violations inside the classifier, with tests). Round 2 READY-FOR-DEVELOPMENT.
- Code: round 1 APPROVE, no blocking findings (nits applied: import order; deviations recorded here).

**Live QA** (QA testbed copy on `npm pack` tarballs, dev server port 3001, anonymous visitor, no dashboard changes)

- **L2 passed.** `createBooking` for the listed "DL51 Consent Test" service with a valid form and a fabricated `scheduleId` → Wix 428 `SCHEDULE_NOT_FOUND` → HTTP 422 `{ code: 'BOOKING_REJECTED', message: 'This time slot could not be booked. …' }`; the dev-server log shows exactly `[wix-bookings] Wix rejected Create Booking { status: 428, wixCode: 'SCHEDULE_NOT_FOUND' }`, and the submitted email appears nowhere in the log. No booking was created.
- Pairing two **listed** services (one's id, the other's `scheduleId`) does not reach the 428: Wix validates the values against the schedule's service form first and answers a 400 with form violations, which stays an `invalid` outcome (HTTP 200), as designed. Reproducing DL #60's exact hidden-service 428 needs a service hidden in the dashboard, which this task had no permission for.
- **L1 not run** (a normal booking still confirms): it would create a real booking whose cleanup needs an admin-API cancel; the success path is unchanged code and covered by the existing unit tests.

**Feedback loop:** agent-kit guide added (troubleshooting entry); no validation (Wix decides at request time).
