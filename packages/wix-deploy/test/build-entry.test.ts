// @vitest-environment node

/**
 * Regression test for DL#37 — BaaS Entry Project Action Registration.
 *
 * Bug: build-entry's generateEntrySource bundled and registered PLUGIN action
 * modules only. Project action modules (manifest actions with isPlugin:false +
 * a serverModule, authored as src/actions/*.actions.ts) were never imported or
 * registered, so on Wix BaaS every POST /_jay/actions/<name> for a project
 * action returned 404 ACTION_NOT_FOUND — while self-hosted serve worked.
 * Found in: design-log/37 - baas-entry-project-action-registration.md
 * Expected: the generated entry imports each project action module by absolute
 *   path AND adds it to the registerActionsFromModules([...]) array.
 * Actual (before fix): neither the import nor the registration entry is emitted.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    collectBundledModules,
    collectLocalActionModules,
    findUnbundledProjectActions,
    generateEntrySource,
    generateServeSource,
} from '../lib/commands/build-entry.js';

const BUNDLED_MODULES_FIXTURES = fileURLToPath(
    new URL('./fixtures/bundled-modules', import.meta.url),
);

async function readBundledModulesFixture(name: string) {
    return JSON.parse(await readFile(path.join(BUNDLED_MODULES_FIXTURES, name), 'utf8'));
}

const PLUGINS = [
    { name: 'wix-server-client', packageName: '@jay-framework/wix-server-client' },
    { name: 'wix-data', packageName: '@jay-framework/wix-data' },
];
const PLUGIN_ACTION_PACKAGES = ['@jay-framework/wix-data'];
const PROJECT_ACTION = {
    relativePath: 'server/actions/submit-contact-form.js',
    absolutePath: '/build/v1.0.0/backend/server/actions/submit-contact-form.js',
};

function generate(
    localActionModules: Array<{ relativePath: string; absolutePath: string }>,
): string {
    return generateEntrySource(
        PLUGINS,
        PLUGIN_ACTION_PACKAGES,
        [],
        'jay-backend-files',
        '/',
        '1.0.0',
        localActionModules,
    );
}

describe('generateEntrySource — project action registration (DL#37)', () => {
    it('imports each project action module by absolute path', () => {
        const source = generate([PROJECT_ACTION]);
        expect(source).toContain(
            `import * as localActions_0 from '${PROJECT_ACTION.absolutePath}';`,
        );
    });

    it('registers each project action module in the registerActionsFromModules array', () => {
        const source = generate([PROJECT_ACTION]);
        expect(source).toContain(
            `{ module: localActions_0, name: '${PROJECT_ACTION.relativePath}' },`,
        );
    });

    it('still registers plugin actions alongside project actions', () => {
        const source = generate([PROJECT_ACTION]);
        // wix-data is plugin index 1 in PLUGINS
        expect(source).toContain(`{ module: pluginModule_1, name: '@jay-framework/wix-data' },`);
    });

    it('emits no project action import or registration when there are none', () => {
        const source = generate([]);
        expect(source).not.toContain('localActions_');
    });
});

describe('collectLocalActionModules — manifest derivation (DL#37)', () => {
    const BUILD_DIR = '/build/v1.0.0/backend';

    it('keeps only non-plugin actions that have a serverModule, resolved to an absolute path', () => {
        const actions = [
            {
                serverModule: '',
                packageName: '@jay-framework/wix-data',
                isPlugin: true,
                actionNames: ['queryItems'],
            },
            {
                serverModule: 'server/actions/submit-contact-form.js',
                isPlugin: false,
                actionNames: ['my-app.submitContactForm'],
            },
        ];
        expect(collectLocalActionModules(actions, BUILD_DIR)).toEqual([
            {
                relativePath: 'server/actions/submit-contact-form.js',
                absolutePath: `${BUILD_DIR}/server/actions/submit-contact-form.js`,
            },
        ]);
    });

    it('excludes non-plugin actions without a serverModule', () => {
        const actions = [{ serverModule: '', isPlugin: false, actionNames: [] }];
        expect(collectLocalActionModules(actions, BUILD_DIR)).toEqual([]);
    });

    it('dedups a module referenced by more than one manifest entry', () => {
        const actions = [
            {
                serverModule: 'server/actions/visits.js',
                isPlugin: false,
                actionNames: ['my-app.requestVisit'],
            },
            {
                serverModule: 'server/actions/visits.js',
                isPlugin: false,
                actionNames: ['my-app.cancelVisit'],
            },
        ];
        expect(collectLocalActionModules(actions, BUILD_DIR)).toEqual([
            {
                relativePath: 'server/actions/visits.js',
                absolutePath: `${BUILD_DIR}/server/actions/visits.js`,
            },
        ]);
    });
});

describe('findUnbundledProjectActions', () => {
    it('names project actions listed without a serverModule', () => {
        const actions = [
            { serverModule: '', isPlugin: false, actionNames: ['my-app.orphan'] },
            {
                serverModule: 'server/actions/visits.js',
                isPlugin: false,
                actionNames: ['my-app.requestVisit'],
            },
            {
                serverModule: '',
                packageName: '@jay-framework/wix-data',
                isPlugin: true,
                actionNames: ['wixData.query'],
            },
        ];
        expect(findUnbundledProjectActions(actions)).toEqual(['my-app.orphan']);
    });
});

describe('generateEntrySource — page inventory (DL #63)', () => {
    it('serves /_wix/pages.json from listPagePaths', () => {
        const source = generate([]);
        expect(source).toContain(
            `import { WixDataArtifactStore, listPagePaths } from '@jay-framework/wix-deploy/artifact-store';`,
        );
        expect(source).toContain(
            `if (url.pathname === '/_wix/pages.json') return await pagesJson(manifest);`,
        );
    });

    it('generates syntactically valid JavaScript', async () => {
        const { transform } = await import('esbuild');
        await expect(
            transform(generate([]), { format: 'esm', loader: 'js' }),
        ).resolves.toBeDefined();
    });
});

/**
 * DL #69 — the entry served HTML only and a plain-text 404: it resolved with resolveRequest (no
 * `.md` or `Accept` negotiation), never passed `format`, answered a miss with 'Not Found', and
 * left the markdown and error-page modules out of the bundle (Module not found in registry).
 */
