/**
 * The local half of a BaaS deploy (DL #75): the files of a build, their metadata, and their upload
 * to the URLs createAppDeployment returned. Nothing here calls manage.wix.com or needs a Wix login,
 * so an environment where a trusted service makes those calls runs the same code as deploy-baas.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { staticContentType } from '@jay-framework/production-server/serve';

/** Waits before the second and the third try of an upload. */
const RETRY_DELAYS_MS = [1000, 2000];
const SUPPORTED_CLOUD_PROVIDER = 'KUBERNETES';

/** One entry of createAppDeployment's `staticFilesMetadata`. */
export interface StaticFileMetadata {
    /** Site path, e.g. `/shared/a.js`. */
    path: string;
    /** MD5, hex. */
    hash: string;
    contentType: string;
    size: number;
}

export interface DeployFile extends StaticFileMetadata {
    content: Buffer;
}

/** One entry of the `files` sent when the deployment is completed. */
export interface BackendFile {
    /** Path in `dist/`, without a leading slash. */
    path: string;
    /** Base64. */
    content: string;
}

/** What createAppDeployment answered, as far as the upload needs it. */
export interface StaticFilesUploadTarget {
    appDeployment?: { cloudProviderOverride?: string };
    staticFilesUploadUrls?: { uploadUrl?: string; staticFileMetadata?: { path: string } }[];
}

export interface UploadOutput {
    log(message: string): void;
    error(message: string): void;
}

function md5(buffer: Buffer): string {
    return crypto.createHash('md5').update(buffer).digest('hex');
}

/** Every file under `dir`, dot-directories included, with its content. */
export function collectFiles(dir: string, base = ''): DeployFile[] {
    const files: DeployFile[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = base ? `${base}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            files.push(...collectFiles(fullPath, relativePath));
        } else {
            const content = fs.readFileSync(fullPath);
            const sitePath = `/${relativePath}`;
            files.push({
                path: sitePath,
                content,
                hash: md5(content),
                contentType: staticContentType(sitePath),
                size: content.length,
            });
        }
    }
    return files;
}

/**
 * The `staticFilesMetadata` of createAppDeployment. Static files are the build's frontend dir
 * (`ctx.build.frontend`). Never pass `dist/`: it holds `config/.wix.yaml` with the site's
 * credentials, and static files go to the CDN.
 */
export function toStaticFilesMetadata(files: DeployFile[]): StaticFileMetadata[] {
    return files.map(({ path, hash, contentType, size }) => ({ path, hash, contentType, size }));
}

/**
 * The `files` to complete a deployment with: all of `dist/`. They include the site's credentials
 * (`config/.wix.yaml`), so never log or store them.
 */
export function toBackendFiles(files: DeployFile[]): BackendFile[] {
    return files.map((f) => ({
        path: f.path.startsWith('/') ? f.path.slice(1) : f.path,
        content: f.content.toString('base64'),
    }));
}

/** Undefined when the file was uploaded, else why not. */
async function putFile(uploadUrl: string, file: DeployFile): Promise<string | undefined> {
    try {
        const response = await fetch(uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Type': file.contentType },
            body: file.content,
        });
        // Read the body so the connection is released
        await response.arrayBuffer();
        return response.ok ? undefined : String(response.status);
    } catch (error) {
        if (!(error instanceof Error)) return String(error);
        // fetch reports a network error as "fetch failed", with the reason in its cause
        return error.cause instanceof Error ? error.cause.message || error.message : error.message;
    }
}

async function putFileWithRetries(
    uploadUrl: string,
    file: DeployFile,
    output: UploadOutput,
): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        const failure = await putFile(uploadUrl, file);
        if (failure === undefined) return;
        if (attempt === RETRY_DELAYS_MS.length) {
            output.error(`  FAILED ${file.path}: ${failure}`);
            throw new Error(`Static file upload failed: ${file.path} (${failure})`);
        }
        output.log(
            `  ${file.path} failed (${failure}), retrying (${attempt + 1}/${RETRY_DELAYS_MS.length})`,
        );
        await delay(RETRY_DELAYS_MS[attempt]);
    }
}

/**
 * Uploads `files` to the URLs in `target`, the createAppDeployment response. A failed upload is
 * retried twice. Rejects when one still fails, or when the deployment's cloud provider is not
 * supported: do not complete the deployment then.
 */
export async function uploadStaticFiles(
    files: DeployFile[],
    target: StaticFilesUploadTarget,
    output: UploadOutput,
): Promise<void> {
    const provider = target.appDeployment?.cloudProviderOverride;
    if (provider !== SUPPORTED_CLOUD_PROVIDER) {
        throw new Error(
            `Unsupported cloud provider ${provider ?? '(none)'}: wix-deploy supports ${SUPPORTED_CLOUD_PROVIDER} only`,
        );
    }

    const uploadUrls = target.staticFilesUploadUrls ?? [];
    if (uploadUrls.length === 0) return;

    let uploaded = 0;
    for (const { uploadUrl, staticFileMetadata } of uploadUrls) {
        const file = files.find((f) => f.path === staticFileMetadata?.path);
        if (!file || !uploadUrl) continue;
        await putFileWithRetries(uploadUrl, file, output);
        uploaded++;
    }
    output.log(`Uploaded ${uploaded} CDN files`);
}
