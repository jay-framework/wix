/**
 * jay-stack run wix-deploy/build-entry
 *
 * Reads route-manifest.json from the build backend dir, generates an entry
 * source with pre-imported plugins/actions + WixDataArtifactStore, and
 * bundles it with esbuild into a single entry.mjs (~3-5 MB).
 */

import { join as joinPath } from 'node:path';
import { makeCliCommand, CONSOLE_CONTEXT } from '@jay-framework/fullstack-component';
import type { ConsoleContext } from '@jay-framework/fullstack-component';
import { DEFAULT_COLLECTION_ID, DEFAULT_CACHE_DIR, getDeployVersion } from '../constants.js';
import type { BuildMetadata } from '../constants.js';

interface BuildEntryInput {
    collectionId?: string;
    staticBaseUrl?: string;
    excludePlugins?: string;
}

interface RouteManifest {
    plugins: Array<{ name: string; packageName: string }>;
    actions: Array<{
        serverModule: string;
        packageName?: string;
        isPlugin: boolean;
        actionNames: string[];
    }>;
    routes: Array<{
        serverElementPath?: string;
        serverModule?: string;
        markdownElementPath?: string;
    }>;
    errorPages?: Record<string, { serverElementPath: string; markdownElementPath?: string }>;
}

type ManifestActionEntry = RouteManifest['actions'][number];

/**
 * Modules the manifest's pages load at request time (relative to the build backend dir): each
 * route's server element, page module and markdown element, and each error page's server and
 * markdown elements (DL #69). The BaaS artifact store loads modules only from the bundle, so a
 * module missing here fails its request with "Module not found in registry".
 */
export function collectBundledModules(
    manifest: Pick<RouteManifest, 'routes' | 'errorPages'>,
): string[] {
    const modules = new Set<string>();
    for (const route of manifest.routes) {
        if (route.serverElementPath) modules.add(route.serverElementPath);
        if (route.serverModule) modules.add(route.serverModule);
        if (route.markdownElementPath) modules.add(route.markdownElementPath);
    }
    for (const errorPage of Object.values(manifest.errorPages ?? {})) {
        modules.add(errorPage.serverElementPath);
        if (errorPage.markdownElementPath) modules.add(errorPage.markdownElementPath);
    }
    return [...modules];
}

interface LocalActionModule {
    relativePath: string;
    absolutePath: string;
}

/**
 * Project action modules to bundle and register on BaaS: the non-plugin manifest
 * actions that have a compiled serverModule (authored as src/actions/*.actions.ts).
 * Each is resolved to an absolute path under the build backend dir — the same way
 * server elements are — and deduped by relativePath, since one module can back
 * several action names. Plugin actions are handled separately via actionPackages.
 */
export function collectLocalActionModules(
    actions: ManifestActionEntry[],
    buildDir: string,
): LocalActionModule[] {
    const seen = new Set<string>();
    const modules: LocalActionModule[] = [];
    for (const action of actions) {
        if (action.isPlugin || !action.serverModule || seen.has(action.serverModule)) {
            continue;
        }
        seen.add(action.serverModule);
        modules.push({
            relativePath: action.serverModule,
            absolutePath: joinPath(buildDir, action.serverModule),
        });
    }
    return modules;
}

/**
 * Names of project actions the manifest lists without a serverModule. They cannot
 * be bundled, so on BaaS they would 404 — build-entry fails instead.
 */
export function findUnbundledProjectActions(actions: ManifestActionEntry[]): string[] {
    return actions
        .filter((action) => !action.isPlugin && !action.serverModule)
        .flatMap((action) => action.actionNames);
}

const DEFAULT_EXCLUDE_PLUGINS = [
    'aiditor',
    'wix-deploy',
    // Build-time validators — use compiler APIs stubbed out of the BaaS bundle
    'wix-media',
    'seo-validator',
    'a11y-validator',
];

function scanPagePartsFiles(
    dir: string,
    fs: typeof import('node:fs'),
    path: typeof import('node:path'),
): string[] {
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...scanPagePartsFiles(fullPath, fs, path));
        } else if (entry.name === 'page-parts.json') {
            results.push(fullPath);
        }
    }
    return results;
}

