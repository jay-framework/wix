/**
 * jay-stack run wix-deploy/sync-txt-files
 *
 * Syncs the project's robots.txt, ads.txt, and llms.txt to Wix's TXT File Server
 * (DL #31, DL #62). Wix Headless intercepts these paths and serves its own
 * versions, so the only way the project's files reach visitors is via these APIs.
 *
 * Files are read from the build's frontend dir, where the production build has
 * already merged public/ (authored files) with the files it generates. A file the
 * project doesn't provide is left as Wix's default. Content is synced unchanged.
 */

import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { makeCliCommand, CONSOLE_CONTEXT } from '@jay-framework/fullstack-component';
import type { ConsoleContext } from '@jay-framework/fullstack-component';
import { WIX_CLIENT_SERVICE } from '@jay-framework/wix-server-client';
import type { WixClientService } from '@jay-framework/wix-server-client';
import { authFailureHint, describeHttpFailure, isAuthFailure } from '../http-errors.js';

interface SyncTxtFilesInput {
    subdomain?: string;
}

interface TxtFile {
    /** Filename in the build's frontend dir (and in public/ when authored). */
    fileName: string;
    /** TXT File Server endpoint. */
    url: string;
    /** Request body key (robotsTxt | adsTxt | llmsTxt). */
    bodyKey: string;
}

const TXT_FILES: TxtFile[] = [
    {
        fileName: 'robots.txt',
        url: 'https://www.wixapis.com/promote-seo-txt-file-server/v2/robots',
        bodyKey: 'robotsTxt',
    },
    {
        fileName: 'ads.txt',
        url: 'https://www.wixapis.com/promote-seo-txt-file-server/v2/ads',
        bodyKey: 'adsTxt',
    },
    {
        fileName: 'llms.txt',
        url: 'https://www.wixapis.com/promote-seo-txt-file-server/v2/llms',
        bodyKey: 'llmsTxt',
    },
];

const DEFAULT_SUBDOMAIN = 'www';

/** Where a synced file came from: the author's public/ copy, or the build's generator. */
export type TxtFileSource = 'authored' | 'generated';

export interface SyncedTxtFile {
    fileName: string;
    source: TxtFileSource;
}

export interface SyncTxtFilesResult {
    success: boolean;
    subdomain: string;
    synced: SyncedTxtFile[];
    /** Files the project doesn't provide — Wix's default stays. */
    skipped: string[];
    errors: string[];
    warnings: string[];
}

export interface SyncTxtFilesOptions {
    frontendDir: string;
    publicDir: string;
    subdomain: string;
    fetchWithAuth: (url: string, init: RequestInit) => Promise<Response>;
}

export interface TxtSubdomain {
    subdomain: string;
    warning?: string;
}

/**
 * `site.baseUrl` as the build sees it: `JAY_SITE_BASE_URL` wins over `.jay` (jay DL #240).
 * Read directly — importing jay-stack-cli's `loadConfig` would run its CLI (DL #62).
 */
export function readSiteBaseUrl(
    projectRoot: string,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    const override = env.JAY_SITE_BASE_URL;
    if (override?.trim()) return override;

    const configPath = path.join(projectRoot, '.jay');
    if (!fs.existsSync(configPath)) return undefined;

    let config;
    try {
        config = yaml.load(fs.readFileSync(configPath, 'utf8'));
    } catch {
        return undefined;
    }
    if (typeof config !== 'object' || config === null || !('site' in config)) return undefined;
    const site = config.site;
    if (typeof site !== 'object' || site === null || !('baseUrl' in site)) return undefined;
    return typeof site.baseUrl === 'string' ? site.baseUrl : undefined;
}

function hostOf(url: string): string | undefined {
    try {
        return new URL(url).hostname;
    } catch {
        return undefined;
    }
}

/**
 * TXT File Server subdomain (DL #62 Q5): an explicit input wins, else the leading label of the
 * `site.baseUrl` host (`https://www.example.com` → `www`), else `www` with a warning.
 */
