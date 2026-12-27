// @vitest-environment node

/** DL #75: the deploy building blocks, imported from `./tools` as a consumer does. */

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    collectFiles,
    getDeployVersion,
    syncTxtFiles,
    toBackendFiles,
    toStaticFilesMetadata,
    uploadStaticFiles,
} from '../lib/tools.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/deploy-baas', import.meta.url));
const FRONTEND = path.join(FIXTURES, 'frontend');

const readJson = async (name: string) =>
    JSON.parse(await readFile(path.join(FIXTURES, name), 'utf8'));
const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);

interface ReceivedUpload {
    method: string | undefined;
    url: string | undefined;
    contentType: string | undefined;
    body: string;
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

/** An upload server that answers with `statuses` in turn (`drop` cuts the connection), then 200. */
async function startUploadServer(statuses: (number | 'drop')[] = []) {
    const received: ReceivedUpload[] = [];
    const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        received.push({
            method: request.method,
            url: request.url,
            contentType: request.headers['content-type'],
            body: Buffer.concat(chunks).toString('utf8'),
        });
        const status = statuses.shift() ?? 200;
        if (status === 'drop') request.socket.destroy();
        else response.writeHead(status).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
        server.closeAllConnections();
        server.close();
    });
    return { received, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function kubernetesTarget(baseUrl: string, paths: string[]) {
    return {
        appDeployment: { cloudProviderOverride: 'KUBERNETES' },
        staticFilesUploadUrls: paths.map((filePath) => ({
            uploadUrl: `${baseUrl}${filePath}?signature=1`,
            staticFileMetadata: { path: filePath },
        })),
    };
}

function recordOutput() {
    const lines: string[] = [];
    return {
        lines,
        log: (message: string) => void lines.push(`log: ${message}`),
        error: (message: string) => void lines.push(`error: ${message}`),
    };
}

describe('toStaticFilesMetadata', () => {
    it('describes every file of the frontend dir, without its content', async () => {
        const metadata = toStaticFilesMetadata(collectFiles(FRONTEND));
        expect(metadata.sort(byPath)).toEqual(await readJson('expected-static-metadata.json'));
    });
});

describe('toBackendFiles', () => {
    it('encodes every file of dist/ with a relative path', async () => {
        const files = toBackendFiles(collectFiles(path.join(FIXTURES, 'server')));
        expect(files.sort(byPath)).toEqual(await readJson('expected-backend-files.json'));
    });
});

describe('uploadStaticFiles', () => {
    const files = collectFiles(FRONTEND);

    it('PUTs each file to its URL with its content type', async () => {
        const { received, baseUrl } = await startUploadServer();
        const output = recordOutput();
        await uploadStaticFiles(
            files,
            kubernetesTarget(baseUrl, [
                '/shared/a-1x2y.js',
                '/not-in-the-build.js',
                '/shared/site.css',
            ]),
            output,
        );
        expect(received).toEqual([
            {
                method: 'PUT',
                url: '/shared/a-1x2y.js?signature=1',
                contentType: 'application/javascript',
                body: await readFile(path.join(FRONTEND, 'shared/a-1x2y.js'), 'utf8'),
            },
            {
                method: 'PUT',
                url: '/shared/site.css?signature=1',
                contentType: 'text/css',
                body: await readFile(path.join(FRONTEND, 'shared/site.css'), 'utf8'),
            },
        ]);
        expect(output.lines).toEqual(['log: Uploaded 2 CDN files']);
    });

    it('sends and logs nothing when there is nothing to upload', async () => {
        const output = recordOutput();
        await uploadStaticFiles(files, kubernetesTarget('http://unused.test', []), output);
        expect(output.lines).toEqual([]);
    });

    it('retries twice, after an error status and after a dropped connection', async () => {
        const { received, baseUrl } = await startUploadServer([500, 'drop']);
        const output = recordOutput();
        await uploadStaticFiles(files, kubernetesTarget(baseUrl, ['/shared/site.css']), output);
        expect(received).toHaveLength(3);
        expect(received[1]).toEqual(received[0]);
        expect(received[2]).toEqual(received[0]);
        expect(output.lines).toEqual([
            'log:   /shared/site.css failed (500), retrying (1/2)',
            expect.stringMatching(/^log: {3}\/shared\/site\.css failed \(.+\), retrying \(2\/2\)$/),
            'log: Uploaded 1 CDN files',
        ]);
    });

    it('rejects after the third failure and sends no other file', async () => {
        const { received, baseUrl } = await startUploadServer([500, 503, 403]);
        const output = recordOutput();
        await expect(
            uploadStaticFiles(
                files,
                kubernetesTarget(baseUrl, ['/shared/site.css', '/shared/a-1x2y.js']),
                output,
            ),
        ).rejects.toThrow('Static file upload failed: /shared/site.css (403)');
        expect(received).toHaveLength(3);
        expect(output.lines.at(-1)).toEqual('error:   FAILED /shared/site.css: 403');
    });

    it.each([
        ['CLOUD_FLARE', 'CLOUD_FLARE'],
        [undefined, '(none)'],
    ])('refuses cloud provider %s without a request', async (provider, name) => {
        const { received, baseUrl } = await startUploadServer();
        const target = kubernetesTarget(baseUrl, ['/shared/site.css']);
        await expect(
            uploadStaticFiles(
                files,
                { ...target, appDeployment: { cloudProviderOverride: provider } },
                recordOutput(),
            ),
        ).rejects.toThrow(
            `Unsupported cloud provider ${name}: wix-deploy supports KUBERNETES only`,
        );
        expect(received).toEqual([]);
    });
});

describe('getDeployVersion', () => {
    const metadata = { buildTimestamp: '', nodeVersion: '', instanceCount: 0 };

    it.each([
        ['2.0.0', 'abc123', '2.0.0-abc123'],
        ['2.0.0', '', '2.0.0'],
        ['', 'abc123', '0.0.0-abc123'],
    ])('version %j, source hash %j → %s', (version, sourceHash, expected) => {
        expect(getDeployVersion({ ...metadata, version, sourceHash })).toEqual(expected);
    });
});

describe('syncTxtFiles', () => {
    it('is exported as a command with a handler', () => {
        expect(syncTxtFiles.handler).toBeTypeOf('function');
    });
});