/** Copy all config/*.yaml into dist/config/, with non-dot aliases for BaaS (dotfiles may be skipped on upload). */
function copyPluginConfigsToDist(
    projectRoot: string,
    distConfigDir: string,
    fs: typeof import('node:fs'),
    path: typeof import('node:path'),
    log: (message: string) => void,
): string[] {
    const configSrcDir = path.join(projectRoot, 'config');
    if (!fs.existsSync(configSrcDir)) {
        return [];
    }

    fs.mkdirSync(distConfigDir, { recursive: true });
    const copied: string[] = [];

    for (const entry of fs.readdirSync(configSrcDir)) {
        if (!entry.endsWith('.yaml') && !entry.endsWith('.yml')) {
            continue;
        }
        const srcPath = path.join(configSrcDir, entry);
        if (!fs.statSync(srcPath).isFile()) {
            continue;
        }

        fs.copyFileSync(srcPath, path.join(distConfigDir, entry));
        copied.push(entry);

        if (entry.startsWith('.')) {
            const plainName = entry.slice(1);
            fs.copyFileSync(srcPath, path.join(distConfigDir, plainName));
            copied.push(plainName);
        } else if (!fs.existsSync(path.join(configSrcDir, `.${entry}`))) {
            fs.copyFileSync(srcPath, path.join(distConfigDir, `.${entry}`));
            copied.push(`.${entry}`);
        }
    }

    if (copied.length > 0) {
        log(`Copied plugin config files to dist/config/: ${[...new Set(copied)].join(', ')}`);
    } else {
        log('No config/*.yaml files found to copy');
    }

    return copied;
}

function sortPluginsByDeps(plugins: Array<{ name: string; packageName: string }>) {
    const priorityPackages = ['@jay-framework/wix-server-client'];
    const sorted: typeof plugins = [];
    for (const pkg of priorityPackages) {
        const p = plugins.find((p) => p.packageName === pkg);
        if (p) sorted.push(p);
    }
    for (const p of plugins) {
        if (!sorted.includes(p)) sorted.push(p);
    }
    return sorted;
}

function generateStubContents(modulePath: string): string {
    const throwStub = '() => { throw new Error("build-time only"); }';
    const stubs: Record<string, string> = {
        '@jay-framework/compiler-jay-html': [
            'export default {};',
            `export const parseJayFile = ${throwStub};`,
            `export const JAY_IMPORT_RESOLVER = {};`,
            `export const generateServerElementFile = ${throwStub};`,
            `export const injectHeadfullFSTemplates = ${throwStub};`,
            `export const discoverHeadlessInstances = ${throwStub};`,
            `export const assignCoordinatesToJayHtml = ${throwStub};`,
            `export const parseAction = ${throwStub};`,
            `export const parseContract = ${throwStub};`,
        ].join('\n'),
        '@jay-framework/compiler-shared': [
            'export default {};',
            `export const checkValidationErrors = (x) => x;`,
            `export const formatCode = (code) => code;`,
        ].join('\n'),
        '@jay-framework/compiler-jay-stack': [
            'export default {};',
            `export const jayStackCompiler = ${throwStub};`,
        ].join('\n'),
        '@jay-framework/compiler-analyze-exported-types': [
            'export default {};',
            `export const extractActionsFromSource = ${throwStub};`,
        ].join('\n'),
        '@jay-framework/compiler': [
            'export default {};',
            `export const jayRuntime = ${throwStub};`,
        ].join('\n'),
    };
    return stubs[modulePath] || 'export default {};';
}

