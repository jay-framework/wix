# Changelog — @jay-framework/wix-bookings

## Unreleased

### Breaking

1. **Booking pages must add the address markup** (see `wix-bookings-setup.md` → Address). A
   participant form with a Multi-line address (the default booking form has a required one) now
   renders through the new `address` tag of `booking-flow` instead of disabling booking with
   `FORM_UNSUPPORTED`. A page without the address inputs cannot book such a service, so the new
   `wix-bookings-address-bindings` validator **errors** on a `booking-flow` page with no address refs
   when `services.yaml` says a service asks for an address (`BOOKINGS-ADDRESS-UNBOUND`; a warning when
   it cannot tell). A page that only offers address-free services can suppress it with
   `wix-bookings: { allow-unbound-address: true }` in its jay-validations block.
2. **`ParticipantFormValue` now includes an address object** (`string | boolean | AddressValue`);
   `createBooking`'s `invalid` outcome may carry `<target>/<part>` keys, `fieldOptions`,
   `revealedParts` and `factsCountry`.
3. **Requires the `@jay-framework/wix-forms` release that ships address fields** (release both packages together).

### Behaviour changes

- **Participant phones are sent as E.164** (DL #58, kept on the Get Form path): checked with the
  `wixForm` phone rules in the browser and in `createBooking`; a local number uses the Phone
  field's default country, else `defaultPhoneCountry`; with neither it is refused with "Please
  include the country code, starting with +.".
- **`listSlots` uses the service's own type** (DL #66): the slot API (appointment availability or
  class events) now follows the service `listSlots` already looks up, so one Query Services call
  answers both visibility and type. `serviceType` in the `listSlots` input is optional, deprecated
  and ignored; callers that sent the right type get the same slots and errors as before, a wrong
  or missing type no longer yields empty slots. `booking-flow` no longer sends it.

### Features

- `createBooking` returns a Create Booking 400 with form violations as `invalid` (located part
  errors) instead of an `UNKNOWN` failure.
- `services.yaml` gains `participantFormHasAddress` per service.

### Fixes

- **A booking Wix refuses is a typed 422, not a 500** (DL #64). When Wix Create Booking answers
  with a 4xx other than 401, 403 or 429 (seen: 428 for a slot of another service), and the reply
  carries no form-field violations, `createBooking` throws `ActionError` `BOOKING_REJECTED` ("This
  time slot could not be booked. Please choose another time and try again.") instead of the raw
  `Wix API 428: …` text, and logs `[wix-bookings] Wix rejected Create Booking` with the Wix
  `status` and error code only (no visitor data).
- **A paid booking no longer fails with 500 after Wix created it** (DL #65). When Wix refuses the
  checkout redirect session (seen live: an intermittent 403 with an empty message), `createBooking`
  now returns the cart's checkout URL instead of `INTERNAL_ERROR`, and logs one line:
  `[wix-bookings] Checkout redirect session failed (Wix API 403: /headless/v1/redirect-session); using the cart's checkout URL instead.`
- **A participant phone field made through the Form Schemas API was unsupported.** A
  `TEXT_INPUT` field with format `PHONE` is now a `PHONE` participant field (phone checks, E.164,
  config `defaultPhoneCountry`), so a required one no longer disables booking with
  `FORM_UNSUPPORTED` (wix-forms DL #51 addendum).
- **Hidden and other-app services no longer expose a participant form or slots, nor accept a
  booking** (DL #60). `getParticipantForm`, `listSlots` and `createBooking` resolve only services
  `listServices` lists (the configured booking app's, not hidden). An unlisted, hidden or missing
  service gives one answer: `getParticipantForm` / `listSlots` throw `SERVICE_NOT_FOUND`
  ("Booking service not found.", HTTP 422, was a 500 for a missing service); `createBooking`
  returns `formUnavailable` / `FORM_UNAVAILABLE` without calling Wix. A service id that is not a GUID
  (or a null input) is now `INVALID_INPUT` (HTTP 422) on all three; the message changed from
  "Service ID is missing." to "Service ID is not a valid service id.".
