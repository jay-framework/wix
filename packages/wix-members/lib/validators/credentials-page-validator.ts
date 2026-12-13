import * as path from 'node:path';
import type {
    JayHtmlValidationContext,
    JayHtmlValidationFinding,
    JayHtmlValidatorFn,
} from '@jay-framework/compiler-shared';
import {
    PLUGIN_KEY,
    isPasswordFieldName,
    ruleMessage,
    ruleSuggestion,
    type CredentialRuleId,
} from './credential-rules';
import { findAuthPages, type AuthCall } from './find-auth-pages';
import { loadJayConfigForCredentials } from './load-validation-suppressions';
import { TypeScriptMissingError } from './load-typescript';

/**
 * Login / sign-up page rules (Design Log #74): password fields in a real <form>, typed
 * `password`, with the autocomplete role that matches the API the page calls.
 */
export const validateCredentialsPage: JayHtmlValidatorFn = async (ctx) => {
    const calls = await authCallsOfPage(ctx);
    if (!calls || !ctx.body) return [];
    const isSuppressed = pageSuppressions(ctx);
    const fields = collectInputs(ctx.body);
    const hasComponents = containsComponentTag(ctx.body);
    const passwordFields = fields.filter((field) => field.isPassword);
    const findings = [
        ...passwordNotInForm(passwordFields),
        ...passwordType(passwordFields),
        ...autocompleteRole(passwordFields, calls, hasComponents),
        ...identifierAutocomplete(fields),
    ];
    return findings.filter((finding) => !isSuppressed(finding.rule)).map(({ rule, ...f }) => f);
};

async function authCallsOfPage(ctx: JayHtmlValidationContext): Promise<Set<AuthCall> | undefined> {
    try {
        const scan = await findAuthPages(ctx.projectRoot);
        // jay passes filePath project-relative; resolving it against cwd would miss the page.
        const pagePath = path.resolve(ctx.projectRoot, ctx.filePath);
        return scan.pages.find((page) => page.pageJayHtml === pagePath)?.calls;
    } catch (error) {
        // The project validator reports a missing typescript once; stay silent here.
        if (error instanceof TypeScriptMissingError) return undefined;
        throw error;
    }
}

function pageSuppressions(ctx: JayHtmlValidationContext): (rule: CredentialRuleId) => boolean {
    const pageOverrides = ctx.validationOverrides?.[PLUGIN_KEY] ?? {};
    const { suppressions } = loadJayConfigForCredentials(ctx.projectRoot);
    return (rule) => pageOverrides[rule] === true || suppressions[rule] === true;
}

// --- DOM model ------------------------------------------------------------------------------

interface InputField {
    element: any;
    form: any | undefined;
    label: string;
    isPassword: boolean;
    /** Static attribute value; `undefined` when absent; `BOUND` when it contains a binding. */
    type: string | undefined | typeof BOUND;
    autocomplete: string | undefined | typeof BOUND;
}

const BOUND = Symbol('bound');
const IDENTITY_ATTRS = ['ref', 'name', 'id'];

function collectInputs(root: any): InputField[] {
    const fields: InputField[] = [];
    walk(root, undefined, (element, form) => {
        if (tagOf(element) !== 'input') return;
        const type = staticAttr(element, 'type');
        const names = IDENTITY_ATTRS.map((attr) => element.getAttribute?.(attr)).filter(Boolean);
        fields.push({
            element,
            form,
            label: describe(element),
            isPassword: isPasswordField(type, names),
            type,
            autocomplete: staticAttr(element, 'autocomplete'),
        });
    });
    return fields;
}

/**
 * Types a password-named input may have and still be a (mistyped) password field. Any other
 * explicit type (email, tel, checkbox, hidden, ...) means the input holds something else.
 */
const TYPES_THAT_MAY_HOLD_A_PASSWORD = new Set(['password', 'text']);

function isPasswordField(type: InputField['type'], names: string[]): boolean {
    if (typeof type === 'string' && type.toLowerCase() === 'password') return true;
    const mayHoldPassword =
        typeof type !== 'string' || TYPES_THAT_MAY_HOLD_A_PASSWORD.has(type.toLowerCase());
    return mayHoldPassword && names.some((name) => isPasswordFieldName(name));
}

/** Walks plain elements (forEach/if included); nested component tags are not entered. */
function walk(node: any, form: any, onElement: (element: any, form: any) => void): void {
    for (const child of node.childNodes ?? []) {
        if (child.nodeType !== 1) continue;
        if (isComponentTag(child)) continue;
        onElement(child, formOwnerOf(child, form));
        walk(child, tagOf(child) === 'form' ? child : form, onElement);
    }
}

/**
 * An element's form: a non-empty `form` attribute binds it to `<form id>` wherever it sits
 * (bound or unmatched ids still count, keyed by the attribute value); otherwise the ancestor.
 */