export function generateEntrySource(
    plugins: Array<{ name: string; packageName: string }>,
    actionPackages: string[],
    serverElements: Array<{ relativePath: string; absolutePath: string }>,
    collectionId: string,
    staticBaseUrl: string,
    version: string,
    localActionModules: LocalActionModule[] = [],
): string {
    const moduleImports = plugins.map(
        (p, i) => `import * as pluginModule_${i} from '${p.packageName}';`,
    );
    const seImports = serverElements.map(
        (se, i) => `import * as serverElement_${i} from '${se.absolutePath}';`,
    );
    const localActionImports = localActionModules.map(
        (m, i) => `import * as localActions_${i} from '${m.absolutePath}';`,
    );
    const pluginsArray = plugins.map(
        (p, i) => `    { name: '${p.name}', init: pluginModule_${i}.init },`,
    );
    const registryEntries = [
        ...plugins.map((p, i) => `    '${p.packageName}': pluginModule_${i},`),
        ...serverElements.map((se, i) => `    '${se.relativePath}': serverElement_${i},`),
    ];
    const actionsArray = [
        ...actionPackages.map((pkg) => {
            const idx = plugins.findIndex((p) => p.packageName === pkg);
            return `    { module: pluginModule_${idx}, name: '${pkg}' },`;
        }),
        ...localActionModules.map(
            (m, i) => `    { module: localActions_${i}, name: '${m.relativePath}' },`,
        ),
    ];

    return `// Auto-generated BaaS entry — do not edit
// Generated by @jay-framework/wix-deploy build-entry

// Plugin imports (full modules for init + page-parts resolution)
${moduleImports.join('\n')}

// Server element imports (bundled with ssr-runtime)
${seImports.join('\n')}

// Project action imports (src/actions/*.actions.ts — bundled; registered below)
${localActionImports.join('\n')}

// Framework imports
import {
    resolvePageRequest,
    renderErrorPage,
    InstanceRenderer,
    fetchPageRequest,
    fetchActionRequest,
    isActionRequest,
    initializeServicesFromModules,
    registerActionsFromModules,
    FilesystemArtifactStore,
} from '@jay-framework/production-server/serve';
import { parseCookies, getService } from '@jay-framework/stack-server-runtime';
import { WIX_CLIENT_SERVICE } from '@jay-framework/wix-server-client';
import { WixDataArtifactStore, listPagePaths } from '@jay-framework/wix-deploy/artifact-store';

// Module registry — npm packages + server elements (all bundled by esbuild)
const MODULE_REGISTRY = {
${registryEntries.join('\n')}
};

// Configuration
const COLLECTION_ID = process.env.JAY_COLLECTION_ID || '${collectionId}';
const STATIC_BASE_URL = process.env.STATIC_BASE_URL || '${staticBaseUrl}';
const VERSION = process.env.JAY_BUILD_VERSION || '${version}';
const LOCAL_BACKEND_DIR = process.env.JAY_BACKEND_DIR || '';
// Discovery files for the page Link header and the markdown 404 (DL #69). Wix always serves both:
// /sitemap.xml from /_wix/pages.json, /llms.txt from the TXT File Server (synced or Wix's default).
const DISCOVERY = { sitemap: true, llms: true };

let artifacts;
let renderer;
let initialized = false;
let initError = null;

async function initialize() {
    if (initialized) return;

    // Set CWD to entry.mjs dir so config/.wix.yaml is found by wix-server-client
    const entryDir = new URL('.', import.meta.url).pathname;
    if (entryDir && process.cwd() !== entryDir) {
        try { process.chdir(entryDir); } catch {}
    }
    console.log('[BaaS] CWD:', process.cwd());

    // BaaS may skip dotfiles during upload — restore dot-prefixed config from plain aliases
    const fs = await import('node:fs');
    const configDir = process.cwd() + '/config';
    if (fs.existsSync(configDir)) {
        for (const name of fs.readdirSync(configDir)) {
            if (name.startsWith('.') || (!name.endsWith('.yaml') && !name.endsWith('.yml'))) {
                continue;
            }
            const plainPath = configDir + '/' + name;
            const dotPath = configDir + '/.' + name;
            if (!fs.existsSync(dotPath)) {
                fs.copyFileSync(plainPath, dotPath);
                console.log('[BaaS] Copied config/' + name + ' to config/.' + name);
            }
        }
    }

    // Initialize plugins first — wix-server-client reads config/.wix.yaml and creates WixClient
    console.log('[BaaS] Initializing plugins...');
    await initializeServicesFromModules([
${pluginsArray.join('\n')}
    ], 'BaaS');

    // Register actions
    console.log('[BaaS] Registering actions...');
    await registerActionsFromModules([
${actionsArray.join('\n')}
    ]);

    // Create artifact store — uses the WixClient that wix-server-client just initialized
    if (LOCAL_BACKEND_DIR) {
        console.log('[BaaS] Using filesystem artifact store:', LOCAL_BACKEND_DIR);
        artifacts = new FilesystemArtifactStore(LOCAL_BACKEND_DIR);
    } else {
        console.log('[BaaS] Creating WixDataArtifactStore...');
        const wixClientService = getService(WIX_CLIENT_SERVICE);
        console.log('[BaaS] WixClientService:', wixClientService ? 'found' : 'MISSING');
        artifacts = new WixDataArtifactStore({
            wixClient: wixClientService,
            collectionId: COLLECTION_ID,
            version: VERSION,
            distDir: entryDir,
            cacheDir: '${DEFAULT_CACHE_DIR}',
            moduleRegistry: MODULE_REGISTRY,
        });
        console.log('[BaaS] Artifact store ready (eager files from dist/, lazy from collection)');
    }

    // Stale refresh + render-on-miss (Jay Design Logs #226/#227). Shares the slow-render slots
    // (JAY_SLOW_RENDER_CONCURRENCY) and writes refreshed / new instances to the collection.
    renderer = new InstanceRenderer(artifacts);

    initialized = true;
    console.log('[BaaS] Initialization complete');
}

function errorPage(title, err, path) {
    const html = '<!doctype html><html><head><meta charset="UTF-8"><title>' + title + '</title>'
        + '<style>body{font-family:monospace;max-width:800px;margin:40px auto;padding:0 20px}'
        + 'h1{color:#c00}pre{background:#f5f5f5;padding:16px;overflow-x:auto;border-radius:4px}'
        + '.path{color:#666}</style></head><body>'
        + '<h1>' + title + '</h1>'
        + '<p class="path">' + path + '</p>'
        + '<p><strong>' + (err.message || '') + '</strong></p>'
        + '<pre>' + (err.stack || '') + '</pre>'
        + '</body></html>';
    return new Response(html, { status: 500, headers: { 'Content-Type': 'text/html' } });
}

// Serve the Wix page inventory (/_wix/pages.json) — Wix reads this to build /sitemap.xml.
// Static routes come from the manifest, dynamic instances from one projected, TTL-cached listing
// (DL #63), so new items appear within the list TTL. All pages are static (Jay resolves params itself).
async function pagesJson(manifest) {
    const paths = await listPagePaths(manifest, artifacts);
    const entries = paths.map((path) => ({ path, srcFilePath: path, static: true }));
    return new Response(JSON.stringify(entries), { headers: { 'Content-Type': 'application/json' } });
}

async function handler(request) {
    const url = new URL(request.url);

    // Diagnostic endpoint — runs before init
    if (url.pathname === '/_jay/debug') {
        const fs = await import('node:fs');
        const entryDir = new URL('.', import.meta.url).pathname;
        const info = {
            cwd: process.cwd(),
            entryUrl: import.meta.url,
            entryDir,
            initialized,
            hasArtifacts: !!artifacts,
            initError: initError?.message || null,
        };
        try { info.cwdFiles = fs.readdirSync(process.cwd()); } catch (e) { info.cwdFiles = e.message; }
        try { info.configDirFiles = fs.readdirSync(process.cwd() + '/config'); } catch (e) { info.configDirFiles = e.message; }
        try { info.entryDirFiles = fs.readdirSync(entryDir); } catch (e) { info.entryDirFiles = e.message; }
        try { info.entryConfigFiles = fs.readdirSync(entryDir + '/config'); } catch (e) { info.entryConfigFiles = e.message; }
        try { info.userCodeFiles = fs.readdirSync('/user-code'); } catch (e) { info.userCodeFiles = e.message; }
        try { info.userCodeConfigFiles = fs.readdirSync('/user-code/config'); } catch (e) { info.userCodeConfigFiles = e.message; }
        return new Response(JSON.stringify(info, null, 2), { headers: { 'Content-Type': 'application/json' } });
    }

    try {
        await initialize();
    } catch (e) {
        if (!initError) {
            initError = e;
            console.error('[BaaS] INIT FAILED:', e.message, e.stack);
        }
        return errorPage('Initialization Failed', e, url.pathname);
    }

    try {
        if (isActionRequest(url.pathname)) return fetchActionRequest(request);

        const manifest = await artifacts.readManifest();

        // Wix reads this page inventory to build /sitemap.xml
        if (url.pathname === '/_wix/pages.json') return await pagesJson(manifest);

        // Markdown twins (Jay DL #257): /x.md, or Accept: text/markdown, gets the markdown of /x
        const { resolved, pathname, format } = await resolvePageRequest(manifest, url.pathname, request.headers.get('accept'), artifacts, renderer);
        if (resolved.kind === 'redirect') {
            return new Response(null, { status: resolved.status, headers: { Location: resolved.location } });
        }
        if (resolved.kind === 'unavailable') {
            return new Response('Service Unavailable', {
                status: 503,
                headers: { 'Retry-After': String(resolved.retryAfterSeconds), 'Cache-Control': 'no-store' },
            });
        }
        // The project's 404 page (plain-text fallback inside)
        if (resolved.kind === 'notFound') {
            return renderErrorPage(manifest, artifacts, STATIC_BASE_URL, { status: 404, url: url.pathname }, { format, discovery: DISCOVERY });
        }

        const cookies = parseCookies(request.headers.get('cookie') || '');
        const pageUrl = pathname === url.pathname ? url : new URL(pathname + url.search, url);
        return fetchPageRequest(resolved.match, manifest, pageUrl, artifacts, STATIC_BASE_URL, cookies, renderer, { format, discovery: DISCOVERY });
    } catch (e) {
        console.error('[BaaS] REQUEST FAILED:', url.pathname, e.message, e.stack);
        return errorPage('Request Failed', e, url.pathname);
    }
}

export default { fetch: handler };
export { handler as fetch };
`;
}