describe('generateEntrySource — markdown twins and the 404 page (DL #69)', () => {
    it('resolves with resolvePageRequest, negotiating on the Accept header', () => {
        const source = generate([]);
        expect(source).toContain(
            `const { resolved, pathname, format } = await resolvePageRequest(manifest, url.pathname, request.headers.get('accept'), artifacts, renderer);`,
        );
        expect(source).not.toContain('resolveRequest(');
    });

    it('renders the page at the .md-stripped path in the negotiated format', () => {
        const source = generate([]);
        expect(source).toContain(
            `const pageUrl = pathname === url.pathname ? url : new URL(pathname + url.search, url);`,
        );
        expect(source).toContain(
            `return fetchPageRequest(resolved.match, manifest, pageUrl, artifacts, STATIC_BASE_URL, cookies, renderer, { format, discovery: DISCOVERY });`,
        );
    });

    it('answers a miss with the custom 404 page in the negotiated format', () => {
        const source = generate([]);
        expect(source).toContain(
            `return renderErrorPage(manifest, artifacts, STATIC_BASE_URL, { status: 404, url: url.pathname }, { format, discovery: DISCOVERY });`,
        );
        expect(source).not.toContain(`new Response('Not Found'`);
    });
});

describe('collectBundledModules (DL #69)', () => {
    it('collects route, markdown and error-page modules, once each', async () => {
        const manifest = await readBundledModulesFixture('manifest.json');
        const expected = await readBundledModulesFixture('expected-modules.json');
        expect(collectBundledModules(manifest)).toEqual(expected);
    });

    it('collects nothing for a manifest without routes or error pages', () => {
        expect(collectBundledModules({ routes: [] })).toEqual([]);
    });
});

/**
 * DL #70: the local test server (dist/serve.mjs) serves frontend files with the content types the
 * Wix CDN gets from deploy-baas. The entry re-exports Jay's staticContentType for it.
 */
describe('static content types in the local test server', () => {
    it('the entry re-exports staticContentType from production-server', () => {
        const source = generate([]);
        expect(source).toContain('export { staticContentType };');
    });

    it("serve.mjs uses the entry's staticContentType and opens CORS on /.well-known/*", () => {
        const source = generateServeSource('/build/frontend', '/build');
        expect(source).toContain(
            'const headers = { "Content-Type": entry.staticContentType(pathname) };',
        );
        expect(source).toContain(
            'if (pathname.startsWith("/.well-known/")) headers["Access-Control-Allow-Origin"] = "*";',
        );
    });
});
