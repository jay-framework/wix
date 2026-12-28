// @vitest-environment node

/**
 * DL #72 D8: publishing needs a lasting credential. A Wix user token (userTokenStrategy) is for
 * local development: it expires, and without one in the file the dev server takes it from the
 * developer's Wix CLI login, which a published server must never try.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publishCredentialsError } from '../lib/publish-credentials.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/publish-credentials', import.meta.url));

describe('publishCredentialsError', () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each(['app.yaml', 'api-key.yaml', 'user-token.yaml', 'visitor.yaml', 'missing.yaml'])(
        '%s',
        async (fixture) => {
            const expected = JSON.parse(
                await readFile(path.join(FIXTURES, 'expected.json'), 'utf8'),
            );
            const message = expected[fixture]?.replace('<fixtures>', FIXTURES);

            expect(publishCredentialsError(path.join(FIXTURES, fixture))).toEqual(
                message ?? undefined,
            );
        },
    );

    it('refuses a user token even when WIX_TOKEN is set', () => {
        vi.stubEnv('WIX_TOKEN', 'env-token');
        expect(publishCredentialsError(path.join(FIXTURES, 'user-token.yaml'))).toContain(
            'It has userTokenStrategy',
        );
    });
});