function generateServeSource(frontendDir: string, backendDir: string): string {
    const lines = [
        '#!/usr/bin/env node',
        '// Local test server for the BaaS entry — run with: node dist/serve.mjs',
        'import http from "node:http";',
        'import fs from "node:fs";',
        'import path from "node:path";',
        'import { Readable } from "node:stream";',
        '',
        'process.env.STATIC_BASE_URL = process.env.STATIC_BASE_URL || "/";',
        `process.env.JAY_BACKEND_DIR = process.env.JAY_BACKEND_DIR || "";`,
        'const entry = await import("./dist/entry.mjs");',
        'const handler = entry.default?.fetch || entry.fetch;',
        'const PORT = parseInt(process.env.PORT || "4000", 10);',
        `const FRONTEND_DIR = "${frontendDir}";`,
        '',
        'const MIME = {',
        '    ".js": "application/javascript", ".mjs": "application/javascript",',
        '    ".css": "text/css", ".html": "text/html", ".json": "application/json",',
        '    ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",',
        '    ".woff2": "font/woff2", ".woff": "font/woff",',
        '    ".xml": "application/xml", ".txt": "text/plain",',
        '};',
        '',
        'function serveStatic(pathname, res) {',
        '    let fp = path.join(FRONTEND_DIR, pathname);',
        '    if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) {',
        '        fp = path.join(FRONTEND_DIR, "public", pathname);',
        '        if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) return false;',
        '    }',
        '    res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });',
        '    fs.createReadStream(fp).pipe(res);',
        '    return true;',
        '}',
        '',
        'http.createServer(async (req, res) => {',
        '    const url = new URL(req.url, "http://" + req.headers.host);',
        '    if (serveStatic(url.pathname, res)) return;',
        '    const headers = new Headers();',
        '    for (const [k, v] of Object.entries(req.headers)) {',
        '        if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);',
        '    }',
        '    const init = { method: req.method, headers };',
        '    if (req.method !== "GET" && req.method !== "HEAD") {',
        '        init.body = Readable.toWeb(req); init.duplex = "half";',
        '    }',
        '    try {',
        '        const response = await handler(new Request(url, init));',
        '        const rh = {}; response.headers.forEach((v, k) => { rh[k] = v; });',
        '        res.writeHead(response.status, rh);',
        '        if (response.body) {',
        '            const reader = response.body.getReader();',
        '            while (true) { const { done, value } = await reader.read(); if (done) break; res.write(value); }',
        '        }',
        '        res.end();',
        '    } catch (err) { console.error("Handler error:", err); res.writeHead(500); res.end("Internal Server Error"); }',
        '}).listen(PORT, () => {',
        '    console.log("Local test server at http://localhost:" + PORT);',
        '    console.log("Frontend: " + FRONTEND_DIR);',
        '});',
    ];
    return lines.join('\n') + '\n';
}

