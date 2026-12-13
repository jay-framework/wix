# Changelog — @jay-framework/wix-members

## Unreleased

### Added

1. **Credential lifecycle validators.** `jay-stack validate` now checks pages that log in or sign up members
   with `login()` / `register()`:
   - `credentials-page`: `password-not-in-form` (error on a real `type="password"` field), `autocomplete-role`
     (error when a real `type="password"` field has no password autocomplete token; warning when the token
     does not match the page's apparent purpose; change-password forms are accepted), `password-type` and
     `identifier-autocomplete` (warnings).
   - `credentials-project` (project validator): `no-password-reset` and `token-in-storage` (warnings), and
     `secret-in-storage` (error when the value is the same, never-reassigned variable passed as the password to the wix-members `login()`/`register()`,
     warning when only the key names a password or secret).

   Only certain findings are errors; a finding based on a guess (a name, or the page's purpose inferred from
   the APIs it calls) is a warning.

   Suppress per page with `<script type="application/jay-validations">wix-members: { <rule>: true }</script>`,
   or per project under `.jay` `validations.wix-members`.

2. New guide `agent-kit/plugin/wix-members-direct-login.md`: form templates, autocomplete roles, password
   reset, and why there are no member passkeys yet.
3. `typescript` (>=5) is an optional peer dependency: the validators parse page TS. Without it, validate
   prints one `[wix-members/typescript-missing]` warning.

### Fixed

1. `agent-kit/` is now included in the published package, so its guides reach consuming projects.
