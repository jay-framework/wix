# wix-members — direct login, sign-up and password reset

Direct member login, sign-up and password reset on your own page: form templates, autocomplete roles, validator rules.

Use this guide when a page logs members in, or signs them up, **on the page itself** with the
`WIX_MEMBERS_CONTEXT` API (`login`, `register`, `verifyEmail`, `sendPasswordReset`). `jay-stack validate`
checks these pages. Every finding starts with `[wix-members/<rule>]`, and each rule has a section below.

## Direct login or Wix-hosted login?

- **Wix-hosted** (`login-indicator` → redirect, see `wix-members-setup.md`): Wix owns the forms, the reset
  flow and the security. Prefer it unless the design needs the form on your page.
- **Direct**: your page renders the form and calls `members.login(email, password)` or
  `members.register(email, password)`. You then own what password managers and members expect: the
  rules below.

## How the validator finds a login page

It reads each `page.ts` and looks for `.withContexts(WIX_MEMBERS_CONTEXT)` → `.withInteractive(fn)`
calling `login(` / `register(` on that context parameter. It follows destructuring (`const { login } = members`),
aliases (`const m = members`), and helpers in a file the page imports directly (`./sign-up.ts`). **Call
`login`/`register`/`sendPasswordReset` in the page file or in such a direct helper.** Deeper calls are not seen,
so the page is not checked.

## Templates

The page must import a wix-members headless contract, or `WIX_MEMBERS_CONTEXT` is not provided and the
page fails to hydrate. The header's login indicator is the usual one:

```html
<script type="application/jay-headless" plugin="@jay-framework/wix-members" contract="login-indicator" key="member"></script>
```

Login (`src/pages/login/page.jay-html`):

```html
<form ref="form">
  <input ref="email" type="email" autocomplete="username" />
  <input ref="password" type="password" autocomplete="current-password" />
  <button type="submit">Log in</button>
  <a href="/forgot-password">Forgot password?</a>
</form>
```

Sign-up:

```html
<form ref="form">
  <input ref="email" type="email" autocomplete="username" />
  <input ref="password" type="password" autocomplete="new-password" />
  <input ref="confirmPassword" type="password" autocomplete="new-password" />
  <button type="submit">Sign up</button>
</form>
```

Verify email (after `emailVerificationRequired`): `<input ref="code" autocomplete="one-time-code" inputmode="numeric">`.

Reset (`src/pages/forgot-password/page.jay-html`): a form with the email input and a submit button.

Wire the form's **submit** event, not a button click, so Enter submits and password managers see a submit:

```ts
function SignupInteractive(props, refs, members) {
    refs.form.onsubmit(({ event }) => {
        event.preventDefault();
        members.register(email(), password());
    });
    // ...
}
```

## Rules

