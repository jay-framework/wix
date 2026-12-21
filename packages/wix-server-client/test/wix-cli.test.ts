import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execSync: vi.fn() }));

import { execSync } from 'node:child_process';
import { getSiteTokenForServer } from '../lib/wix-cli';

const SITE_ID = '1b2c3d4e-0000-4000-8000-000000000001';
const FIXTURES = path.join(__dirname, 'fixtures/wix-cli');

interface CliRun {
    status: number;
    stdout: string;
    stderr: string;
}

/** Answers like node's execSync: stdout on exit 0, else throws an error carrying status/stdout/stderr. */
function cliAnswers(runs: { token: CliRun; whoami: CliRun }) {
    vi.mocked(execSync).mockImplementation(((command: string) => {
        const run = command.includes(' whoami') ? runs.whoami : runs.token;
        if (run.status === 0) return run.stdout;
        throw Object.assign(new Error(`Command failed: ${command}\n${run.stderr}`), run);
    }) as typeof execSync);
}

describe('getSiteTokenForServer (DL #72)', () => {
    afterEach(() => vi.resetAllMocks());

    it('returns the site token from the Wix CLI login, without asking whoami', () => {
        cliAnswers({
            token: { status: 0, stdout: 'OauthNG.JWS.site-token\n', stderr: '' },
            whoami: { status: 0, stdout: 'dev@example.com\n', stderr: '' },
        });

        expect(getSiteTokenForServer('/project', SITE_ID)).toBe('OauthNG.JWS.site-token');
        expect(execSync).toHaveBeenCalledTimes(1);
        expect(vi.mocked(execSync).mock.calls[0][0]).toBe(
            `npx --yes @wix/cli@latest token --site ${SITE_ID}`,
        );
    });

    it.each(['logged-out', 'not-a-collaborator', 'empty-token', 'cli-unavailable'])(
        'names the fix when the CLI gives no token: %s',
        async (fixture) => {
            const { expectedError, ...runs } = JSON.parse(
                await readFile(path.join(FIXTURES, `${fixture}.json`), 'utf8'),
            );
            cliAnswers(runs);

            expect(() => getSiteTokenForServer('/project', SITE_ID)).toThrow(
                new Error(expectedError),
            );
        },
    );

    it('refuses a site id that is not a plain id, before running any shell command', () => {
        expect(() => getSiteTokenForServer('/project', 'x; rm -rf ~')).toThrow(
            'userTokenStrategy.siteId',
        );
        expect(execSync).not.toHaveBeenCalled();
    });
});
