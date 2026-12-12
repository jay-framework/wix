// @vitest-environment node

/**
 * DL #63 — the Wix page inventory (/_wix/pages.json) from one projected listing.
 *
 * Static routes come from the manifest; dynamic routes from listed instances. Instances of
 * static, unknown, devOnly or noIndex routes are ignored, so each page is listed once.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildPagePath, pagePaths } from '../lib/artifact-store.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/page-inventory', import.meta.url));

async function readFixture(name: string) {
    return JSON.parse(await readFile(path.join(FIXTURES, name), 'utf8'));
}

describe('pagePaths', () => {
    it('lists static routes and dynamic instances, each once', async () => {
        const routes = await readFixture('routes.json');
        const instances = await readFixture('instances.json');

        expect(pagePaths(routes, instances)).toEqual(await readFixture('expected-paths.json'));
    });

    it('lists static routes when no instance is stored', async () => {
        const routes = await readFixture('routes.json');

        expect(pagePaths(routes, [])).toEqual(['/', '/docs']);
    });
});

describe('buildPagePath', () => {
    it.each([
        ['', {}, '/'],
        ['/docs', {}, '/docs'],
        ['/docs/plugin/[slug]', { slug: 'actions' }, '/docs/plugin/actions'],
        ['/blog/[[page]]', {}, '/blog'],
        ['/blog/[[page]]', { page: '2' }, '/blog/2'],
        ['/files/[...path]', { path: 'a/b' }, '/files/a/b'],
    ])('%s %j → %s', (pattern, params, expected) => {
        expect(buildPagePath(pattern, params)).toEqual(expected);
    });
});
