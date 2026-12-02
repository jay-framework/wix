# Changelog — @jay-framework/wix-bookings

## Unreleased

### Features

- **New query `wixBookings.getParticipantForm({ serviceId })`.** Returns `{ fields }` — the
  participant form fields of a visible booking service. The server reads the service from Wix,
  takes its form id and loads the form, so the browser never sends a form id. A service on the
  site default form returns `{ fields: [] }`. Errors are `ActionError`s (HTTP 422):
  `INVALID_INPUT` (not a service id), `SERVICE_NOT_FOUND` (hidden, other app or unknown service),
  `FORM_UNAVAILABLE` (Wix failure). Results are cached for 5 minutes (`Cache-Control: max-age=300`
  and a server-side memo per service id).
- **The booking flow uses `getParticipantForm`** instead of wix-forms' deprecated
  `getFormSummary`. No contract change.
