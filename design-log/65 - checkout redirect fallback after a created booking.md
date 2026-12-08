# 65 - Checkout Redirect Fallback After a Created Booking

**Status:** [Implemented] — live QA passed 2026-12-08 (L1–L4)
**Approval:** approved at design review (2026-12-08, review rounds 1–2 READY-FOR-DEVELOPMENT)
**Package:** `@jay-framework/wix-bookings`
**Builds on:** DL #23 (Wix checkout redirect: a redirect session, else the cart's checkout URL), DL #46 (locale-neutral booking outcomes), DL #60 (its "Findings outside scope" (b) is this log's trigger).

## Decisions for the Implementer (TL;DR)

1. **Root cause (proven live, see Background):** after Wix has created the booking, the cart and the price, `resolvePaidCheckoutRedirectUrl` calls `POST /headless/v1/redirect-session`. Wix intermittently answers that call with **HTTP 403 and an empty message** (6 of 80 probe calls, 1 of 8 real bookings). The fallback to `get-checkout-url` only catches 400 and 404 (`lib/services/create-wix-bookings-service.ts:101`), so the 403 is rethrown, jay turns it into `500 INTERNAL_ERROR "Wix API 403: /headless/v1/redirect-session"`, and the visitor sees a failure for a booking that exists. "Re-booking an already-booked slot" was a coincidence: the same slot was booked 6 times on the QA site; every attempt that did not hit the 403 returned a checkout URL.
2. **Outcome chosen: success.** The booking and the cart exist and `get-checkout-url` returns a working checkout URL for the same cart, so the flow can continue. Any `WixApiError` from the redirect-session call (every status) falls back to `get-checkout-url`. Not a 422: the caller did nothing wrong and a retry would create a second booking.
3. **One log line, only for the unexpected.** 400 and 404 stay silent (400 is what every API-key/site call gets: "client Id does not seems to correspond to an headless oauth app"). Any other status logs one `console.warn`:
   `[wix-bookings] Checkout redirect session failed (Wix API 403: /headless/v1/redirect-session); using the cart's checkout URL instead.`
   The text is the `WixApiError` message (status + path), never the response body.
