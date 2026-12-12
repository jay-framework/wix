// @vitest-environment node

/** DL #68 — Wix 401/403 point at the credentials; HTML error pages stay out of the log. */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    authFailureHint,
    describeHttpFailure,
    extractErrorDetails,
    isAuthFailure,
    summarizeBody,
} from '../lib/http-errors.js';
import { createWixManageClient } from '../lib/wix-manage-api.js';

const fixture = (name: string) =>
    fileURLToPath(new URL(`./fixtures/http-errors/${name}`, import.meta.url));
const FORBIDDEN_PAGE = fixture('forbidden-page.html');

describe('isAuthFailure', () => {
    it.each([
        [401, true],
        [403, true],
        [404, false],
        [500, false],
    ])('%i → %s', (status, expected) => {
        expect(isAuthFailure(status)).toBe(expected);
    });
});

const FORBIDDEN_JSON = fixture('forbidden.json');
const PLAIN_FORBIDDEN_PAGE = fixture('plain-forbidden-page.html');
const PAGE_DETAILS =
    'requestId: 1765262000.123456789, serverErrorCode: -15, ' +
    "data: { permission: 'SCOPE.PROMOTE.SEO.MANAGE-TXT-FILES' }";

describe('summarizeBody', () => {
    it('drops an HTML error page', async () => {
        expect(summarizeBody(await readFile(FORBIDDEN_PAGE, 'utf8'))).toEqual('');
    });

    it.each([
        ['empty', '  ', ''],
        ['JSON error, whitespace folded', '{"message":\n  "denied"}', '{"message": "denied"}'],
        ['long text is cut', 'x'.repeat(400), `${'x'.repeat(300)}…`],
    ])('%s', (_name, body, expected) => {
        expect(summarizeBody(body)).toEqual(expected);
    });
});

describe('extractErrorDetails', () => {
    it.each([
        [
            'HTML page with embedded details',
            FORBIDDEN_PAGE,
            undefined,
            {
                requestId: '1765262000.123456789',
                serverErrorCode: '-15',
                data: "{ permission: 'SCOPE.PROMOTE.SEO.MANAGE-TXT-FILES' }",
            },
        ],
        [
            'JSON error, request id from the header',
            FORBIDDEN_JSON,
            new Headers({ 'x-wix-request-id': 'req-1' }),
            {
                requestId: 'req-1',
                serverErrorCode: '403',
                data: '{"permission":"SCOPE.PROMOTE.SEO.MANAGE-TXT-FILES"}',
            },
        ],
        ['HTML page without details', PLAIN_FORBIDDEN_PAGE, undefined, {}],
    ])('%s', async (_name, bodyFile, headers, expected) => {
        const body = await readFile(bodyFile, 'utf8');
        expect(extractErrorDetails(body, headers)).toEqual(expected);
    });

    it('header request id wins over the body', async () => {
        const body = await readFile(FORBIDDEN_PAGE, 'utf8');
        const headers = new Headers({ 'x-wix-request-id': 'from-header' });
        expect(extractErrorDetails(body, headers).requestId).toEqual('from-header');
    });

    it('HTML page with inline JSON', () => {
        const page =
            '<html><script>var e = {"requestId":"r-9","serverErrorCode":"-7","data":{"a":[1,"}"]}};</script></html>';
        expect(extractErrorDetails(page)).toEqual({
            requestId: 'r-9',
            serverErrorCode: '-7',
            data: '{"a":[1,"}"]}',
        });
    });

    it('plain text has no details', () => {
        expect(extractErrorDetails('boom')).toEqual({});
    });
});

describe('describeHttpFailure', () => {
    it.each([
        ['plain text', 500, undefined, 'boom', 'HTTP 500 boom'],
        ['HTML without details', 403, undefined, PLAIN_FORBIDDEN_PAGE, 'HTTP 403'],
        ['HTML with details', 403, undefined, FORBIDDEN_PAGE, `HTTP 403 (${PAGE_DETAILS})`],
        [
            'header only',
            502,
            new Headers({ 'x-wix-request-id': 'req-2' }),
            'bad gateway',
            'HTTP 502 (requestId: req-2) bad gateway',
        ],
    ])('%s', async (_name, status, headers, bodyOrFile, expected) => {
        const body = bodyOrFile.startsWith('/') ? await readFile(bodyOrFile, 'utf8') : bodyOrFile;
        expect(describeHttpFailure({ status, headers }, body)).toEqual(expected);
    });
});

describe('authFailureHint', () => {
    it.each([
        [
            403,
            'site-config' as const,
            'Wix refused the server credentials in config/.wix.yaml (HTTP 403: missing a permission this call needs). ' +
                'For apiKeyStrategy, create an API key with the needed permissions for this site and put it in ' +
                'config/.wix.yaml; for userTokenStrategy, run `wix login` again and refresh the token.',
        ],
        [
            401,
            'wix-login' as const,
            'Wix refused the `wix login` token (HTTP 401: invalid or expired). ' +
                'Run `wix login` again, with an account that has access to this app and site.',
        ],
    ])('%i %s', (status, credentials, expected) => {
        expect(authFailureHint(status, credentials)).toEqual(expected);
    });
});

describe('createWixManageClient', () => {
    function clientAnswering(status: number, body: string) {
        const realFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(body, { status });
        return {
            client: createWixManageClient('token'),
            restore: () => (globalThis.fetch = realFetch),
        };
    }

    it.each([
        [
            403,
            FORBIDDEN_PAGE,
            `Wix API /apps: HTTP 403 (${PAGE_DETAILS}). ${authFailureHint(403, 'wix-login')}`,
        ],
        [500, undefined, 'Wix API /apps: HTTP 500 boom'],
    ])('HTTP %i', async (status, bodyFile, expected) => {
        const body = bodyFile ? await readFile(bodyFile, 'utf8') : 'boom';
        const { client, restore } = clientAnswering(status, body);
        try {
            await expect(client.fetch('/apps')).rejects.toThrow(expected);
        } finally {
            restore();
        }
    });
});
