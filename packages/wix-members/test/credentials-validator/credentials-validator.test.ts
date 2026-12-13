/**
 * Credential lifecycle validators (Design Log #74).
 * Each fixture is a project dir; `expected-findings.json` holds the CORRECT findings,
 * written by hand from the design log — never copied from validator output.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { parse } from 'node-html-parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JayHtmlValidationContext } from '@jay-framework/compiler-shared';
import { validateCredentialsPage } from '../../lib/validators/credentials-page-validator';
import { validateCredentialsProject } from '../../lib/validators/credentials-project-validator';

const FIXTURES = path.join(__dirname, 'fixtures');
const GUIDE = 'wix-members-direct-login.md';
const RULE_PREFIX = /^\[wix-members\/([a-z-]+)\]/;

interface ComparableFinding {
    file: string;
    severity: string;
    rule: string;
}

interface RawFinding {
    file: string;
    severity: string;
    message: string;
}

const SECRET_IN_STORAGE_FINDINGS: ComparableFinding[] = [
    { file: 'src/lib/remember.ts', severity: 'warning', rule: 'secret-in-storage' },
    { file: 'src/lib/remember.ts', severity: 'warning', rule: 'secret-in-storage' },
    { file: 'src/lib/sign-in.ts', severity: 'error', rule: 'secret-in-storage' },
    { file: 'src/lib/sign-in.ts', severity: 'error', rule: 'secret-in-storage' },
];

describe('credential lifecycle validators', () => {
    const fixtureNames = fs
        .readdirSync(FIXTURES)
        .filter((name) => fs.statSync(path.join(FIXTURES, name)).isDirectory());

    it.each(fixtureNames)('fixture %s produces exactly its expected findings', async (name) => {
        const projectRoot = path.join(FIXTURES, name);
        const expected: ComparableFinding[] = JSON.parse(
            fs.readFileSync(path.join(projectRoot, 'expected-findings.json'), 'utf8'),
        );
        const findings = await runFixture(projectRoot);
        expect(sortFindings(findings.map(toComparable))).toEqual(sortFindings(expected));
    });

    it('names the rule id and the guide in every message', async () => {
        const findings = await runFixture(path.join(FIXTURES, 'autocomplete-role'));
        expect(findings.length).toBeGreaterThan(0);
        for (const finding of findings) {
            expect(finding.message).toMatch(RULE_PREFIX);
            expect(`${finding.message} ${(finding as any).suggestion ?? ''}`).toContain(GUIDE);
        }
    });

    /**
     * Bug: an input whose ref, name or id contains a password segment counted as a password
     * field whatever its type, so a show-password checkbox got password-type and
     * autocomplete-role errors.
     * Found in: review of the credential lifecycle validators (Design Log #74, follow-up).
     * Expected: no findings for inputs whose type cannot hold a password (checkbox, hidden, submit).
     * Actual: password-type and autocomplete-role errors on each of them.
     */
    /**
     * Bug: a password-named input with an explicit non-password type such as email (a
     * "reset password" email field) counted as a password field, because detection used a
     * deny-list of non-text types that missed email, tel, number and similar.
     * Found in: review of the credential lifecycle validators (Design Log #74, second follow-up).
     * Expected: no findings for a login form with an email field ref="resetPasswordEmail".
     * Actual: password-type and autocomplete-role errors on that field.
     */
    it('does not treat a password-named email input as a password field', async () => {
        const projectRoot = path.join(FIXTURES, 'clean');
        const body = parse(
            '<form><input type="email" ref="email" autocomplete="username">' +
                '<input type="password" ref="password" autocomplete="current-password">' +
                '<input type="email" ref="resetPasswordEmail" autocomplete="email"></form>',
        );
        const findings = await validateCredentialsPage({
            ...pageContext(projectRoot, 'src/pages/login/page.jay-html'),
            body,
        });
        expect(findings).toEqual([]);
    });

    /**
     * Bug: a page context without a body made the page validator throw a TypeError in
     * collectInputs while reading node.childNodes.
     * Found in: review of the credential lifecycle validators (Design Log #74, second follow-up).
     * Expected: no findings and no throw.
     * Actual: validateCredentialsPage rejects with a TypeError.
     */
    it('returns no findings when the page body is missing', async () => {
        const projectRoot = path.join(FIXTURES, 'clean');
        const findings = await validateCredentialsPage({
            ...pageContext(projectRoot, 'src/pages/login/page.jay-html'),
            body: undefined as any,
        });
        expect(findings).toEqual([]);
    });

    it('ignores password-named inputs whose type cannot hold a password', async () => {
        const findings = await runFixture(path.join(FIXTURES, 'near-miss'));
        const nonPasswordInputs = [
            'showPassword',
            'rememberPassword',
            'password_reset_token',
            'submitPassword',
            'resetPasswordEmail',
        ];
        const flagged = findings.filter((finding) =>
            nonPasswordInputs.some((name) => finding.message.includes(`"${name}"`)),
        );
        expect(flagged).toEqual([]);
    });

    describe('when the project has unreadable files', () => {
        const tempRoots: string[] = [];
        afterEach(() => {
            for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
        });

        function copyFixtureToTemp(name: string): string {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), `wix-members-${name}-`));
            tempRoots.push(dir);
            fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
            return dir;
        }

        /**
         * Bug: a `.ts` symlink to a missing file made the project validator throw ENOENT,
         * which jay-stack reports as an unclear validator error.
         * Found in: review of the credential lifecycle validators (Design Log #74, follow-up).
         * Expected: the unreadable file is skipped and every other finding is still reported.
         * Actual: validateCredentialsProject rejects with ENOENT.
         */
        it('skips a broken .ts symlink and still reports the other findings', async () => {
            const projectRoot = copyFixtureToTemp('secret-in-storage');
            fs.symlinkSync(
                path.join(projectRoot, 'missing-target.ts'),
                path.join(projectRoot, 'src/broken.ts'),
            );
            const findings = await runFixture(projectRoot);
            expect(sortFindings(findings.map(toComparable))).toEqual(SECRET_IN_STORAGE_FINDINGS);
        });

        /**
         * Bug: a `.jay` file with malformed YAML made the validators throw a YAMLException.
         * Found in: review of the credential lifecycle validators (Design Log #74, follow-up).
         * Expected: the malformed `.jay` counts as no suppressions and findings are reported normally.
         * Actual: validateCredentialsProject rejects with a YAMLException.
         */
        it('treats a malformed .jay as no suppressions', async () => {
            const projectRoot = copyFixtureToTemp('secret-in-storage');
            fs.writeFileSync(
                path.join(projectRoot, '.jay'),
                'validations:\n  wix-members: [unclosed\n',
            );
            const findings = await runFixture(projectRoot);
            expect(sortFindings(findings.map(toComparable))).toEqual(SECRET_IN_STORAGE_FINDINGS);
        });
    });

    describe('when the file system has unexpected entries', () => {
        const tempRoots: string[] = [];
        afterEach(() => {
            for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
        });

        function copyFixtureToTemp(name: string): string {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), `wix-members-${name}-`));
            tempRoots.push(dir);
            fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
            return dir;
        }

        /**
         * Bug: a `.jay` that is a directory made both validators throw EISDIR.
         * Found in: review of the credential lifecycle validators (Design Log #74, second follow-up).
         * Expected: the `.jay` counts as absent and every finding is still reported.
         * Actual: validateCredentialsPage and validateCredentialsProject reject with EISDIR.
         */
        it('treats a .jay directory as no config', async () => {
            const projectRoot = copyFixtureToTemp('password-type');
            fs.mkdirSync(path.join(projectRoot, '.jay'));
            const expected = JSON.parse(
                fs.readFileSync(path.join(projectRoot, 'expected-findings.json'), 'utf8'),
            );
            const findings = await runFixture(projectRoot);
            expect(sortFindings(findings.map(toComparable))).toEqual(sortFindings(expected));
        });

        /**
         * Bug: a `.jay` devServer.pagesBase pointing at a file made readdirSync throw ENOTDIR.
         * Found in: review of the credential lifecycle validators (Design Log #74, second follow-up).
         * Expected: the pages dir counts as empty, so no page is scanned and no finding is reported.
         * Actual: validateCredentialsProject rejects with ENOTDIR.
         */
        it('treats a pagesBase that is a file as an empty pages dir', async () => {
            const projectRoot = copyFixtureToTemp('password-type');
            fs.writeFileSync(
                path.join(projectRoot, '.jay'),
                'devServer:\n  pagesBase: notes.txt\n',
            );
            fs.writeFileSync(path.join(projectRoot, 'notes.txt'), 'not a dir');
            expect(await validateCredentialsProject({ projectRoot })).toEqual([]);
        });

        /**
         * Bug: an unreadable directory made readdirSync throw EACCES.
         * Found in: review of the credential lifecycle validators (Design Log #74, second follow-up).
         * Expected: the unreadable directory counts as empty and every other finding is reported.
         * Actual: validateCredentialsProject rejects with EACCES.
         */
        it.skipIf(process.getuid?.() === 0)(
            'skips an unreadable directory and still reports the other findings',
            async () => {
                const projectRoot = copyFixtureToTemp('secret-in-storage');
                const locked = path.join(projectRoot, 'src/locked');
                fs.mkdirSync(locked);
                fs.chmodSync(locked, 0o000);
                try {
                    const findings = await validateCredentialsProject({ projectRoot });
                    expect(findings.map((f) => toComparable(f as RawFinding))).toEqual(
                        SECRET_IN_STORAGE_FINDINGS,
                    );
                } finally {
                    fs.chmodSync(locked, 0o700);
                }
            },
        );
    });

    describe('when a page is written ad hoc', () => {
        const tempRoots: string[] = [];
        afterEach(() => {
            for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
        });

        /** Writes `body` as a page whose page.ts is copied from an autocomplete-role page. */
        async function validateAdHocPage(pageKind: string, body: string) {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wix-members-adhoc-'));
            tempRoots.push(root);
            const pageDir = path.join(root, 'src/pages/x');
            fs.mkdirSync(pageDir, { recursive: true });
            const source = path.join(FIXTURES, 'autocomplete-role/src/pages', pageKind, 'page.ts');
            fs.copyFileSync(source, path.join(pageDir, 'page.ts'));
            const html = `<html><head></head><body>${body}</body></html>`;
            fs.writeFileSync(path.join(pageDir, 'page.jay-html'), html);
            return validateCredentialsPage(pageContext(root, 'src/pages/x/page.jay-html'));
        }

        const LOGIN_FORM =
            '<form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
            '<input ref="password" type="password" autocomplete="current-password"/></form>';

        /**
         * Bug: any ref, name or id that merely contained "password" made an untyped input a
         * password field, so a forgot-password email field on a login page was flagged.
         * Found in: review of the credential lifecycle validators (Design Log #74, fourth follow-up).
         * Expected: no findings.
         * Actual: password-type and autocomplete-role errors on forgotPasswordEmail.
         */
        it('does not treat an untyped forgotPasswordEmail input as a password field', async () => {
            const findings = await validateAdHocPage(
                'login',
                `<div>${LOGIN_FORM}<form ref="reset"><input ref="forgotPasswordEmail" autocomplete="email"/></form></div>`,
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: an untyped passwordHint input on a sign-up page counted as a password field.
         * Found in: review of the credential lifecycle validators (Design Log #74, fourth follow-up).
         * Expected: no findings.
         * Actual: password-type and autocomplete-role errors on passwordHint.
         */
        it('does not treat an untyped passwordHint input as a password field', async () => {
            const findings = await validateAdHocPage(
                'signup',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="email"/>' +
                    '<input ref="password" type="password" autocomplete="new-password"/>' +
                    '<input ref="passwordHint" autocomplete="off"/></form></div>',
            );
            expect(findings).toEqual([]);
        });

        it('still flags untyped inputs whose last name segment is password', async () => {
            const findings = await validateAdHocPage(
                'signup',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="email"/>' +
                    '<input ref="newPassword" autocomplete="new-password"/>' +
                    '<input name="confirm-password" type="text" autocomplete="new-password"/>' +
                    '<input id="user_password" autocomplete="new-password"/>' +
                    '<input ref="passwordConfirmQuestion" autocomplete="off"/></form></div>',
            );
            expect(findings.map((f) => f.element).sort()).toEqual([
                '<input id="user_password">',
                '<input name="confirm-password">',
                '<input ref="newPassword">',
            ]);
            expect(findings.every((f) => f.message.includes('[wix-members/password-type]'))).toBe(
                true,
            );
        });

        /**
         * Bug: a page calling login() and register() whose forms live in child components
         * got "needs one form per role", though the validator cannot see inside components.
         * Found in: review of the credential lifecycle validators (Design Log #74, fourth follow-up).
         * Expected: no findings.
         * Actual: one autocomplete-role error.
         */
        it('does not flag a combined page whose forms are all in components', async () => {
            const findings = await validateAdHocPage(
                'combined',
                '<div><login-form:form></login-form:form><SignupForm/></div>',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a combined page with a real login form next to a sign-up component got
         * "needs one form per role".
         * Found in: review of the credential lifecycle validators (Design Log #74, fourth follow-up).
         * Expected: no findings.
         * Actual: one autocomplete-role error.
         */
        it('does not flag a combined page with one plain form and one component form', async () => {
            const findings = await validateAdHocPage(
                'combined',
                `<div>${LOGIN_FORM}<SignupForm/></div>`,
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a combined page with only a passkey button and no password fields got
         * "needs one form per role".
         * Found in: review of the credential lifecycle validators (Design Log #74, fourth follow-up).
         * Expected: no findings.
         * Actual: one autocomplete-role error.
         */
        it('does not flag a combined page with no password fields', async () => {
            const findings = await validateAdHocPage(
                'combined',
                '<div><button ref="passkey">Use passkey</button></div>',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a password field that holds a PIN or one-time code (type="password",
         * autocomplete="one-time-code") got an autocomplete-role error.
         * Found in: review of the credential lifecycle validators (Design Log #74, severity follow-up).
         * Expected: no findings.
         * Actual: one autocomplete-role error on the pin field.
         */
        it('does not flag a one-time-code password field', async () => {
            const findings = await validateAdHocPage(
                'login',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
                    '<input ref="password" type="password" autocomplete="current-password"/>' +
                    '<input ref="pin" type="password" autocomplete="one-time-code"/></form></div>',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: findings that rest only on a field name failed CI as errors, though the name is
         * a guess (five review rounds found name-based false errors).
         * Found in: review of the credential lifecycle validators (Design Log #74, severity follow-up).
         * Expected: password-not-in-form, password-type and autocomplete-role, all warnings.
         * Actual: all three are errors.
         */
        it('reports name-only password fields as warnings', async () => {
            const findings = await validateAdHocPage(
                'signup',
                '<div><input ref="newPassword"/></div>',
            );
            expect(findings.map((f) => [ruleOf(f.message), f.severity]).sort()).toEqual([
                ['autocomplete-role', 'warning'],
                ['password-not-in-form', 'warning'],
                ['password-type', 'warning'],
            ]);
        });

        /**
         * Bug: a combined page form whose only password field is named, not typed, got an
         * autocomplete-role error for mixed roles.
         * Found in: review of the credential lifecycle validators (Design Log #74, severity follow-up).
         * Expected: no autocomplete-role finding; a form with current-password and new-password
         * is a change-password form (purpose follow-up).
         * Actual: it is an error.
         */
        it('does not flag a current-password + new-password form on a combined page', async () => {
            const findings = await validateAdHocPage(
                'combined',
                '<div><form ref="form"><input ref="password" type="password" autocomplete="current-password"/>' +
                    '<input ref="newPassword" type="text" autocomplete="new-password"/></form><SignupForm/></div>',
            );
            const roleFindings = findings.filter((f) => ruleOf(f.message) === 'autocomplete-role');
            expect(roleFindings).toEqual([]);
        });

        /**
         * Bug: only an ancestor <form> counted, so an input bound by its form attribute was outside.
         * Found in: review of the credential lifecycle validators (Design Log #74, symbol follow-up).
         * Expected: no findings.
         * Actual: one password-not-in-form finding.
         */
        it('counts an input with a form attribute as inside that form', async () => {
            const findings = await validateAdHocPage(
                'login',
                '<div><form id="f" ref="form"><input ref="email" type="email" autocomplete="username"/></form>' +
                    '<dialog><input ref="password" type="password" form="f" autocomplete="current-password"/></dialog></div>',
            );
            expect(findings).toEqual([]);
        });

        it('flags a combined page whose two plain forms both use current-password', async () => {
            const findings = await validateAdHocPage(
                'combined',
                `<div>${LOGIN_FORM}${LOGIN_FORM.replace('ref="form"', 'ref="other"')}<SignupForm/></div>`,
            );
            expect(findings.map((f) => [ruleOf(f.message), f.severity])).toEqual([
                ['autocomplete-role', 'warning'],
            ]);
        });

        /**
         * Bug: a sign-up page with one form of new-password fields that awaits register() and
         * then login() got "needs one form with current-password and one with new-password".
         * Found in: review of the credential lifecycle validators (Design Log #74, purpose follow-up).
         * Expected: no findings; one form calling both APIs is a normal sign-up.
         * Actual: one autocomplete-role error.
         */
        it('does not flag a sign-up form that registers and then logs in', async () => {
            const findings = await validateAdHocPage(
                'combined',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
                    '<input ref="password" type="password" autocomplete="new-password"/>' +
                    '<input ref="confirmPassword" type="password" autocomplete="new-password"/>' +
                    '<button type="submit">Sign up</button></form></div>',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: an account-settings page that calls login() to re-check the current password got
         * an error on its new-password field ("must use current-password").
         * Found in: review of the credential lifecycle validators (Design Log #74, purpose follow-up).
         * Expected: no findings; a form with current-password and new-password is a change-password form.
         * Actual: one autocomplete-role error on the newPassword field.
         */
        it('does not flag a change-password form on a page that calls login()', async () => {
            const findings = await validateAdHocPage(
                'login',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
                    '<input ref="password" type="password" autocomplete="current-password"/>' +
                    '<input ref="newPassword" type="password" autocomplete="new-password"/></form></div>',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: choosing current-password vs new-password from the API the page calls is a guess
         * about the page's purpose, yet a mismatch failed CI as an error.
         * Found in: review of the credential lifecycle validators (Design Log #74, purpose follow-up).
         * Expected: one autocomplete-role warning.
         * Actual: one autocomplete-role error.
         */
        it('reports a role that does not match the page API as a warning', async () => {
            const findings = await validateAdHocPage(
                'login',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
                    '<input ref="password" type="password" autocomplete="new-password"/></form></div>',
            );
            expect(findings.map((f) => [ruleOf(f.message), f.severity])).toEqual([
                ['autocomplete-role', 'warning'],
            ]);
        });

        it.each(['off', 'username', ''])(
            'reports a type="password" field with autocomplete="%s" as an error',
            async (value) => {
                const findings = await validateAdHocPage(
                    'login',
                    '<div><form ref="form"><input ref="email" type="email" autocomplete="username"/>' +
                        `<input ref="password" type="password" autocomplete="${value}"/></form></div>`,
                );
                expect(findings.map((f) => [ruleOf(f.message), f.severity])).toEqual([
                    ['autocomplete-role', 'error'],
                ]);
            },
        );

        it('accepts section and webauthn qualifiers on a password token', async () => {
            const findings = await validateAdHocPage(
                'signup',
                '<div><form ref="form"><input ref="email" type="email" autocomplete="email"/>' +
                    '<input ref="password" type="password" autocomplete="section-signup new-password webauthn"/></form></div>',
            );
            expect(findings).toEqual([]);
        });

        it.each([
            [
                'login',
                `<div><form ref="form"><input ref="email" autocomplete="username"/><input ref="password" type="{pwType}" autocomplete="current-password"/><input ref="showPassword" type="checkbox"/><button ref="togglePassword">show</button></form></div>`,
            ],
            [
                'login',
                `<div><form ref="form"><input ref="email" type="email" autocomplete="username"/><input ref="password" type="password" autocomplete="current-password"/><input ref="otp" inputmode="numeric" autocomplete="one-time-code"/></form></div>`,
            ],
            [
                'login',
                `<div><form ref="form"><input ref="usernameOrEmail" autocomplete="username"/><input ref="password" type="password" autocomplete="current-password webauthn"/></form></div>`,
            ],
            [
                'signup',
                `<div><form ref="form"><input ref="email" type="email" autocomplete="email"/><input ref="password" type="password" autocomplete="new-password"/><input ref="passwordStrength" type="range"/></form></div>`,
            ],
            [
                'login',
                `<div><form ref="form"><input ref="email" type="email" autocomplete="username"/><input ref="pw" TYPE="password" autocomplete="Current-Password"/></form></div>`,
            ],
        ])('reports nothing for a correct %s page (case %#)', async (kind, body) => {
            expect(await validateAdHocPage(kind, body)).toEqual([]);
        });
    });

    describe('when a storage write follows a login() call', () => {
        const tempRoots: string[] = [];
        afterEach(() => {
            for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
        });

        async function validateStoreFile(source: string) {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wix-members-store-'));
            tempRoots.push(root);
            fs.mkdirSync(path.join(root, 'src/lib'), { recursive: true });
            fs.writeFileSync(path.join(root, 'src/lib/store.ts'), source);
            const findings = await validateCredentialsProject({ projectRoot: root });
            return findings.map((f) => [ruleOf(f.message), f.severity]);
        }

        /**
         * Bug: any callee named login or register counted, so storing the token passed to an
         * analytics login() got a secret-in-storage error.
         * Found in: review of the credential lifecycle validators (Design Log #74, purpose follow-up).
         * Expected: no findings.
         * Actual: one secret-in-storage error.
         */
        it('ignores a login() that is not from wix-members', async () => {
            const findings = await validateStoreFile(
                'declare const analytics: any;\n' +
                    'export async function track(provider: string, token: string) {\n' +
                    '    await analytics.login(provider, token);\n' +
                    "    localStorage.setItem('session', token);\n}\n",
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a login() imported from a local module counted as the wix-members login().
         * Found in: review of the credential lifecycle validators (Design Log #74, purpose follow-up).
         * Expected: no findings (the key names no secret).
         * Actual: one secret-in-storage error.
         */
        it('ignores a login() imported from a non-wix-members module', async () => {
            const findings = await validateStoreFile(
                "import { login } from './auth';\n" +
                    'export async function a(email: string, code: string) {\n' +
                    '    await login(email, code);\n' +
                    "    localStorage.setItem('lastCode', code);\n}\n",
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: the password was matched by name only, so storing a reassigned hash of it was an error.
         * Found in: review of the credential lifecycle validators (Design Log #74, symbol follow-up).
         * Expected: no findings; the value is not provably the password and 'pwHash' names no secret.
         * Actual: one secret-in-storage error.
         */
        it('does not report a reassigned password variable as an error', async () => {
            const findings = await validateStoreFile(
                "import { login } from '@jay-framework/wix-members';\n" +
                    'declare function hash(value: string): string;\n' +
                    'export async function a(email: string, password: string) {\n' +
                    '    await login(email, password);\n' +
                    '    password = hash(password);\n' +
                    "    localStorage.setItem('pwHash', password);\n}\n",
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a loop variable shadowing the password was matched by name and reported as an error.
         * Found in: review of the credential lifecycle validators (Design Log #74, symbol follow-up).
         * Expected: no findings.
         * Actual: one secret-in-storage error.
         */
        it('ignores a shadowing variable with the password name', async () => {
            const findings = await validateStoreFile(
                "import { login } from '@jay-framework/wix-members';\n" +
                    'export async function a(email: string, password: string) {\n' +
                    '    await login(email, password);\n' +
                    "    for (const password of ['x']) localStorage.setItem('lastItem', password);\n}\n",
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a const declared inside a switch case did not shadow the password parameter,
         * so storing it was reported as an error.
         * Found in: review of the credential lifecycle validators (Design Log #74, symbol follow-up).
         * Expected: no findings.
         * Actual: one secret-in-storage error.
         */
        it('ignores a switch-case variable with the password name', async () => {
            const findings = await validateStoreFile(
                "import { login } from '@jay-framework/wix-members';\n" +
                    'export async function a(email: string, password: string, mode: string) {\n' +
                    '    await login(email, password);\n' +
                    '    switch (mode) {\n' +
                    "        case 'x':\n" +
                    "            const password = 'unrelated';\n" +
                    "            localStorage.setItem('lastItem', password);\n" +
                    '    }\n}\n',
            );
            expect(findings).toEqual([]);
        });

        /**
         * Bug: a second `var` declaration with a new value was not counted as a write,
         * so storing the new value was reported as storing the password.
         * Found in: review of the credential lifecycle validators (Design Log #74, symbol follow-up).
         * Expected: no findings.
         * Actual: one secret-in-storage error.
         */
        it.each([
            [
                'a var declared again',
                "import { login } from '@jay-framework/wix-members';\n" +
                    'declare function other(): string;\n' +
                    'export async function a(email: string, input: string) {\n' +
                    '    var chosen = input;\n' +
                    '    await login(email, chosen);\n' +
                    '    var chosen = other();\n' +
                    "    localStorage.setItem('lastItem', chosen);\n}\n",
            ],
            [
                'a parameter declared again by a var in a block',
                "import { login } from '@jay-framework/wix-members';\n" +
                    'declare function other(): string;\n' +
                    'export async function a(email: string, chosen: string) {\n' +
                    '    await login(email, chosen);\n' +
                    '    if (email) {\n' +
                    '        var chosen = other();\n' +
                    '    }\n' +
                    "    localStorage.setItem('lastItem', chosen);\n}\n",
            ],
            [
                'a var object pattern declared again',
                "import { login } from '@jay-framework/wix-members';\n" +
                    'declare function other(): string;\n' +
                    'export async function a(email: string, chosen: string) {\n' +
                    '    await login(email, chosen);\n' +
                    '    var { chosen } = { chosen: other() };\n' +
                    "    localStorage.setItem('lastItem', chosen);\n}\n",
            ],
            [
                'a var array pattern declared again',
                "import { login } from '@jay-framework/wix-members';\n" +
                    'declare function other(): string;\n' +
                    'export async function a(email: string, chosen: string) {\n' +
                    '    await login(email, chosen);\n' +
                    '    var [chosen] = [other()];\n' +
                    "    localStorage.setItem('lastItem', chosen);\n}\n",
            ],
        ])('ignores a value written by %s', async (_label, source) => {
            const findings = await validateStoreFile(source);
            expect(findings).toEqual([]);
        });

        it.each([
            [
                'an aliased import',
                "import { login as signIn } from '@jay-framework/wix-members';\n" +
                    'export async function a(email: string, chosen: string) {\n' +
                    '    await signIn(email, chosen);\n' +
                    "    localStorage.setItem('lastLogin', chosen);\n}\n",
            ],
            [
                'a namespace import',
                "import * as members from '@jay-framework/wix-members/client';\n" +
                    'export async function a(email: string, chosen: string) {\n' +
                    '    await members.register(email, chosen);\n' +
                    "    localStorage.setItem('lastLogin', chosen);\n}\n",
            ],
            [
                'a destructured WixMembersContext parameter',
                "import type { WixMembersContext as Members } from '@jay-framework/wix-members';\n" +
                    'export async function a({ login: logIn }: Members, email: string, chosen: string) {\n' +
                    '    await logIn(email, chosen);\n' +
                    "    localStorage.setItem('lastLogin', chosen);\n}\n",
            ],
            [
                'the WIX_MEMBERS_CONTEXT of an interactive component',
                "import { makeJayStackComponent } from '@jay-framework/fullstack-component';\n" +
                    "import { WIX_MEMBERS_CONTEXT } from '@jay-framework/wix-members/client';\n" +
                    'function Interactive(props: any, refs: any, members: any) {\n' +
                    '    refs.form.onsubmit(async () => {\n' +
                    '        const chosen = refs.password.value;\n' +
                    "        await members.login('a@b.c', chosen);\n" +
                    "        localStorage.setItem('lastLogin', chosen);\n" +
                    '    });\n    return { render: () => ({}) };\n}\n' +
                    'export const page = makeJayStackComponent().withProps()' +
                    '.withContexts(WIX_MEMBERS_CONTEXT).withInteractive(Interactive);\n',
            ],
        ])('reports storing the wix-members password from %s as an error', async (_, source) => {
            expect(await validateStoreFile(source)).toEqual([['secret-in-storage', 'error']]);
        });
    });

    describe('when cwd is not the project root', () => {
        const originalCwd = process.cwd();
        afterEach(() => process.chdir(originalCwd));

        it('still matches pages by their project-relative filePath', async () => {
            process.chdir(path.join(FIXTURES, 'clean'));
            const findings = await runFixture(path.join(FIXTURES, 'password-type'));
            expect(
                findings.map(toComparable).filter((f) => f.rule === 'password-type'),
            ).toHaveLength(2);
        });
    });
});

describe('when typescript is not installed', () => {
    afterEach(() => {
        vi.doUnmock('../../lib/validators/load-typescript');
        vi.resetModules();
    });

    it('the project validator warns once and the page validator stays silent', async () => {
        vi.resetModules();
        vi.doMock('../../lib/validators/load-typescript', async (importOriginal) => {
            const actual =
                await importOriginal<typeof import('../../lib/validators/load-typescript')>();
            return {
                ...actual,
                loadTypeScript: async () => {
                    throw new actual.TypeScriptMissingError(
                        new Error("Cannot find module 'typescript'"),
                    );
                },
            };
        });
        const project = await import('../../lib/validators/credentials-project-validator');
        const page = await import('../../lib/validators/credentials-page-validator');
        const projectRoot = path.join(FIXTURES, 'password-not-in-form');

        const projectFindings = await project.validateCredentialsProject({ projectRoot });
        const pageFindings = await page.validateCredentialsPage(
            pageContext(projectRoot, 'src/pages/signup/page.jay-html'),
        );

        expect(projectFindings).toEqual([
            expect.objectContaining({
                severity: 'warning',
                file: 'package.json',
                message: expect.stringMatching(/^\[wix-members\/typescript-missing\]/),
            }),
        ]);
        expect(pageFindings).toEqual([]);
    });
});

async function runFixture(projectRoot: string): Promise<RawFinding[]> {
    const findings: RawFinding[] = [];
    for (const relativePage of listJayHtmlFiles(projectRoot)) {
        const pageFindings = await validateCredentialsPage(pageContext(projectRoot, relativePage));
        findings.push(...pageFindings.map((finding) => ({ ...finding, file: relativePage })));
    }
    findings.push(...(await validateCredentialsProject({ projectRoot })));
    return findings;
}

/** Builds the context the way jay hands it: `<body>` node, project-relative filePath. */
function pageContext(projectRoot: string, relativePage: string): JayHtmlValidationContext {
    const source = fs.readFileSync(path.join(projectRoot, relativePage), 'utf8');
    const document = parse(source);
    return {
        body: document.querySelector('body') ?? document,
        filePath: relativePage,
        projectRoot,
        validationOverrides: readPageOverrides(document),
        headlessImports: [],
    };
}

function readPageOverrides(document: ReturnType<typeof parse>) {
    const script = document.querySelector('script[type="application/jay-validations"]');
    if (!script) return undefined;
    return yaml.load(script.text) as JayHtmlValidationContext['validationOverrides'];
}

function listJayHtmlFiles(projectRoot: string, dir = projectRoot): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return listJayHtmlFiles(projectRoot, full);
        return entry.name.endsWith('.jay-html') ? [path.relative(projectRoot, full)] : [];
    });
}

function ruleOf(message: string): string | undefined {
    return message.match(RULE_PREFIX)?.[1];
}

function toComparable(finding: RawFinding): ComparableFinding {
    const rule = finding.message.match(RULE_PREFIX)?.[1] ?? `UNPREFIXED: ${finding.message}`;
    return { file: finding.file, severity: finding.severity, rule };
}

function sortFindings(findings: ComparableFinding[]): ComparableFinding[] {
    const key = (f: ComparableFinding) => `${f.file}|${f.rule}|${f.severity}`;
    return [...findings].sort((a, b) => key(a).localeCompare(key(b)));
}