function formOwnerOf(element: any, ancestorForm: any): any {
    const formId: string | undefined = element.getAttribute?.('form');
    if (!formId) return ancestorForm;
    return formsById(element).get(formId) ?? `form#${formId}`;
}

function formsById(element: any): Map<string, any> {
    let root = element;
    while (root.parentNode) root = root.parentNode;
    const forms = new Map<string, any>();
    const collect = (node: any): void => {
        for (const child of node.childNodes ?? []) {
            if (child.nodeType !== 1) continue;
            const id = child.getAttribute?.('id');
            if (tagOf(child) === 'form' && id) forms.set(id, child);
            collect(child);
        }
    };
    collect(root);
    return forms;
}

function containsComponentTag(node: any): boolean {
    return (node.childNodes ?? []).some(
        (child: any) =>
            child.nodeType === 1 && (isComponentTag(child) || containsComponentTag(child)),
    );
}

function tagOf(element: any): string {
    return (element.rawTagName ?? '').toLowerCase();
}

function isComponentTag(element: any): boolean {
    const raw: string = element.rawTagName ?? '';
    return raw.includes(':') || /^[A-Z]/.test(raw);
}

function staticAttr(element: any, name: string): string | undefined | typeof BOUND {
    const value: string | undefined = element.getAttribute?.(name);
    if (value === undefined) return undefined;
    return value.includes('{') ? BOUND : value;
}

function describe(element: any): string {
    for (const attr of IDENTITY_ATTRS) {
        const value = element.getAttribute?.(attr);
        if (value) return `<input ${attr}="${value}">`;
    }
    return '<input>';
}

