/**
 * Wix user access through the Wix CLI (DL #54): the user's token, and the app instances of a site.
 * Setup-time, under the toolchain (`./tools`) — except `getSiteTokenForServer`, which the serve
 * path loads with a dynamic import, once at startup, for a `userTokenStrategy` with no token (DL #72).
 */

import { execSync } from 'node:child_process';
import { readWixConfig } from './wix-config-file.js';

const APP_INSTANCES_URL = 'https://www.wixapis.com/apps-installer-service/v1/app-instances';
const INSTALL_APP_URL = 'https://www.wixapis.com/apps-installer-service/v1/app-instance/install';

const PLAIN_SITE_ID = /^[A-Za-z0-9-]+$/;

const WIX_CLI = 'npx --yes @wix/cli@latest';
/** The first npx run downloads the CLI; a hung CLI must not hold the server's start forever. */
const CLI_TIMEOUT_MS = 120_000;

export interface SiteAppInstance {
    id: string;
    appDefId: string;
}

export type SiteAppStatus = 'present' | 'installed';

let loginChecked = false;

/**
 * Makes sure the Wix CLI has a logged-in Wix user; checked once per process. Logging in opens a
 * browser, so without `interactive` a missing login throws instead.
 */
export function ensureWixLogin(projectRoot: string, interactive = true): void {
    if (loginChecked) return;
    console.log('[wix-server-client] Checking Wix CLI login...');
    try {
        execSync('npx --yes @wix/cli@latest whoami', { cwd: projectRoot, stdio: 'pipe' });
    } catch {
        if (!interactive) {
            throw new Error('Not logged in to the Wix CLI. Run: jay-stack-cli setup --interactive');
        }
        execSync('npx --yes @wix/cli@latest login', { cwd: projectRoot, stdio: 'inherit' });
    }
    loginChecked = true;
}

/** The Wix user's token; with `siteId`, scoped to that site. */
export function getWixToken(projectRoot: string, siteId?: string): string {
    const command = siteId
        ? `npx --yes @wix/cli@latest token --site ${siteId}`
        : 'npx --yes @wix/cli@latest token';
    const token = execSync(command, {
        cwd: projectRoot,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: CLI_TIMEOUT_MS,
    }).trim();

    if (!token) {
        throw new Error('Empty token from wix cli. Are you logged in?');
    }
    return token;
}

/**
 * The dev server's Wix user token for `siteId`, from the developer's Wix CLI login (DL #72). On
 * failure, throws one line naming the fix; `whoami` tells a logged-out CLI from an account that may
 * not open the site (as jay-dev-machine's `resolve-token.mjs`). Never puts the token in a message.
 */
export function getSiteTokenForServer(projectRoot: string, siteId: string): string {
    // The id goes into a shell command
    if (!PLAIN_SITE_ID.test(siteId)) {
        throw new Error(
            'Config validation failed: "userTokenStrategy.siteId" must be a Wix site id',
        );
    }
    try {
        return getWixToken(projectRoot, siteId);
    } catch (error) {
        const why = plainLines(stderrOf(error))[0];
        const who = wixWhoami(projectRoot);
        if ('email' in who) {
            throw new Error(
                `cannot get a token for site ${siteId} as ${who.email}${why ? ` (wix: ${why})` : ''} — is this account a collaborator on the site?`,
            );
        }
        // Logged out, `whoami` says "You are not authenticated, log in by running `wix login`."
        if (/not authenticated|log ?in/i.test(who.stderr)) {
            throw new Error('not logged in to the Wix CLI — run: npx @wix/cli@latest login');
        }
        // Neither command ran (no registry, no network, a CLI change): show what it said
        const said = plainLines(who.stderr).slice(-1)[0] || 'no answer';
        throw new Error(`cannot run the Wix CLI (${WIX_CLI}): ${said}`);
    }
}

/** The logged-in account's email, or the failed `whoami`'s stderr. */
function wixWhoami(projectRoot: string): { email: string } | { stderr: string } {
    try {
        const out = execSync(`${WIX_CLI} whoami`, {
            cwd: projectRoot,
            encoding: 'utf-8',
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: CLI_TIMEOUT_MS,
        });
        // "Logged in as <email>" (CLI, 2026-12-21)
        const line = plainLines(String(out)).slice(-1)[0] ?? '';
        const email = line.match(/\S+@\S+/)?.[0] ?? line;
        return email ? { email } : { stderr: '' };
    } catch (error) {
        return { stderr: stderrOf(error) };
    }
}

function stderrOf(error: unknown): string {
    return String((error as { stderr?: unknown } | undefined)?.stderr ?? '');
}

/** CLI output as plain lines: no terminal escapes, no leading ✖ mark, no blank lines. */
function plainLines(text: string): string[] {
    return (
        text
            // eslint-disable-next-line no-control-regex
            .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
            .split('\n')
            .map((line) => line.replace(/^✖\s*/, '').trim())
            .filter(Boolean)
    );
}

/** The app instances of the site `siteToken` is scoped to; an account token lists none. */
export async function listSiteAppInstances(siteToken: string): Promise<SiteAppInstance[]> {
    const response = await fetch(APP_INSTANCES_URL, {
        method: 'GET',
        headers: { Authorization: siteToken, 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
        const body = await response.text();
        throw new Error(`Apps Installer API failed (${response.status}): ${body}`);
    }

    const data: { appInstances?: SiteAppInstance[] } = await response.json();
    return data.appInstances ?? [];
}

/** Installs `appDefId` on `siteId`. Needs a Wix user token: an app token cannot install apps. */
export async function installSiteApp(
    siteToken: string,
    siteId: string,
    appDefId: string,
): Promise<SiteAppInstance> {
    const response = await fetch(INSTALL_APP_URL, {
        method: 'POST',
        headers: { Authorization: siteToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            tenant: { tenantType: 'SITE', id: siteId },
            appInstance: { appDefId, enabled: true },
        }),
    });

    if (!response.ok) {
        const body = await response.text();
        throw new Error(`Install App failed (${response.status}): ${body}`);
    }

    const data: { appInstance: SiteAppInstance } = await response.json();
    return data.appInstance;
}

/**
 * Installs `appDefId` on the `wix.config.json` site when it is missing, for plugin setups that need a
 * Wix app (e.g. Wix Stores). Installing needs a Wix user, not the app token, so it checks the Wix CLI
 * login first. Returns the site token for follow-up calls by the caller.
 */
export async function ensureSiteAppInstalled(
    projectRoot: string,
    appDefId: string,
    options: { appName: string; interactive: boolean },
): Promise<{ status: SiteAppStatus; siteToken: string }> {
    const siteId = readWixConfig(projectRoot)?.siteId;
    if (!siteId) {
        throw new Error(`Cannot install ${options.appName}: wix.config.json has no siteId`);
    }

    ensureWixLogin(projectRoot, options.interactive);
    const siteToken = getWixToken(projectRoot, siteId);

    const instances = await listSiteAppInstances(siteToken);
    if (instances.some((app) => app.appDefId === appDefId)) {
        return { status: 'present', siteToken };
    }

    console.log(`[wix-server-client] Installing ${options.appName} on site ${siteId}...`);
    await installSiteApp(siteToken, siteId, appDefId);
    return { status: 'installed', siteToken };
}