4. **Unchanged:** non-`WixApiError` throws (network `TypeError`, bugs) still propagate; a missing `fullUrl` still falls back; a failing `get-checkout-url` still throws its own error (DL #46 `SITE_NOT_PUBLISHED`); `describeBookingError`, the contract and every other step of `bookAndCheckout`.
5. **Scope:** one function, `resolvePaidCheckoutRedirectUrl`, plus tests and CHANGELOG. Booking-rejection mapping in `createBooking` (e.g. Wix 428 → typed 422) belongs to DL #64 and is not touched.
6. **jay-feedback:** neither an agent-kit guide nor a validation (see "Agent feedback loop").

## Background

### Live reproduction (QA testbed, 2026-12-08)

Setup: the shared QA testbed copied into the workspace, `wix-bookings`/`wix-forms` from `npm pack` of `origin/main` (c0b0a1e), dev server on port 3002, `wixBookings.createBooking` posted as an anonymous caller (server calls run as the site, API key). Service "QA Consultation" (paid, ILS 120, participant form with an address). All bookings use `QA DL65 Rebook` / `qa+dl65@example.com` and are cancelled after QA.

| Run                       | Slot                    | Result                                                                                                                       |
| ------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1 (2 calls)               | 2026-12-16 16:30        | call 1 → 200 `redirect`; **call 2 → 500 `{"code":"INTERNAL_ERROR","message":"Wix API 403: /headless/v1/redirect-session"}`** |
| 2 (1 call)                | same slot (3rd booking) | 200 `redirect`                                                                                                               |
| 3 (2 calls)               | 16:00                   | 200, 200                                                                                                                     |
| 4 (3 calls, instrumented) | 16:30 again             | 200, 200, 200                                                                                                                |

Run 4 logged every Wix response (a temporary `console.error` in the testbed's installed `wixFetch`, removed afterwards). Each booking followed the same path:

1. `POST /bookings/v2/bookings` → 200, booking created on the already-booked slot (Wix does not block it: a paid appointment stays bookable until paid).
2. `POST /ecom/v2/carts` → 200; `POST /ecom/v2/carts/{id}/calculate` → 200, total 120.
3. `POST /headless/v1/redirect-session` → **400** `{"message":"client Id does not seems to correspond to an headless oauth app","details":{"applicationError":{"code":"ASSERTION_FAILED"}}}`.
4. `POST /ecom/v2/carts/{id}/get-checkout-url` → 200, the checkout URL returned to the caller.

So with site (API key) auth, step 3 never succeeds; the 400 fallback is the normal path.

A direct probe (a scratch script with the same API-key client, `POST /headless/v1/redirect-session` for an existing cart, 80 calls in a row): **74 × 400** as above, **6 × 403** with `{"message":"","details":{"wix-response-context-bin":"…"}}`. Empty message, no `applicationError`: an edge/gateway refusal, not a permission decision (the same key gets 400 from the service itself on the next call). That 403 is exactly what run 1's second call hit, after steps 1–2 had succeeded.

DL #60's QA hit it in a visitor session; the same function serves both identities, and nothing in the fallback condition depends on the identity.

### Code path (file:line on c0b0a1e)

- `lib/actions/bookings-actions.ts:45-50` — `createBooking` action → `bookings.createBooking`.
- `lib/services/create-wix-bookings-service.ts:240-254` → `bookAndCheckout` (`:270`).
- `:311-325` — `createBookingRecord`; only its 400 with form violations becomes `invalid` (`:320-323`).
- `:327-331` — cart created and calculated; the booking already exists from here on.
- `:333-336` — total > 0 → `resolvePaidCheckoutRedirectUrl` (`:89-114`).
- `:94-104` — redirect session; the catch rethrows unless `error instanceof WixApiError && (status === 400 || status === 404)` (`:101`).
- `:106-113` — `getBookingCheckoutUrl`; no `checkoutUrl` → plain `Error` ("Checkout redirect failed…").
- `wix-server-client/lib/wix-fetch.ts:49` — every non-2xx becomes `WixApiError(status, path, body)`, message `Wix API <status>: <path>`.
- jay action runner: a non-`ActionError` → `INTERNAL_ERROR`, HTTP 500 (as DL #60 Background §2).
- Browser path: `createUncheckedBooking` (`:260-268`, used by `lib/contexts/wix-bookings-context.ts`) calls the same `bookAndCheckout`, so it gets the fix too.

## Problem

A paid booking that Wix created is reported to the visitor as a failure (500 → `BookingFailure.UNKNOWN` with "Wix API 403: /headless/v1/redirect-session") in about 7% of redirect-session calls in an 80-call probe (1 of 8 real bookings), because one transient refusal of an optional step (the redirect session has a fallback) is treated as fatal. The visitor may book again and create a second booking.

## Prior Art / Adjacent Mechanisms

| Mechanism                                      | Where                                           | Relevance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redirect session → `get-checkout-url` fallback | `create-wix-bookings-service.ts:89-114`, DL #23 | The mechanism being widened. It already treats the redirect session as optional (missing `fullUrl` falls back).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `invalidFromFormViolations`                    | `:347-378`                                      | The only typed non-throw for Create Booking; not touched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `describeBookingError`                         | `lib/utils/booking-outcome.ts:49-87`            | Maps raw messages to `BookingFailure`. `redirect-session` + 400 → `CHECKOUT_REDIRECT_REJECTED` (`:58`); a redirect-session 403 matches neither that nor the `/ecom/v2/carts` 403 branch (`CHECKOUT_PERMISSION`), so it falls to `UNKNOWN`. A redirect-session 400 already never reached it (it falls back); after this change no redirect-session error reaches it from `bookAndCheckout` at all, so that mapping is unreachable from this path. It stays for servers on older versions; removing it is later dead-code cleanup, not this log. |
| `RATE_LIMITED_AFTER_BOOKING_MESSAGE`           | `booking-outcome.ts:44-47`                      | Prior decision: an error after the booking exists must not invite a retry. This log follows it by not failing at all when a checkout URL is available.                                                                                                                                                                                                                                                                                                                                                                                         |
| `isPermissionDenied`                           | `wix-server-client/lib/wix-fetch.ts:164`        | Treats 403 as a permission refusal. Not used here: for the redirect session a 403 does not change what to do next — the cart's checkout URL is still the right answer.                                                                                                                                                                                                                                                                                                                                                                         |
| DL #64 (sibling, in progress)                  | `createBooking` booking-rejection errors        | Maps Create Booking rejections to typed 422. Different step (before the booking exists); no shared code with this change.                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Null hypothesis — change nothing.** Rejected: the visitor is told the booking failed while it exists, and retrying double-books. The fix is a condition in one catch.

**Smaller alternative — add only 403 to the list.** Rejected: the reason to fall back is "the booking exists and another way to checkout exists", which holds for every Wix refusal of this call (429, 5xx, a future 403-like gateway status). Listing statuses invites the next incident.

**Retry the redirect session.** Rejected: with site auth it never succeeds (400), and with a visitor the fallback URL is equally valid; a retry adds latency for nothing.

## Q&A

**Q1. Success or typed 422?** Success (`redirect` with the cart's checkout URL). The booking exists, the URL is valid, and a 422 tells the page the input was wrong — it was not.

**Q2. Why fall back on every `WixApiError` and not on network errors?** A `WixApiError` means Wix answered for this call; the fallback is a separate call that can still succeed. A non-`WixApiError` from `wixFetch` is a network failure or a bug; it keeps propagating as before (narrow change, no masking of bugs).

**Q3. Is the `get-checkout-url` URL as good as the redirect session's?** It is the cart's hosted checkout on the published site; it is what every server (site-auth) booking already returns today (run 4: all three redirects came from it). The redirect session adds the `postFlowUrl` callback; losing it for the few visitor bookings that hit the refusal matches today's site-auth behaviour.

**Q4. Why not log 400/404?** 400 happens on every site-auth paid booking (Background run 4); logging it would print a warning per booking. 404 was already silent. Other statuses are unexpected and worth one line.

**Q5. What if `get-checkout-url` also fails?** Unchanged: its error propagates (500; `describeBookingError` → `SITE_NOT_PUBLISHED`). Out of scope; recorded in the pre-mortem.

## Design

`lib/services/create-wix-bookings-service.ts`, `resolvePaidCheckoutRedirectUrl` only:

```ts
try {
  const redirectData = await createBookingRedirectSession(wixClient, cartId, postFlowUrl);
  const redirectUrl = redirectData.redirectSession?.fullUrl;
  if (redirectUrl) return redirectUrl;
} catch (error) {
  // The booking and cart already exist: a Wix error falls back to the cart's checkout URL,
  // silently for 400/404, with a warning otherwise; a visitor retry would book twice (DL #65).
  if (!(error instanceof WixApiError)) throw error;
  if (!EXPECTED_REDIRECT_SESSION_STATUSES.has(error.status)) {
    console.warn(
      `[wix-bookings] Checkout redirect session failed (${error.message}); using the cart's checkout URL instead.`,
    );
  }
}
// …get-checkout-url exactly as today
```

`EXPECTED_REDIRECT_SESSION_STATUSES = new Set([400, 404])` is a module constant next to the function, with a one-line comment that 400 is what site (API key) auth always gets. The warn helper may be a small named function (`warnUnexpectedRedirectSessionFailure`) if it keeps the function under ~20 lines.

Behaviour table:

| Redirect session                      | Before           | After                         |
| ------------------------------------- | ---------------- | ----------------------------- |
| 200 with `fullUrl`                    | redirect URL     | same                          |
| 200 without `fullUrl`                 | fallback         | same                          |
| `WixApiError` 400 / 404               | fallback, silent | same                          |
| `WixApiError` 403 / 429 / 5xx / other | **throw → 500**  | fallback + one `console.warn` |
| non-`WixApiError`                     | throw            | same                          |

## Implementation Plan

1. **Red tests** in `test/wix-bookings-service.test.ts` (`describe('WixBookingsService.createBooking')`, paid total), each with the bug doc comment (DL #65, expected vs actual):
   - redirect session rejects with `new WixApiError(403, '/headless/v1/redirect-session', '{"message":""}')`, `getBookingCheckoutUrl` resolves `{ checkoutUrl }` → `createBooking` resolves `{ outcome: 'redirect', redirectUrl: <checkoutUrl> }`; `getBookingCheckoutUrl` called with `(mockClient, 'cart-1')`; `console.warn` called once with a message containing `Wix API 403: /headless/v1/redirect-session`. `createBookingRedirectSession` called once. (Fails today: rejects with the `WixApiError`.)
   - same for 429 and 503 (`it.each`), outcome only. (Fail today.)
   - regression guards (pass today and after): 400 → fallback with **no** `console.warn`; a non-`WixApiError` (`new TypeError('fetch failed')`) → rejects with it and `getBookingCheckoutUrl` not called.
     The new tests sit in a nested `describe('paid checkout redirect fallback')`. Spy with `vi.spyOn(console, 'warn').mockImplementation(() => {})` in `beforeEach` and `mockRestore()` in `afterEach`; the 400 guard asserts the spy was not called.
     The test file must import `getBookingCheckoutUrl` from the mocked module and `WixApiError` from `@jay-framework/wix-server-client/client` (already partially mocked with `importActual`, so the real class is used).
2. Run red with `LC_ALL=en_US.UTF-8 yarn vitest run test/wix-bookings-service.test.ts`; confirm the new 403/429/503 tests fail for the expected reason.
3. Implement the Design; full `wix-bookings` suite green; `yarn build` green.
4. CHANGELOG `## Unreleased` → Fixes: "A paid booking no longer fails with 500 when Wix's checkout redirect session refuses (e.g. a transient 403) after the booking was created; the cart's checkout URL is returned instead, with one server warning."
5. Live QA (below), then Implementation Results and status `[Implemented]` here and in the readme.

## Examples

✅ Visitor books a paid slot; Wix 403s the redirect session → page redirects to `https://<site>/checkout?checkoutId=<cart>`; server log: `[wix-bookings] Checkout redirect session failed (Wix API 403: /headless/v1/redirect-session); using the cart's checkout URL instead.`

❌ (today) same → page shows "Wix API 403: /headless/v1/redirect-session"; the booking exists anyway.

## Trade-offs

- A real permission problem on the redirect session is now hidden behind a working fallback, with a warning line. Acceptable: the visitor still reaches checkout, and the warning names the status.
- A visitor who hits the fallback loses the `postFlowUrl` callback (returns to Wix's thank-you page instead of the site's). Same as every site-auth booking today.

## Verification Criteria

Automated:

- V1 the 403 / 429 / 503 tests fail before the change and pass after.
- V2 the 400 and non-`WixApiError` guards pass before and after.
- V3 full `wix-bookings` suite green with `LC_ALL=en_US.UTF-8`; `yarn build` green.

Live (QA testbed, packed tarballs of this branch, port 3002, site auth as in Background; visitor data `QA …` / `qa+dl65@example.com`):

- L1 a paid booking returns 200 `redirect` with a checkout URL (fallback path, silent: no new warning).
- L2 forced 403: the 403 is intermittent, so L2 runs bookings in a loop until the dev-server log shows the new warning line, and that call returned 200 `redirect` (not 500). If no 403 occurs within 15 bookings, record that, and cover it with a testbed-local stub: in the testbed copy's installed `wix-server-client` `wixFetch`, a one-shot branch that throws `new WixApiError(403, path, '{"message":""}')` for `/headless/v1/redirect-session` (reverted afterwards). A stubbed run passes L2 only if recorded as stubbed.
- L3 no `INTERNAL_ERROR` for createBooking in the dev-server log during L1–L2.
- L4 every booking created during QA (including the L2 loop) and during the reproduction above is cancelled; record the count.

## Scope pre-mortem

- _"It also failed when get-checkout-url failed"_ — not this bug (logs show get-checkout-url 200 every time); stays a 500 with `SITE_NOT_PUBLISHED`. A booking-exists-but-no-checkout outcome would be a separate design.
- _"Merging with DL #64"_ — #64 edits Create Booking error mapping (`bookAndCheckout` near `:311-325` / `describeBookingError`); this change edits only `resolvePaidCheckoutRedirectUrl` (`:89-114`). Small textual overlap risk in CHANGELOG only.
- _"The 403 is Wix's bug"_ — likely, but the plugin cannot fix Wix; it can stop turning an optional step's failure into a failed booking.
- _"The redirect session never works with site auth"_ — true and pre-existing (DL #23 design); not changed here.

## Agent feedback loop

- **Agent-kit guide:** none. Page authors and agents do nothing differently; the plugin now returns the redirect it already promised.
- **Validation:** none. A transient upstream status cannot be caught at build time.

## Implementation Results

Implemented 2026-12-08 on `bookings-rebook-error`.

**What landed**

- `lib/services/create-wix-bookings-service.ts`: `EXPECTED_REDIRECT_SESSION_STATUSES` (400, 404) and the widened catch in `resolvePaidCheckoutRedirectUrl`, as designed.
- `test/wix-bookings-service.test.ts`: nested `describe('paid checkout redirect fallback')` with the planned tests.
- CHANGELOG `## Unreleased` → Fixes.

**Deviations**

1. The silent-fallback guard covers 404 as well as 400 (`it.each([400, 404])`), and the 429/503 cases also assert one warning (code review round 1). No production deviation.

**Tests**

- Red first: the 403, 429 and 503 tests failed on c0b0a1e (`promise rejected "WixApiError: Wix API 403: /headless/v1/redirect-session" instead of resolving`); the 400 and non-`WixApiError` guards passed (14/17 in the file).
- After: wix-bookings 216/216 with `LC_ALL=en_US.UTF-8`; `yarn build` green; `tsc --noEmit` clean.

**Reviews**

- Design: two independent rounds, both READY-FOR-DEVELOPMENT; non-blocking notes applied (booking counts, probe-rate wording, warn-spy scoping, L2 stub definition, comment wording).
- Code: two independent rounds, both APPROVED; round 1's notes applied (404 guard, warning asserted for 429/503).

**Live QA (2026-12-08, QA testbed, packed tarball of this branch, port 3002, site auth)** — all PASS.

- L1: 6 paid bookings on "QA Consultation" → 200 `redirect` with the cart's checkout URL, no warning (the silent 400 path).
- L2: a real, unstubbed Wix 403 on the redirect session happened on the next booking: the call returned 200 `redirect`, and the dev-server log shows `[wix-bookings] Checkout redirect session failed (Wix API 403: /headless/v1/redirect-session); using the cart's checkout URL instead.` No stub was needed.
- L3: no `INTERNAL_ERROR` in the dev-server log.
- L4: 16 bookings in all (8 from the reproduction, 8 from QA, including one whose HTTP response was lost when the dev server was stopped externally) were cancelled through the Bookings API; a query for the QA email shows all 16 `CANCELED`.
