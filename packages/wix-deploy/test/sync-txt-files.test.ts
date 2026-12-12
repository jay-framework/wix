// @vitest-environment node

/**
 * DL #62 — sync-txt-files serves the project's files.
 *
 * Files are read from the build's frontend dir, where the build has merged public/ (authored)
 * with what it generates. Content is synced unchanged; a file the project doesn't provide is
 * skipped so Wix's default stays. The subdomain comes from site.baseUrl.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    readSiteBaseUrl,
    resolveTxtSubdomain,
    syncTxtFilesToWix,
} from '../lib/commands/sync-txt-files.js';
import { authFailureHint } from '../lib/http-errors.js';

const PAGE_DETAILS =
    'requestId: 1765262000.123456789, serverErrorCode: -15, ' +
    "data: { permission: 'SCOPE.PROMOTE.SEO.MANAGE-TXT-FILES' }";

const FIXTURES = fileURLToPath(new URL('./fixtures/sync-txt-files', import.meta.url));

interface RecordedRequest {
    url: string;
    method: string | undefined;
    body: object;
}

function recordingFetch(status: number = 200, errorBody: string = 'boom') {
    const requests: RecordedRequest[] = [];
    const fetchWithAuth = async (url: string, init: RequestInit) => {
        requests.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        return new Response(status === 200 ? '' : errorBody, { status });
    };
    return { requests, fetchWithAuth };
}

type RecordedFetch = ReturnType<typeof recordingFetch>['fetchWithAuth'];

function syncFixture(caseName: string, fetchWithAuth: RecordedFetch) {
    const dir = path.join(FIXTURES, caseName);
    return syncTxtFilesToWix({
        frontendDir: path.join(dir, 'frontend'),
        publicDir: path.join(dir, 'public'),
        subdomain: 'www',
        fetchWithAuth,
    });
}

describe('syncTxtFilesToWix', () => {
    it.each(['generated', 'authored'])(
        '%s: PUTs each provided file unchanged, skips the rest',
        async (caseName) => {
            const expected = JSON.parse(
                await readFile(path.join(FIXTURES, caseName, 'expected.json'), 'utf8'),
            );
            const { requests, fetchWithAuth } = recordingFetch();

            const result = await syncFixture(caseName, fetchWithAuth);

            expect(requests).toEqual(expected.requests);
            expect(result).toEqual(expected.result);
        },
    );

    it('reports HTTP failures per file', async () => {
        const { fetchWithAuth } = recordingFetch(500);

        const result = await syncFixture('generated', fetchWithAuth);

        expect(result).toEqual({
            success: false,
            subdomain: 'www',
            synced: [],
            skipped: ['ads.txt'],
            errors: ['robots.txt: HTTP 500 boom', 'llms.txt: HTTP 500 boom'],
            warnings: [],
        });
    });

    it('reports a refused credential once, pointing at config/.wix.yaml, without the HTML page', async () => {
        const page = await readFile(
            path.join(FIXTURES, '..', 'http-errors', 'forbidden-page.html'),
            'utf8',
        );
        const { fetchWithAuth } = recordingFetch(403, page);

        const result = await syncFixture('generated', fetchWithAuth);

        expect(result).toEqual({
            success: false,
            subdomain: 'www',
            synced: [],
            skipped: ['ads.txt'],
            errors: [
                `robots.txt: HTTP 403 (${PAGE_DETAILS})`,
                `llms.txt: HTTP 403 (${PAGE_DETAILS})`,
                authFailureHint(403, 'site-config'),
            ],
            warnings: [],
        });
    });

    it('syncs nothing when there is no build output', async () => {
        const { requests, fetchWithAuth } = recordingFetch();
        const frontendDir = path.join(FIXTURES, 'no-build', 'frontend');

        const result = await syncTxtFilesToWix({
            frontendDir,
            publicDir: path.join(FIXTURES, 'no-build', 'public'),
            subdomain: 'www',
            fetchWithAuth,
        });

        expect(requests).toEqual([]);
        expect(result).toEqual({
            success: false,
            subdomain: 'www',
            synced: [],
            skipped: [],
            errors: [`Build output not found at ${frontendDir}. Run build:production first.`],
            warnings: [],
        });
    });
});

describe('resolveTxtSubdomain', () => {
    it.each([
        ['www host', undefined, 'https://www.example.com', { subdomain: 'www' }],
        ['other subdomain', undefined, 'https://shop.example.com/', { subdomain: 'shop' }],
        ['explicit input wins', 'blog', 'https://www.example.com', { subdomain: 'blog' }],
        [
            'apex host',
            undefined,
            'https://example.com',
            {
                subdomain: 'www',
                warning:
                    'site.baseUrl host example.com has no subdomain; syncing txt files to subdomain "www"',
            },
        ],
        [
            'no baseUrl',
            undefined,
            undefined,
            {
                subdomain: 'www',
                warning: 'site.baseUrl is not set; syncing txt files to subdomain "www"',
            },
        ],
        [
            'invalid baseUrl',
            undefined,
            'not a url',
            {
                subdomain: 'www',
                warning:
                    'site.baseUrl not a url is not a valid URL; syncing txt files to subdomain "www"',
            },
        ],
    ])('%s', (_name, input, baseUrl, expected) => {
        expect(resolveTxtSubdomain(input, baseUrl)).toEqual(expected);
    });
});

describe('readSiteBaseUrl', () => {
    const withConfig = path.join(FIXTURES, 'site-config');
    const withoutConfig = path.join(FIXTURES, 'generated');

    it.each([
        ['reads site.baseUrl from .jay', withConfig, {}, 'https://www.example.com'],
        [
            'JAY_SITE_BASE_URL wins over .jay',
            withConfig,
            { JAY_SITE_BASE_URL: 'https://www.override.com' },
            'https://www.override.com',
        ],
        [
            'a blank override is ignored',
            withConfig,
            { JAY_SITE_BASE_URL: '  ' },
            'https://www.example.com',
        ],
        ['no .jay', withoutConfig, {}, undefined],
    ])('%s', (_name, projectRoot, env, expected) => {
        expect(readSiteBaseUrl(projectRoot, env)).toEqual(expected);
    });
});