**Severity.** A finding is an **error** (fails CI) only when it is certain: the field really has
`type="password"`, or the stored value is provably the password passed to `login()`/`register()`. A finding
that rests only on a name (a field's `ref`/`name`/`id`, or a storage key) is a **warning**, because a
name is a guess.

### password-not-in-form (error; warning for a field found by name only)

A password field with no `<form>` around it. Password managers detect save and update reliably only on
a real form, and Enter submits only there. Fix: wrap the fields in `<form>` and use `<button type="submit">`.
An input with a `form="<id>"` attribute belongs to that form wherever it sits.

### password-type (warning)

A field named like a password (`ref`/`name`/`id` whose **last** word is `password`, `passwd` or `pwd`,
optionally followed by `again`/`confirm`/`confirmation`/`repeat`, e.g. `newPassword`, `confirm-password`,
`new_password_again`) without `type="password"`. Names that only contain the word, such as
`passwordHint` or `forgotPasswordEmail`, are not password fields. A show/hide toggle may bind the type:
`type="{passwordInputType}"`. The name only marks a password field when the type is `password`,
`text`, absent or bound. Any other explicit type (`email`, `tel`, `checkbox`, `hidden`, `submit`, ...)
is not a password field, so a `resetPasswordEmail` email input, a `showPassword` checkbox or a hidden
`password_reset_token` is fine. This rule is always a warning: the field is not `type="password"`, so only its
name says it holds a password.

### autocomplete-role (error or warning)

**Error** (certain): a `type="password"` field whose `autocomplete` is missing or holds no password token.
Password tokens are `current-password`, `new-password` and `one-time-code`; section names
(`section-signup`) and `webauthn` may sit next to them. A field found by name only gets a warning instead.

**Warning** (inferred): the token does not match what the page seems to do. The page's purpose is guessed
from the APIs it calls:

| Page calls | Expected token |
|---|---|
| `login()` | `current-password` |
| `register()` | `new-password` (password and confirm) |
| both, from two or more plain forms with password fields | one form `current-password`, another `new-password` |

Not flagged:

- a form with both a `current-password` and a `new-password` field: a change-password form, even on a
  page that calls `login()` to re-check the current password;
- a single sign-up form that calls `register()` and then `login()`;
- a `one-time-code` field (a PIN or one-time code, not the account password);
- forms inside child components, which the check cannot see. On a page that calls both APIs, a missing
  role is reported only when the page has no component tags, or when two plain forms use the same role.

With the wrong token, the manager fills an old password on sign-up instead of generating a new one.

### identifier-autocomplete (warning)

The email or username input next to the password has an `autocomplete` token that is neither `username`
nor `email` (e.g. `off`, `name`). Use `autocomplete="username"`. (A **missing** token is reported by jay's
generic form checks, not here.)

### no-password-reset (warning)

The project calls `login()`, but no page calls `sendPasswordReset(email)`. Add a "Forgot password?" page.
If you rely on Wix-hosted reset, suppress it in `.jay`.

### secret-in-storage (error or warning)

`localStorage` / `sessionStorage` (`window.` or `globalThis.` too) `.setItem(…)` of a credential:

- **error**: the value is the password argument passed to the wix-members `login()`/`register()` in the
  same function, whatever the key. Only calls that reach wix-members count: the context parameter
  (`WIX_MEMBERS_CONTEXT` in `.withInteractive`, or a parameter typed `WixMembersContext`) or an import
  from the package. A `login()` of another SDK does not. The stored variable must be that same
  declaration and never reassigned (a shadowing loop variable or a reassigned `password = hash(password)`
  is not the password);
- **warning**: the key's last word is `password`, `passwd`, `pwd` or `secret` (`password`, `userPassword`,
  `clientSecret`). `showPassword`-style keys stored with `'true'`/`'false'` or a number, and keys such as
  `passwordResetSentAt`, are not flagged.

Never store a password or secret in the browser; any script on the site can read it. The password manager
remembers passwords.

### token-in-storage (warning)

`.setItem` with a key such as `accessToken` or `apiAccessKey`. The Wix client already persists the member
session. Read it from the wix-members context (`memberAccessToken()`) instead of keeping your own copy.

### typescript-missing (warning)

These checks parse page TS with `typescript`. Install it as a dev dependency: `npm install -D typescript`.

## Passkeys: not available yet

Wix supports passkeys only for site owners' Wix accounts. Headless **member** login has no WebAuthn API,
so **do not hand-roll WebAuthn** (`navigator.credentials.create/get`) against Wix members. There is no
server to verify it. Keep `autocomplete="username"` on the identifier, so conditional UI
(`autocomplete="username webauthn"`) can be added once Wix exposes member passkeys.

## Suppressing

Per page, in `<head>`:

```html
<script type="application/jay-validations">
  wix-members:
    autocomplete-role: true
</script>
```

Per project, in `.jay` (the only place for `no-password-reset`, `secret-in-storage`, `token-in-storage`):

```yaml
validations:
  wix-members:
    no-password-reset: true
```

A page rule listed in `.jay` is silenced on every page.