export function resolveTxtSubdomain(
    inputSubdomain: string | undefined,
    baseUrl: string | undefined,
): TxtSubdomain {
    if (inputSubdomain) return { subdomain: inputSubdomain };

    const host = baseUrl ? hostOf(baseUrl) : undefined;
    const labels = host?.split('.') ?? [];
    if (labels.length > 2) return { subdomain: labels[0] };

    const reason = !baseUrl
        ? 'site.baseUrl is not set'
        : !host
          ? `site.baseUrl ${baseUrl} is not a valid URL`
          : `site.baseUrl host ${host} has no subdomain`;
    return {
        subdomain: DEFAULT_SUBDOMAIN,
        warning: `${reason}; syncing txt files to subdomain "${DEFAULT_SUBDOMAIN}"`,
    };
}

export async function syncTxtFilesToWix(options: SyncTxtFilesOptions): Promise<SyncTxtFilesResult> {
    const { frontendDir, publicDir, subdomain, fetchWithAuth } = options;
    const result: SyncTxtFilesResult = {
        success: true,
        subdomain,
        synced: [],
        skipped: [],
        errors: [],
        warnings: [],
    };

    if (!fs.existsSync(frontendDir)) {
        result.success = false;
        result.errors.push(`Build output not found at ${frontendDir}. Run build:production first.`);
        return result;
    }

    let authFailureStatus: number | undefined;
    for (const file of TXT_FILES) {
        const filePath = path.join(frontendDir, file.fileName);
        if (!fs.existsSync(filePath)) {
            result.skipped.push(file.fileName);
            continue;
        }

        const source: TxtFileSource = fs.existsSync(path.join(publicDir, file.fileName))
            ? 'authored'
            : 'generated';
        const content = fs.readFileSync(filePath, 'utf8');
        const body = { [file.bodyKey]: { content, default: false, subdomain } };

        try {
            const response = await fetchWithAuth(file.url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!response.ok) {
                const text = await response.text();
                result.errors.push(`${file.fileName}: ${describeHttpFailure(response, text)}`);
                if (isAuthFailure(response.status)) authFailureStatus ??= response.status;
                continue;
            }
            result.synced.push({ fileName: file.fileName, source });
        } catch (err) {
            result.errors.push(`${file.fileName}: ${err instanceof Error ? err.message : err}`);
        }
    }

    // One hint for all refused files: they share the credentials (DL #68).
    if (authFailureStatus !== undefined) {
        result.errors.push(authFailureHint(authFailureStatus, 'site-config'));
    }
    result.success = result.errors.length === 0;
    return result;
}

export const syncTxtFiles = makeCliCommand('sync-txt-files')
    .withServices(WIX_CLIENT_SERVICE, CONSOLE_CONTEXT)
    .withHandler(
        async (
            input: SyncTxtFilesInput,
            wixClientService: WixClientService,
            ctx: ConsoleContext,
        ): Promise<SyncTxtFilesResult> => {
            const { subdomain, warning } = resolveTxtSubdomain(
                input.subdomain,
                readSiteBaseUrl(ctx.projectRoot),
            );

            const result = await syncTxtFilesToWix({
                frontendDir: ctx.build.frontend,
                publicDir: ctx.publicFolder,
                subdomain,
                fetchWithAuth: (url, init) => wixClientService.fetchWithAuth(url, init),
            });
            if (warning) result.warnings.push(warning);

            const parts: string[] = [];
            if (result.synced.length) {
                const synced = result.synced.map((f) => `${f.fileName} (${f.source})`);
                parts.push(`Synced ${synced.join(', ')} to subdomain ${subdomain}`);
            }
            if (result.skipped.length) {
                parts.push(
                    `skipped ${result.skipped.join(', ')} (not in build output, Wix default)`,
                );
            }
            ctx.log(parts.join('; ') || 'No txt files to sync');
            for (const message of result.warnings) ctx.warn(message);
            for (const error of result.errors) ctx.warn(error);

            return result;
        },
    );
