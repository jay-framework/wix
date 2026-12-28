// @vitest-environment node

/**
 * DL #75: the deploy-baas command as a whole. What it sends, logs and returns was recorded before
 * its steps moved to lib/static-files.ts, so the snapshots prove the move changed nothing.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deployBaas } from '../lib/commands/deploy-baas.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/deploy-baas', import.meta.url));
const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const BACKEND_WORKER_COMPONENT_ID = 'ed5f3d0e-7b79-4717-9c00-c4cd7bbbe906';

const tempDirs: string[] = [];

/** A project with a build and a dist/, and a home directory with a Wix CLI login. */
function createProject() {
    const root = mkdtempSync(path.join(tmpdir(), 'deploy-baas-'));
    tempDirs.push(root);
    const projectRoot = path.join(root, 'project');
    cpSync(path.join(FIXTURES, 'server'), path.join(projectRoot, 'dist'), { recursive: true });
    cpSync(path.join(FIXTURES, 'frontend'), path.join(projectRoot, 'build/v1/frontend'), {
        recursive: true,
    });
    cpSync(path.join(FIXTURES, 'deploy-target.json'), path.join(projectRoot, 'wix.config.json'));
    mkdirSync(path.join(root, '.wix/auth'), { recursive: true });
    writeFileSync(
        path.join(root, '.wix/auth/account.json'),
        JSON.stringify({
            accessToken: 'cli-token',
            issuedAt: Math.floor(Date.now() / 1000),
            expiresIn: 3600,
        }),
    );
    vi.stubEnv('HOME', root);
    vi.stubEnv('USERPROFILE', root);
    return projectRoot;
}

interface RecordedRequest {
    method: string | undefined;
    url: string;
    headers: RequestInit['headers'];
    body: unknown;
}

type Respond = (url: URL) => Response | undefined;

function manageApi(url: URL): Response {
    if (url.pathname.endsWith('/app-deployments'))
        return new Response(readFileSync(path.join(FIXTURES, 'create-response.json')));
    if (url.pathname.endsWith('/get-latest-production'))
        return Response.json({ appVersion: { version: 7 } });
    if (url.pathname.includes('/apps/release/'))
        return Response.json({ releaseBaseUrl: 'https://released.test' });
    return Response.json({});
}

async function runDeployBaas(input: { dryRun?: boolean } = {}, respond: Respond = () => undefined) {
    const projectRoot = createProject();
    const requests: RecordedRequest[] = [];
    const output: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        const body = init.body instanceof Uint8Array ? Buffer.from(init.body) : init.body;
        requests.push({
            method: init.method,
            url: url.href,
            headers: init.headers,
            body: url.host === 'manage.wix.com' && body ? JSON.parse(String(body)) : String(body),
        });
        return respond(url) ?? manageApi(url);
    });
    const result = await deployBaas.handler(input, {
        projectRoot,
        publicFolder: path.join(projectRoot, 'public'),
        build: {
            frontend: path.join(projectRoot, 'build/v1/frontend'),
            backend: path.join(projectRoot, 'build/v1/backend'),
        },
        verbose: false,
        log: (message: string) => output.push(`log: ${message}`),
        warn: (message: string) => output.push(`warn: ${message}`),
        error: (message: string) => output.push(`error: ${message}`),
    });
    return { requests, output, result };
}

/** Readable JSON, with the generated override id replaced. */
function serialize(run: object): string {
    const json = JSON.stringify(run, null, 2).replace(UUID, (id) =>
        id === BACKEND_WORKER_COMPONENT_ID ? id : '<override-id>',
    );
    return `${json}\n`;
}

describe('deploy-baas', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    it('uploads and releases: same requests, output and result', async () => {
        const run = await runDeployBaas();
        await expect(serialize(run)).toMatchFileSnapshot(path.join(FIXTURES, 'expected-run.json'));
    });

    it('dry run: lists the files and sends nothing', async () => {
        const run = await runDeployBaas({ dryRun: true });
        await expect(serialize(run)).toMatchFileSnapshot(
            path.join(FIXTURES, 'expected-dry-run.json'),
        );
    });

    it('stops before complete when an upload keeps failing', async () => {
        const { requests, output, result } = await runDeployBaas({}, (url) =>
            url.href.startsWith('https://upload.test/css')
                ? new Response('', { status: 500 })
                : undefined,
        );
        expect(result).toEqual({ success: false });
        expect(requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
            'POST /_api/wix-code-app-deployments/v1/app-projects/test-app/app-deployments',
            'PUT /a',
            'PUT /css',
            'PUT /css',
            'PUT /css',
        ]);
        expect(output.slice(2)).toEqual([
            'log:   /shared/site.css failed (500), retrying (1/2)',
            'log:   /shared/site.css failed (500), retrying (2/2)',
            'error:   FAILED /shared/site.css: 500',
            'error: Static file upload failed: /shared/site.css (500). Nothing was released.',
        ]);
    });

    it('refuses a cloud provider other than KUBERNETES before uploading', async () => {
        const { requests, output, result } = await runDeployBaas({}, (url) =>
            url.pathname.endsWith('/app-deployments')
                ? Response.json({
                      appDeployment: { id: 'deployment-1', cloudProviderOverride: 'CLOUD_FLARE' },
                      staticFilesUploadUrls: [{ uploadUrl: 'https://upload.test/bucket' }],
                      uploadBuckets: [{ hashes: ['73d5636237ffec432c61a75fe9335015'] }],
                  })
                : undefined,
        );
        expect(result).toEqual({ success: false });
        expect(requests).toHaveLength(1);
        expect(output.at(-1)).toEqual(
            'error: Unsupported cloud provider CLOUD_FLARE: wix-deploy supports KUBERNETES only. Nothing was released.',
        );
    });
});