export const buildEntry = makeCliCommand('build-entry')
    .withServices(CONSOLE_CONTEXT)
    .withHandler(async (input: BuildEntryInput, ctx: ConsoleContext) => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { createRequire } = await import('node:module');

        const buildDir = ctx.build.backend;
        const outFile = path.resolve(ctx.projectRoot, 'dist/entry.mjs');

        const collectionId = input.collectionId || DEFAULT_COLLECTION_ID;
        const staticBaseUrl = input.staticBaseUrl || '/';
        const userExcludes = input.excludePlugins?.split(',') || [];
        const excludePlugins = [...DEFAULT_EXCLUDE_PLUGINS, ...userExcludes];

        ctx.log(`Build dir: ${buildDir}`);
        ctx.log(`Output: ${outFile}`);

        const manifestPath = path.join(buildDir, 'route-manifest.json');
        if (!fs.existsSync(manifestPath)) {
            ctx.error(`route-manifest.json not found at ${manifestPath}`);
            ctx.error('Run jay-stack build first.');
            return { success: false };
        }

        const manifest: RouteManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

        const metadataPath = path.join(buildDir, 'build-metadata.json');
        let version = '0.0.0';
        if (fs.existsSync(metadataPath)) {
            const metadata: BuildMetadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
            version = getDeployVersion(metadata);
        }

        const filteredPlugins = manifest.plugins.filter(
            (p) => !excludePlugins.includes(p.name) && !excludePlugins.includes(p.packageName),
        );
        // wix-server-client must init before plugins that depend on it
        const plugins = sortPluginsByDeps(filteredPlugins);
        const pluginPackages = new Set(plugins.map((p) => p.packageName));
        const actionPackages = manifest.actions
            .filter((a) => a.isPlugin && a.packageName && pluginPackages.has(a.packageName!))
            .map((a) => a.packageName!)
            .filter((v, i, arr) => arr.indexOf(v) === i);

        // Project actions (src/actions/*.actions.ts) — bundled + registered like plugin
        // actions, so POST /_jay/actions/<name> resolves on BaaS instead of 404ing.
        const localActionModules = collectLocalActionModules(manifest.actions, buildDir);

        const localModuleSet = new Set(collectBundledModules(manifest));

        const pagePartsFiles = scanPagePartsFiles(buildDir, fs, path);
        for (const ppFile of pagePartsFiles) {
            try {
                const config = JSON.parse(fs.readFileSync(ppFile, 'utf8'));
                const collectLocal = (entries: any[]) => {
                    for (const entry of entries) {
                        if (entry.source === 'local' && entry.modulePath) {
                            localModuleSet.add(entry.modulePath);
                        }
                    }
                };
                if (config.parts) collectLocal(config.parts);
                if (config.instanceComponents) collectLocal(config.instanceComponents);
            } catch {
                /* skip unreadable page-parts files */
            }
        }

        const serverElements = [...localModuleSet].map((rel) => ({
            relativePath: rel,
            absolutePath: path.join(buildDir, rel),
        }));

        ctx.log(`Version: ${version}`);
        ctx.log(`Plugins: ${plugins.map((p) => p.name).join(', ')}`);
        ctx.log(`Action packages: ${actionPackages.join(', ')}`);
        ctx.log(
            `Project action modules: ${localActionModules.length}` +
                (localActionModules.length
                    ? ` (${localActionModules.map((m) => m.relativePath).join(', ')})`
                    : ''),
        );
        ctx.log(`Local modules: ${serverElements.length} (${[...localModuleSet].join(', ')})`);

        const entrySource = generateEntrySource(
            plugins,
            actionPackages,
            serverElements,
            collectionId,
            staticBaseUrl,
            version,
            localActionModules,
        );

        const unbundledActions = findUnbundledProjectActions(manifest.actions);
        if (unbundledActions.length > 0) {
            ctx.error(
                `Project actions listed without a serverModule cannot be bundled: ` +
                    `${unbundledActions.join(', ')}. ` +
                    `The published site would answer 404 ACTION_NOT_FOUND for their calls.`,
            );
            return { success: false };
        }

        const entryDir = path.dirname(outFile);
        fs.mkdirSync(entryDir, { recursive: true });
        const tempEntryPath = path.join(entryDir, '.entry.generated.mjs');
        fs.writeFileSync(tempEntryPath, entrySource, 'utf8');

        // Build-time-only dep stubs
        const stubs = [
            '@jay-framework/compiler-jay-html',
            '@jay-framework/compiler-shared',
            '@jay-framework/compiler-analyze-exported-types',
            '@jay-framework/compiler-jay-stack',
            '@jay-framework/compiler',
            '@jay-framework/rollup-plugin',
            '@jay-framework/vite-plugin',
            'typescript',
            'prettier',
            'vite',
            'lightningcss',
            'fsevents',
            '@types/js-yaml',
            '@wix/sdk-runtime',
            'yaml',
            'js-beautify',
        ];
        const stubFilter = new RegExp(
            '^(' + stubs.map((s) => s.replace(/[/.]/g, '\\$&')).join('|') + ')$',
        );

        const stubBuildDepsPlugin = {
            name: 'stub-build-deps',
            setup(build: any) {
                build.onResolve({ filter: stubFilter }, (args: any) => ({
                    path: args.path,
                    namespace: 'stub',
                }));
                build.onLoad({ filter: /.*/, namespace: 'stub' }, (args: any) => ({
                    contents: generateStubContents(args.path),
                    loader: 'js',
                }));
            },
        };

        // Resolve sub-path imports
        const require = createRequire(import.meta.url);
        const resolveAliasPlugin = {
            name: 'resolve-aliases',
            setup(build: any) {
                build.onResolve({ filter: /^@jay-framework\/production-server\/serve$/ }, () => {
                    return { path: require.resolve('@jay-framework/production-server/serve') };
                });
                build.onResolve({ filter: /^@jay-framework\/wix-deploy\/artifact-store$/ }, () => {
                    return { path: require.resolve('@jay-framework/wix-deploy/artifact-store') };
                });
            },
        };

        const esbuild = await import('esbuild');
        const result = await esbuild.build({
            entryPoints: [tempEntryPath],
            bundle: true,
            format: 'esm',
            platform: 'node',
            target: 'node20',
            outfile: outFile,
            external: ['node:*'],
            banner: {
                js: 'import { createRequire as __bundleCreateRequire } from "node:module";const require = __bundleCreateRequire(import.meta.url);',
            },
            plugins: [resolveAliasPlugin, stubBuildDepsPlugin],
            minify: false,
            treeShaking: true,
            logLevel: 'warning',
            logOverride: { 'import-is-undefined': 'silent' },
            metafile: true,
        });

        fs.rmSync(tempEntryPath, { force: true });

        // Patch runtime require() calls for build-time-only modules
        // These use createRequire(import.meta.url)("typescript") which bypasses esbuild stubs
        const runtimeStubs = ['typescript', 'prettier', 'lightningcss'];
        let patched = fs.readFileSync(outFile, 'utf8');
        let patchCount = 0;
        for (const mod of runtimeStubs) {
            const pattern = new RegExp(`[\\w$]+\\("${mod}"\\)`, 'g');
            const before = patched;
            patched = patched.replace(pattern, '({})');
            if (patched !== before) patchCount++;
        }
        if (patchCount > 0) {
            fs.writeFileSync(outFile, patched);
            ctx.log(`Patched ${patchCount} runtime require() calls for build-time modules`);
        }

        const stat = fs.statSync(outFile);
        const sizeMB = (stat.size / 1024 / 1024).toFixed(1);
        ctx.log(`Done: ${outFile} (${sizeMB} MB)`);

        if (result.metafile) {
            ctx.log(`Bundled ${Object.keys(result.metafile.inputs).length} input files`);
            fs.writeFileSync(
                outFile.replace(/\.mjs$/, '.meta.json'),
                JSON.stringify(result.metafile),
            );
        }

        // Copy eager JSON files to dist/ so entry.mjs is self-sufficient
        for (const name of ['route-manifest.json', 'build-metadata.json']) {
            const src = path.join(buildDir, name);
            if (fs.existsSync(src)) {
                fs.copyFileSync(src, path.join(entryDir, name));
            }
        }
        ctx.log('Copied route-manifest.json + build-metadata.json to dist/');

        // Copy all plugin config YAML files to dist/ (wix-server-client, wix-forms, wix-bookings, etc.)
        const distConfigDir = path.join(entryDir, 'config');
        copyPluginConfigsToDist(ctx.projectRoot, distConfigDir, fs, path, (message) =>
            ctx.log(message),
        );
        const wixConfigSrc = path.join(ctx.projectRoot, 'config', '.wix.yaml');
        if (!fs.existsSync(wixConfigSrc)) {
            ctx.warn(
                `config/.wix.yaml not found — wix-server-client init will fail on BaaS unless WIX_API_KEY env vars are set`,
            );
        }

        const serveFile = path.join(ctx.projectRoot, 'serve.mjs');
        fs.writeFileSync(serveFile, generateServeSource(ctx.build.frontend, buildDir));
        ctx.log(`Generated ${serveFile} — run with: node serve.mjs`);

        return { success: true, outFile, sizeMB };
    });