function tokens(value: string | undefined): string[] {
    return (value ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

// --- Rules ----------------------------------------------------------------------------------

type RuleFinding = JayHtmlValidationFinding & { rule: CredentialRuleId };

function finding(
    rule: CredentialRuleId,
    severity: 'error' | 'warning',
    field: InputField | undefined,
    message: string,
    suggestion: string,
): RuleFinding {
    return {
        rule,
        severity,
        message: ruleMessage(rule, message),
        suggestion: ruleSuggestion(suggestion, rule),
        element: field?.label ?? '<form>',
        attribute:
            rule === 'password-type'
                ? 'type'
                : rule === 'password-not-in-form'
                  ? undefined
                  : 'autocomplete',
    };
}

/**
 * A finding is certain only for a real type="password" field; one found by its name alone is
 * a guess and must not fail CI (Design Log #74, severity follow-up).
 */
function severityFor(fields: InputField[]): 'error' | 'warning' {
    return fields.every(hasPasswordType) ? 'error' : 'warning';
}

function hasPasswordType(field: InputField): boolean {
    return typeof field.type === 'string' && field.type.toLowerCase() === 'password';
}

function passwordNotInForm(passwordFields: InputField[]): RuleFinding[] {
    return passwordFields
        .filter((field) => !field.form)
        .map((field) =>
            finding(
                'password-not-in-form',
                severityFor([field]),
                field,
                `${field.label} is a password field outside any <form>, so password managers do not reliably offer to save it and Enter does not submit.`,
                'Wrap the fields in <form ref="form"> with a <button type="submit"> and handle the form submit event.',
            ),
        );
}

function passwordType(passwordFields: InputField[]): RuleFinding[] {
    return passwordFields
        .filter((field) => field.type !== BOUND && field.type?.toLowerCase() !== 'password')
        .map((field) =>
            finding(
                'password-type',
                'warning',
                field,
                `${field.label} holds a password but has type="${typeof field.type === 'string' ? field.type : 'text'}", so it is shown on screen and not treated as a password.`,
                'Set type="password" (a show/hide toggle may bind type="{…}").',
            ),
        );
}

const ROLE: Record<AuthCall, string> = { login: 'current-password', register: 'new-password' };
const PASSWORD_TOKENS = new Set([ROLE.login, ROLE.register, 'one-time-code']);

/**
 * Certain: a password field whose autocomplete holds no password token at all (error on a real
 * type="password" field). Inferred: which of current-password / new-password the page needs,
 * guessed from the APIs it calls, so a mismatch is only a warning (Design Log #74, purpose
 * follow-up). A form with both roles is a change-password form and is never flagged.
 */
function autocompleteRole(
    passwordFields: InputField[],
    calls: Set<AuthCall>,
    hasComponents: boolean,
): RuleFinding[] {
    const checked = passwordFields.filter((field) => field.autocomplete !== BOUND);
    const withRole = checked.filter((field) => passwordToken(field) !== undefined);
    return [
        ...checked.filter((field) => passwordToken(field) === undefined).map(missingRole),
        ...(calls.size === 2
            ? combinedPageRoles(withRole, hasComponents)
            : mismatchedRoles(withRole, [...calls][0])),
    ];
}

function passwordToken(field: InputField): string | undefined {
    return tokens(field.autocomplete as string | undefined).find((t) => PASSWORD_TOKENS.has(t));
}

function missingRole(field: InputField): RuleFinding {
    return finding(
        'autocomplete-role',
        severityFor([field]),
        field,
        `${field.label} is a password field without a password autocomplete token (found ${foundToken(field)}), so password managers do not fill or save it.`,
        'Set autocomplete="current-password" on a login form or autocomplete="new-password" on a sign-up form.',
    );
}

function mismatchedRoles(fields: InputField[], call: AuthCall): RuleFinding[] {
    const role = ROLE[call];
    return fields
        .filter((field) => !isInChangePasswordForm(field, fields))
        .filter(
            (field) => passwordToken(field) !== 'one-time-code' && passwordToken(field) !== role,
        )
        .map((field) =>
            finding(
                'autocomplete-role',
                'warning',
                field,
                `This page calls ${call}(), so ${field.label} probably needs autocomplete="${role}" (found ${foundToken(field)}).`,
                `Set autocomplete="${role}", or suppress this rule if the page has another purpose.`,
            ),
        );
}

function isInChangePasswordForm(field: InputField, fields: InputField[]): boolean {
    if (!field.form) return false;
    const formTokens = new Set(fields.filter((f) => f.form === field.form).map(passwordToken));
    return formTokens.has(ROLE.login) && formTokens.has(ROLE.register);
}

/**
 * A page calling both login() and register() with two or more plain forms holding password
 * fields: expect one login form and one sign-up form. One form calling both APIs is a sign-up
 * that logs in afterwards, so it is not checked. Forms inside child components are invisible
 * here, so a missing role is reported only when no component could supply it, or when two
 * plain forms claim the same role. The page's purpose is inferred, so this is a warning.
 */
function combinedPageRoles(fields: InputField[], hasComponents: boolean): RuleFinding[] {
    const formRoles = plainFormRoles(fields);
    if (formRoles.length < 2) return [];
    const missing = !formRoles.includes(ROLE.login) || !formRoles.includes(ROLE.register);
    const duplicated = new Set(formRoles).size < formRoles.length;
    if (!missing || (hasComponents && !duplicated)) return [];
    return [
        finding(
            'autocomplete-role',
            'warning',
            undefined,
            'This page calls login() and register() from separate forms, so it probably needs one <form> with autocomplete="current-password" and one with autocomplete="new-password".',
            'Give the login form autocomplete="current-password" and the sign-up form autocomplete="new-password".',
        ),
    ];
}

/** One role per plain form with a login or sign-up role; `change-password` when it has both. */
function plainFormRoles(fields: InputField[]): string[] {
    const tokensByForm = new Map<any, Set<string | undefined>>();
    for (const field of fields.filter((f) => f.form)) {
        const formTokens = tokensByForm.get(field.form) ?? new Set();
        formTokens.add(passwordToken(field));
        tokensByForm.set(field.form, formTokens);
    }
    return [...tokensByForm.values()].map(formRole).filter((role) => role !== undefined);
}

function formRole(formTokens: Set<string | undefined>): string | undefined {
    const hasLogin = formTokens.has(ROLE.login);
    const hasRegister = formTokens.has(ROLE.register);
    if (hasLogin && hasRegister) return 'change-password';
    if (hasLogin) return ROLE.login;
    if (hasRegister) return ROLE.register;
    return undefined;
}

function foundToken(field: InputField): string {
    return field.autocomplete === undefined ? 'no autocomplete' : `"${String(field.autocomplete)}"`;
}

function identifierAutocomplete(fields: InputField[]): RuleFinding[] {
    const forms = new Set(fields.filter((f) => f.isPassword && f.form).map((f) => f.form));
    const findings: RuleFinding[] = [];
    for (const form of forms) {
        const identifier = identifierInput(fields.filter((f) => f.form === form));
        const value = identifier?.autocomplete;
        if (!identifier || value === undefined || value === BOUND) continue;
        if (tokens(value).some((token) => token === 'username' || token === 'email')) continue;
        findings.push(
            finding(
                'identifier-autocomplete',
                'warning',
                identifier,
                `${identifier.label} is the sign-in identifier but has autocomplete="${value}", so password managers do not pair it with the password.`,
                'Set autocomplete="username" (or "email").',
            ),
        );
    }
    return findings;
}

function identifierInput(formFields: InputField[]): InputField | undefined {
    const typeOf = (field: InputField) =>
        typeof field.type === 'string' ? field.type.toLowerCase() : field.type;
    return (
        formFields.find((field) => typeOf(field) === 'email') ??
        formFields.find(
            (field) =>
                !field.isPassword && (typeOf(field) === undefined || typeOf(field) === 'text'),
        )
    );
}
